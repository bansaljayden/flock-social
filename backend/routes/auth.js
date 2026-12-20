const express = require('express');
const crypto = require('crypto');
// `bcryptjs` is a pure-JavaScript implementation, so its work runs ON the single
// V8 thread. An earlier change measured one compare at 48.5 ms here (slower on a Railway
// shared vCPU), and POST /login below costs exactly one compare per attempt for
// EVERY address, existing or not, because a constant-cost compare is what closes
// the account-enumeration oracle. That made the enumeration defence into an
// unauthenticated CPU-exhaustion lever: the per-account throttle is keyed on an
// address the attacker chooses, so the only bound is authLimiter's 10/min per
// IP, and ~60 rotating source addresses saturate the only thread there is. While
// it is saturated every route in the app, socket handshakes included, is queued
// behind bcrypt.
//
// bcrypt@6 ships prebuilt N-API binaries INSIDE the npm tarball (prebuildify +
// node-gyp-build), including linux-x64 glibc AND musl, so there is no compiler
// and no install-time download on Railway's builder, and N-API means the binary
// survives Node major upgrades. `bcrypt.js` resolves the binary through
// node-gyp-build at REQUIRE time, not only in the install script, so even an
// `npm ci --ignore-scripts` build boots. That is why this is safe to depend on
// where a node-pre-gyp-era native module (which downloads its binary during
// install) would not have been. Keep `bcryptjs` in package.json: the seed
// scripts and most of the test suites still write their fixtures with it, and
// it is the rollback path. An earlier change (A5-1) finished the swap — routes/users.js
// was the other half of this file's fix and still ran three compares and a
// hash on the event loop; it is native now too.
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const jwksClient = require('jwks-rsa');
const { body, validationResult } = require('express-validator');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/database');
const { demoUserIds } = require('../utils/demoAccounts');

// A new account claims its waitlist row, once.
function linkWaitlistConversion(email, userId) {
  if (!email || !userId) return;
  pool.query(
    `UPDATE waitlist SET converted_user_id = $2, converted_at = NOW()
      WHERE LOWER(email) = LOWER($1) AND converted_user_id IS NULL`,
    [String(email), userId]
  ).catch((e) => console.error('[waitlist] conversion link failed:', e.message));
}
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const {
  authenticate, authenticateAllowExpired, revokeUserSessions,
  TOKEN_ALGORITHMS, issuedTokenVersion, currentTokenVersion,
} = require('../middleware/auth');
const { issueSession, exchangeRefreshToken, revokeRefreshFamily } = require('../services/refreshTokens');
const {
  sendVerificationEmail, verificationLink, baseWebUrl,
  sendPasswordResetEmail, sendPasswordResetOAuthEmail, passwordResetLink,
  // maskAddress exists for exactly this and services/venueDigest.js already uses it.
  maskAddress,
  isMailableAddress: emailServiceIsMailable,
} = require('../services/emailService');
const { stripHtml, sanitizeArray } = require('../utils/sanitize');
const { rejectIfProfane, moderateText } = require('../utils/moderation');
const { upstreamSignal } = require('../utils/upstream');
// Shape before content — see validators/shape.js. Used ONLY where a sanitizer
// runs ahead of rejectNonStringFields below; see the note there.
const { freeText } = require('../validators/shape');

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Apple Sign In — pull rotating public keys from Apple's JWKS endpoint
// to verify identity tokens. Cached for 24h per RFC.
const appleJwksClient = jwksClient({
  jwksUri: 'https://appleid.apple.com/auth/keys',
  cache: true,
  cacheMaxAge: 24 * 60 * 60 * 1000,
  rateLimit: true,
});

function appleGetSigningKey(header, callback) {
  appleJwksClient.getSigningKey(header.kid, (err, key) => {
    if (err) return callback(err);
    callback(null, key.getPublicKey());
  });
}

const router = express.Router();

const SALT_ROUNDS = 10;

// Timing equaliser for /login. A real bcrypt hash at the same cost factor, so
// comparing against it costs exactly what comparing against a user's hash does.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('flock-login-timing-equalizer', SALT_ROUNDS);

// routes/users.js was audited for exactly this and its numbers are re-derived
// (not re-invented) below; __tests__/authFieldBounds.test.js fails if the two
// files ever disagree.
//
//                  bcrypt ignores everything past 72 BYTES, so no character
//                  beyond that can change a hash or a compare, and 1024 is
//                  fourteen times the part that can matter. Deliberately
//                  generous because this router has never had a maximum, so a
//                  longer password may already exist and must still be typeable
//                  at /login. (Two long passwords sharing a 72-byte prefix are
//                  interchangeable and a bound cannot change that; see the note
//                  on the /login password rule.)
//   MAX_INTERESTS / MAX_INTEREST_LEN
//                  interests is TEXT[] and has no width to borrow, so both come
//                  from the product, exactly as in routes/users.js: the
//                  interests screen in frontend/src/App.js offers 12 suggestions
//                  on top of 3 defaults, so 15 chips are reachable without
//                  typing, and 30 is double that; the longest interest the
//                  product itself defines is "art & culture" (13 characters, the
//                  interestToTM map in routes/events.js) and 40 is three times
//                  that.
//
//   MAX_PUSH_TOKEN the push token /logout deletes this device's row by. The
//                  same width POST /api/notifications/register stores one at
//                  (an FCM registration token is 160-350 characters), so any
//                  token that could have been registered can be signed out.
const MAX_EMAIL = 255;
const MAX_OAUTH_ID = 255;
const MAX_NAME = 255;
const MAX_PASSWORD = 1024;
const MAX_INTERESTS = 30;
const MAX_INTEREST_LEN = 40;
const MAX_DOB_LENGTH = 40;
const MAX_LINK_TOKEN = 200;
const MAX_OAUTH_TOKEN = 4096;
const MAX_OAUTH_ACCESS_TOKEN = 2048;
const MAX_PUSH_TOKEN = 1024;
const MAX_REFRESH_TOKEN = 128;

// canonicalEmail() is the one alphabet both sides are compared in. It mirrors
// normalizeEmail()'s Gmail defaults and normalizedAddress() in routes/users.js.
function canonicalEmail(addr) {
  if (typeof addr !== 'string') return '';
  const trimmed = addr.trim();
  const at = trimmed.lastIndexOf('@');
  if (at < 1) return trimmed.toLowerCase();
  let local = trimmed.slice(0, at).toLowerCase();
  let domain = trimmed.slice(at + 1).toLowerCase();
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.split('+')[0].replace(/\./g, '');
  return `${local}@${domain}`;
}

// The canonical form of the STORED column, as one SQL expression. Factored out
// because routes/users.js needs the same expression for the email
// uniqueness check on PUT /profile and was using a plain LOWER() match, which is
// the exact gap this alphabet exists to close — two copies of it would drift,
// and the drift would silently reopen the shadow-account hole above.
const EMAIL_CANONICAL_SQL = `(CASE
            WHEN split_part(LOWER(email), '@', 2) IN ('gmail.com', 'googlemail.com')
              THEN regexp_replace(split_part(split_part(LOWER(email), '@', 1), '+', 1), '\\.', '', 'g') || '@gmail.com'
            ELSE LOWER(email)
          END)`;

const EMAIL_MATCH_SQL = `
      LOWER(email) = LOWER($1)
      OR ${EMAIL_CANONICAL_SQL} = $2`;

// Find the account that owns a mailbox, dot/subaddress variants included.
async function findUserByEmail(email) {
  const result = await pool.query(
    `SELECT * FROM users
      WHERE ${EMAIL_MATCH_SQL}
      ORDER BY (LOWER(email) = LOWER($1)) DESC, id ASC
      LIMIT 1`,
    [email, canonicalEmail(email)]
  );
  return result.rows[0] || null;
}

// THE ATTACK. Password signup never proved the person could read the mailbox
// they typed. So an attacker pre-registered a victim's address, set their own
// Venmo / Cash App / Zelle handles on it and seeded friendships from it. When
// the victim later signed in with Google or Apple, the round-8 anti-squat claim
// welded the victim's identity onto that row and cleared its password. The
// victim woke up inside the attacker's account: the attacker's payment handles
// were now theirs, the attacker was already an accepted friend, and every bill
// split from that point on paid the attacker.
const VERIFICATION_TTL_HOURS = 24;

const RESEND_MIN_GAP_MS = 60 * 1000;
const RESEND_MAX_PER_HOUR_ACCOUNT = 5;
const RESEND_MAX_PER_DAY_ACCOUNT = 10;
// The per-IP number is deliberately loose.
const RESEND_MAX_PER_HOUR_IP = 30;

// A `.invalid` address is the deterministic placeholder the Apple path stores when Apple
// omits the email (see /apple below).
function isMailableAddress(addr) {
  return emailServiceIsMailable(addr);
}

function mintVerificationToken() {
  const selector = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  return {
    selector,
    verifier,
    verifierHash: crypto.createHash('sha256').update(verifier).digest('hex'),
    token: `${selector}.${verifier}`,
  };
}

// Strict shape check before the token touches the database. The selector is a
// fixed-width hex string, so anything else is rejected without a query.
function parseVerificationToken(raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (t.length < 40 || t.length > MAX_LINK_TOKEN) return null;
  if (t[32] !== '.') return null;
  const selector = t.slice(0, 32);
  const verifier = t.slice(33);
  if (!/^[0-9a-f]{32}$/.test(selector)) return null;
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(verifier)) return null;
  return { selector, verifier };
}

// Constant-time comparison of the secret half.
function verifierMatches(verifier, storedHash) {
  const actual = Buffer.from(crypto.createHash('sha256').update(String(verifier)).digest('hex'), 'utf8');
  const expected = Buffer.from(String(storedHash || ''), 'utf8');
  if (actual.length !== expected.length) {
    crypto.timingSafeEqual(actual, actual);
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

// `db` is the pool, or the client of the transaction that claimed the send
// (claimVerificationSend).
async function issueVerification(user, ip, db = pool) {
  const { selector, verifierHash, token } = mintVerificationToken();
  await db.query(
    'UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
    [user.id]
  );
  await db.query(
    `INSERT INTO email_verifications (user_id, selector, verifier_hash, email, request_ip, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6::int * INTERVAL '1 hour'))`,
    [user.id, selector, verifierHash, user.email, ip || null, VERIFICATION_TTL_HOURS]
  );
  return token;
}

async function sendVerification(user, ip) {
  if (!isMailableAddress(user.email)) {
    return { sent: false, skipped: true, reason: 'unreachable-address' };
  }
  const token = await issueVerification(user, ip);
  return mailVerificationLink(user, token);
}

// The mail half of sendVerification, for a link already issued.
async function mailVerificationLink(user, token) {
  const link = verificationLink(token);
  const result = await sendVerificationEmail({
    to: user.email,
    name: user.name,
    link,
    hours: VERIFICATION_TTL_HOURS,
  });
  // Local development has no Resend key, so without this there is no way to finish a
  // signup on a laptop.
  if (result.skipped && process.env.NODE_ENV !== 'production') {
    console.log(`[auth] verification link for ${user.email}: ${link}`);
  }
  // Awaited, so it is on the row before the caller answers and the request the
  // person makes next reads it.
  if (result.sent !== true) await markVerificationMailFailed(token);
  return result;
}

async function markVerificationMailFailed(token) {
  try {
    // The row is found by the public half of its token, the way the link
    // itself is looked up.
    const parsed = parseVerificationToken(token);
    if (!parsed) return;
    await pool.query(
      'UPDATE email_verifications SET mail_failed_at = NOW() WHERE selector = $1 AND mail_failed_at IS NULL',
      [parsed.selector]
    );
  } catch (err) {
    console.warn('[auth] could not record that a confirmation mail did not leave:', err.message);
  }
}

// Both budgets in this file are counted in SQL over ROLLING windows, one an hour long and
// one a DAY long, plus a fixed minimum gap between sends.
function buildMailBudgetQuery(table, keyColumn, key, ip, legs) {
  const params = [];
  const bind = (value) => { params.push(value); return `$${params.length}`; };
  const parts = [];
  for (const leg of legs) {
    if (!leg.exhausted) continue;
    const column = leg.scope === 'ip' ? 'request_ip' : keyColumn;
    const match = bind(leg.scope === 'ip' ? (ip || null) : key);
    // How many rows have to age out before a slot exists. Zero when the count
    // sits exactly on the limit, which is the ordinary case.
    const offset = bind(Math.max(0, leg.count - leg.limit));
    parts.push(
      `(SELECT created_at FROM ${table}
         WHERE ${column} = ${match} AND created_at > NOW() - INTERVAL '${leg.interval}'
         ORDER BY created_at ASC OFFSET ${offset}::int LIMIT 1) + INTERVAL '${leg.interval}'`
    );
  }
  if (parts.length === 0) return null;
  // GREATEST ignores NULLs and answers NULL only when every argument is NULL,
  // so a leg with no matching row simply does not vote.
  return { sql: `SELECT GREATEST(${parts.join(', ')}) AS frees_at`, params };
}

async function mailBudgetRetryMs(table, keyColumn, key, ip, legs) {
  const q = buildMailBudgetQuery(table, keyColumn, key, ip, legs);
  if (!q) return 0;
  try {
    const { rows } = await pool.query(q.sql, q.params);
    const freesAt = rows[0] && rows[0].frees_at ? new Date(rows[0].frees_at).getTime() : 0;
    return Math.max(0, freesAt - Date.now());
  } catch (err) {
    // A refusal must not become a 500 because the follow-up read failed.
    console.warn('[auth] could not read the mail budget reset time:', err.message);
    return 0;
  }
}

// The counts take every row, because each is an attempt.
async function verificationSendBudget(userId, ip, db = pool) {
  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour')::int AS account_hour,
       COUNT(*) FILTER (WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 day')::int  AS account_day,
       MAX(created_at) FILTER (WHERE user_id = $1 AND (mail_failed_at IS NULL OR mail_failed_at > NOW())) AS account_last,
       COALESCE(BOOL_OR(used_at IS NULL AND expires_at > NOW() AND mail_failed_at IS NULL)
                  FILTER (WHERE user_id = $1), FALSE) AS account_live,
       COUNT(*) FILTER (WHERE request_ip = $2 AND created_at > NOW() - INTERVAL '1 hour')::int AS ip_hour
     FROM email_verifications
     WHERE user_id = $1 OR (request_ip = $2 AND created_at > NOW() - INTERVAL '1 hour')`,
    [userId, ip || null]
  );
  const row = rows[0] || {};
  return {
    accountHour: Number(row.account_hour) || 0,
    accountDay: Number(row.account_day) || 0,
    accountLast: row.account_last ? new Date(row.account_last).getTime() : 0,
    accountLive: row.account_live === true,
    ipHour: Number(row.ip_hour) || 0,
  };
}

// Which legs of the resend budget a reading has used up, and whether the sixty-second gap
// is still running.
function verificationBudgetLegs(budget, now = Date.now()) {
  const tooSoon = Boolean(budget.accountLast && now - budget.accountLast < RESEND_MIN_GAP_MS);
  const legs = [
    { scope: 'account', interval: '1 hour', count: budget.accountHour, limit: RESEND_MAX_PER_HOUR_ACCOUNT,
      exhausted: budget.accountHour >= RESEND_MAX_PER_HOUR_ACCOUNT },
    { scope: 'account', interval: '1 day', count: budget.accountDay, limit: RESEND_MAX_PER_DAY_ACCOUNT,
      exhausted: budget.accountDay >= RESEND_MAX_PER_DAY_ACCOUNT },
    { scope: 'ip', interval: '1 hour', count: budget.ipHour, limit: RESEND_MAX_PER_HOUR_IP,
      exhausted: budget.ipHour >= RESEND_MAX_PER_HOUR_IP },
  ];
  return { tooSoon, legs, capped: legs.some((l) => l.exhausted) };
}

// Signup's own send is not claimed this way: a new account has no sends to
// count, so the only leg it checks is the loose per-IP one, which server.js's
// /api/auth limiter already holds to a handful of requests a minute.
async function claimVerificationSend(user, ip) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('verify-budget:' || $1::text))", [String(user.id)]);
    if (ip) await client.query("SELECT pg_advisory_xact_lock(hashtext('verify-budget-ip:' || $1::text))", [String(ip)]);
    const budget = await verificationSendBudget(user.id, ip, client);
    const { tooSoon, capped } = verificationBudgetLegs(budget);
    if (tooSoon || capped) {
      await client.query('ROLLBACK');
      return { claimed: false, budget };
    }
    const token = await issueVerification(user, ip, client);
    await client.query('COMMIT');
    return { claimed: true, token, budget };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function consumeVerification(rawToken) {
  const parsed = parseVerificationToken(rawToken);
  if (!parsed) return { ok: false, reason: 'invalid' };

  const { rows } = await pool.query(
    `SELECT v.id, v.user_id, v.verifier_hash, v.email, v.used_at, v.expires_at,
            u.email AS current_email, u.email_verified
       FROM email_verifications v
       JOIN users u ON u.id = v.user_id
      WHERE v.selector = $1`,
    [parsed.selector]
  );
  const row = rows[0];
  if (!row) {
    // Equal-cost comparison against a throwaway digest: an unknown selector
    // must not answer faster than a known one.
    verifierMatches(parsed.verifier, crypto.createHash('sha256').update('absent').digest('hex'));
    return { ok: false, reason: 'invalid' };
  }
  if (!verifierMatches(parsed.verifier, row.verifier_hash)) return { ok: false, reason: 'invalid' };

  if (row.used_at) {
    // If the account is already verified, report the state rather than an error: the
    // outcome the user wanted has happened, and nothing is re-verified here.
    return row.email_verified === true
      ? { ok: true, alreadyVerified: true, userId: row.user_id }
      : { ok: false, reason: 'used' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };

  // A link proves ownership of the address it was MAILED to. If the account has
  // since changed its address, this token says nothing about the new one.
  if (canonicalEmail(row.email) !== canonicalEmail(row.current_email)) {
    return { ok: false, reason: 'stale' };
  }

  // Single-use, enforced by the database rather than by the read above: two
  // simultaneous clicks both pass the checks, and exactly one wins here.
  const claimed = await pool.query(
    'UPDATE email_verifications SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING id',
    [row.id]
  );
  if (claimed.rowCount === 0) return { ok: false, reason: 'used' };

  // The guard re-checks the address at write time so an edit that lands between the read
  // and this write cannot get itself stamped as verified.
  const updated = await pool.query(
    `UPDATE users SET email_verified = TRUE, verified_email = email, updated_at = NOW()
      WHERE id = $1 AND LOWER(email) = LOWER($2) RETURNING id`,
    [row.user_id, row.current_email]
  );
  if (updated.rowCount === 0) return { ok: false, reason: 'stale' };

  console.log(`[auth] email verified for user ${row.user_id}`);
  return { ok: true, userId: row.user_id };
}

// For an audience that reinstalls phones and loses password managers, that is not an edge
// case.
const RESET_TTL_MINUTES = 60;
const RESET_MIN_GAP_MS = 60 * 1000;
const RESET_MAX_PER_HOUR_EMAIL = 3;
const RESET_MAX_PER_DAY_EMAIL = 6;
const RESET_MAX_PER_HOUR_IP = 20;

// The one sentence this endpoint is allowed to say. It is deliberately not
// "we sent you an email", because for an address with no account we did not.
const RESET_NEUTRAL_MESSAGE = "If there's an account for that address, we sent a link. Check your inbox, and your spam folder.";

// Same pepper as the ban-evasion digests in routes/users.js, for the same
// reason — an unkeyed SHA-256 of an email address is reversible with a wordlist.
function resetBucketKey(email) {
  const pepper = process.env.BAN_TOMBSTONE_SECRET || process.env.JWT_SECRET || '';
  const canonical = canonicalEmail(email);
  return pepper
    ? crypto.createHmac('sha256', pepper).update(`reset:${canonical}`).digest('hex')
    : crypto.createHash('sha256').update(`reset:${canonical}`).digest('hex');
}

async function resetRequestBudget(emailKey, ip, db = pool) {
  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE email_key = $1 AND created_at > NOW() - INTERVAL '1 hour')::int AS email_hour,
       COUNT(*) FILTER (WHERE email_key = $1 AND created_at > NOW() - INTERVAL '1 day')::int  AS email_day,
       MAX(created_at) FILTER (WHERE email_key = $1) AS email_last,
       COUNT(*) FILTER (WHERE request_ip = $2 AND created_at > NOW() - INTERVAL '1 hour')::int AS ip_hour
     FROM password_reset_requests
     WHERE (email_key = $1 AND created_at > NOW() - INTERVAL '1 day')
        OR (request_ip = $2 AND created_at > NOW() - INTERVAL '1 hour')`,
    [emailKey, ip || null]
  );
  const row = rows[0] || {};
  return {
    emailHour: Number(row.email_hour) || 0,
    emailDay: Number(row.email_day) || 0,
    emailLast: row.email_last ? new Date(row.email_last).getTime() : 0,
    ipHour: Number(row.ip_hour) || 0,
  };
}

function resetBudgetExhausted(budget) {
  return (budget.emailLast && Date.now() - budget.emailLast < RESET_MIN_GAP_MS)
    || budget.emailHour >= RESET_MAX_PER_HOUR_EMAIL
    || budget.emailDay >= RESET_MAX_PER_DAY_EMAIL
    || budget.ipHour >= RESET_MAX_PER_HOUR_IP;
}

// Recorded for every request that gets past the budget, whether or not an
// account was found. That is what makes the budget say nothing about existence.
async function recordResetRequest(emailKey, ip, db = pool) {
  await db.query(
    'INSERT INTO password_reset_requests (email_key, request_ip) VALUES ($1, $2)',
    [emailKey, ip || null]
  );
}

async function claimResetRequest(emailKey, ip) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('reset-budget:' || $1::text))", [emailKey]);
    if (ip) await client.query("SELECT pg_advisory_xact_lock(hashtext('reset-budget-ip:' || $1::text))", [String(ip)]);
    const budget = await resetRequestBudget(emailKey, ip, client);
    if (resetBudgetExhausted(budget)) {
      await client.query('ROLLBACK');
      return { claimed: false, budget };
    }
    await recordResetRequest(emailKey, ip, client);
    await client.query('COMMIT');
    return { claimed: true, budget };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Nothing reads past 24 hours, so a week is already generous.
const RESET_PURGE_INTERVAL_MS = 60 * 60 * 1000;
const RESET_ROW_RETENTION_DAYS = 7;
let lastResetPurge = 0;
// In-flight sweep promises, tracked the same way pendingResetMail is and for
// the same reason: the request never awaits them, tests can.
const pendingResetSweeps = new Set();
function sweepInBackground(label, factory) {
  let p;
  p = Promise.resolve()
    .then(factory)
    .catch((err) => console.error(`[auth] ${label} purge failed:`, err.message))
    .finally(() => pendingResetSweeps.delete(p));
  pendingResetSweeps.add(p);
}
function maybePurgeResetRequests() {
  const now = Date.now();
  if (now - lastResetPurge < RESET_PURGE_INTERVAL_MS) return;
  lastResetPurge = now;
  sweepInBackground('reset request', () => pool.query(
    "DELETE FROM password_reset_requests WHERE created_at < NOW() - INTERVAL '7 days'"
  ));
  // The token rows themselves. Only rows that are ALREADY dead — spent, or past
  // their expiry — and old enough that the check screen is done with them. The
  // dead-state condition, not the age alone, is what makes this sweep unable to
  // touch a live link: a row a reset could still consume has expires_at in the
  // future by definition, so no retention boundary race exists — anything the
  // DELETE can take has been un-consumable for at least the whole window minus
  // the 60-minute TTL. Never touches used_at/expires_at semantics; it only
  // removes rows those semantics have already finished with.
  sweepInBackground('reset token', () => pool.query(
    `DELETE FROM password_resets
      WHERE (used_at IS NOT NULL OR expires_at <= NOW())
        AND created_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [RESET_ROW_RETENTION_DAYS]
  ));
}

// Issue a link, retiring any older unused one for the account in the same
// breath, so at most ONE live reset link exists per account at a time.
async function issueReset(user, ip) {
  const { selector, verifierHash, token } = mintVerificationToken();
  // A missing row answers 'invalid', whose copy already says the true thing, that a newer
  // link replaced this one and only the newest one works.
  await pool.query(
    'DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL',
    [user.id]
  );
  await pool.query(
    `INSERT INTO password_resets (user_id, selector, verifier_hash, email, request_ip, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6::int * INTERVAL '1 minute'))`,
    [user.id, selector, verifierHash, user.email, ip || null, RESET_TTL_MINUTES]
  );
  return token;
}

// Fire-and-forget mail, with the in-flight promises tracked so tests can wait for them
// (see __testing.flushResetMail).
const pendingResetMail = new Set();
function sendResetMailInBackground(label, factory) {
  let p;
  p = Promise.resolve()
    .then(factory)
    .catch((err) => console.error(`[auth] ${label} failed:`, err.message))
    .finally(() => pendingResetMail.delete(p));
  pendingResetMail.add(p);
}

// Decide what a found account gets, and mail it.
function dispatchResetMail(user, ip) {
  // A banned account gets nothing. A reset would not lift the ban (every
  // request still 403s in middleware/auth.js) so the mail would be a lie, and
  // "banned accounts can still generate Flock-branded mail on demand" is a
  // budget an abuser would happily spend.
  if (user.is_banned) {
    console.warn(`[auth] password reset requested for banned account ${user.id} — mailing nothing`);
    return;
  }
  if (!isMailableAddress(user.email)) {
    // The Apple placeholder (@apple-signin.invalid) and evicted-squat
    // tombstones (@unclaimed.invalid) can never receive mail.
    return;
  }
  // OAuth accounts have no password.
  if (user.oauth_provider) {
    sendResetMailInBackground('password reset (oauth notice)', () => sendPasswordResetOAuthEmail({
      to: user.email,
      name: user.name,
      provider: user.oauth_provider,
    }));
    return;
  }
  if (!user.password) {
    // No password and no provider should not exist. Refuse rather than guess.
    console.warn(`[auth] password reset requested for account ${user.id} with no credential of any kind`);
    return;
  }

  sendResetMailInBackground('password reset', async () => {
    const token = await issueReset(user, ip);
    const link = passwordResetLink(token);
    const result = await sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      link,
      minutes: RESET_TTL_MINUTES,
    });
    if (result.skipped && process.env.NODE_ENV !== 'production') {
      console.log(`[auth] password reset link for ${user.email}: ${link}`);
    }
    return result;
  });
}

// Read a reset token without spending it.
async function inspectReset(rawToken) {
  const parsed = parseVerificationToken(rawToken);
  if (!parsed) return { ok: false, reason: 'invalid' };

  const { rows } = await pool.query(
    `SELECT r.id, r.user_id, r.verifier_hash, r.email, r.used_at, r.expires_at,
            u.email AS current_email, u.oauth_provider, u.is_banned,
            (u.password IS NOT NULL) AS has_password,
            (u.venmo_username IS NOT NULL OR u.cashapp_cashtag IS NOT NULL
              OR u.zelle_identifier IS NOT NULL) AS has_payment_handles
       FROM password_resets r
       JOIN users u ON u.id = r.user_id
      WHERE r.selector = $1`,
    [parsed.selector]
  );
  const row = rows[0];
  if (!row) {
    // Equal-cost comparison against a throwaway digest: an unknown selector
    // must not answer faster than a known one.
    verifierMatches(parsed.verifier, crypto.createHash('sha256').update('absent').digest('hex'));
    return { ok: false, reason: 'invalid' };
  }
  if (!verifierMatches(parsed.verifier, row.verifier_hash)) return { ok: false, reason: 'invalid' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  // A link proves control of the address it was MAILED to. If the account has
  // moved to another address since, this token says nothing about the account.
  if (canonicalEmail(row.email) !== canonicalEmail(row.current_email)) return { ok: false, reason: 'invalid' };
  // Setting a password on an OAuth row here would be exactly the silent credential
  // injection the OAuth branch above refuses to do.
  if (row.oauth_provider || !row.has_password) return { ok: false, reason: 'invalid' };
  if (row.is_banned) return { ok: false, reason: 'invalid' };
  return { ok: true, row };
}

// Spend a reset token and set the new password.
async function consumeReset(rawToken, newPassword) {
  const found = await inspectReset(rawToken);
  if (!found.ok) return found;
  const row = found.row;

  // Single-use, enforced by the database rather than by the read above: two
  // simultaneous submissions both pass the checks, and exactly one wins here.
  const claimed = await pool.query(
    'UPDATE password_resets SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING id',
    [row.id]
  );
  if (claimed.rowCount === 0) return { ok: false, reason: 'used' };

  const hashed = await bcrypt.hash(newPassword, SALT_ROUNDS);

  // THE PAYMENT HANDLES GO WITH THE OLD PASSWORD, for the reason the Google
  // claim gives at R5-H3 below. A reset is the other way the owner of an
  // address takes a squatted row back: the squatter registers the address,
  // somebody clicks the stray confirmation mail, the row is verified, the
  // squatter writes their own venmo_username, cashapp_cashtag and
  // zelle_identifier onto it, and the real owner, told "Email already
  // registered" at signup, uses Forgot password. The bump below ends the
  // squatter's sessions and the new password ends their credential, and
  // neither one removes the handles, so every bill split the owner ran from
  // then on would have told their friends to pay the squatter. Nothing here
  // can tell that owner from somebody who simply forgot their password, so
  // both lose the handles. ACCEPTED COST, the same one the claim took: a
  // genuine user types their handles into Settings once more after a reset.
  const updated = await pool.query(
    `UPDATE users SET password = $1, token_version = token_version + 1,
            venmo_username = NULL, cashapp_cashtag = NULL, zelle_identifier = NULL,
            updated_at = NOW()
      WHERE id = $2 AND oauth_provider IS NULL AND is_banned IS NOT TRUE AND LOWER(email) = LOWER($3)
      RETURNING id`,
    [hashed, row.user_id, row.current_email]
  );
  if (updated.rowCount === 0) return { ok: false, reason: 'invalid' };

  // Any other link this account is holding dies with the one just spent.
  await pool.query(
    'UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
    [row.user_id]
  );

  console.warn(`[auth] password reset completed for user ${row.user_id}`);
  return {
    ok: true,
    userId: row.user_id,
    email: row.current_email,
    paymentHandlesCleared: row.has_payment_handles === true,
  };
}

// 'claim' the row PROVED it owns this address.
function claimDecision(existing, providerEmail) {
  // A NOT NULL column, so anything other than a literal false is verified. Rows
  // that predate migration 011 were grandfathered to TRUE.
  if (existing.email_verified === false) {
    return existing.verified_email ? 'refuse' : 'evict';
  }
  // Grandfathered row with no recorded address: trust the address it holds,
  // which is exactly the pre-round-16 behaviour.
  if (!existing.verified_email) return 'claim';
  return canonicalEmail(existing.verified_email) === canonicalEmail(providerEmail) ? 'claim' : 'refuse';
}

// Take the ADDRESS away from a never-verified row without taking its data.
async function releaseSquattedAddress(existing, req) {
  // The tombstone carries random bytes, not just the row id. users.email is
  // UNIQUE, and `PUT /api/users/profile` accepts any well-formed address —
  // including `released+42@unclaimed.invalid`. A predictable tombstone would
  // therefore let anyone PARK the exact address a future eviction of user 42
  // needs, turning that user's rightful owner's Google sign-in into a UNIQUE
  // violation and a permanent 500. Unguessable removes the pre-image entirely.
  const tombstone = `released+${existing.id}.${crypto.randomBytes(6).toString('hex')}@unclaimed.invalid`;
  const result = await pool.query(
    `UPDATE users
        SET email = $1, email_verified = FALSE, verified_email = NULL,
            venmo_username = NULL, cashapp_cashtag = NULL, zelle_identifier = NULL,
            token_version = token_version + 1, updated_at = NOW()
      WHERE id = $2 AND email_verified = FALSE
      RETURNING id`,
    [tombstone, existing.id]
  );
  // Zero rows means the row verified itself between our read and this write.
  // Losing that race must not displace a now-legitimate account.
  if (result.rowCount === 0) return false;
  await pool.query(
    'UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
    [existing.id]
  );
  revokeUserSessions(req.app.get('io'), existing.id);
  console.warn(`[auth] released squatted address from unverified account ${existing.id}`);
  return true;
}

// What counts as holding something: a friendship either way that is accepted
// or pending, any flock membership, a DM sent or received, a message sent in
// a flock, or money: Flock Pro (is_premium), or a Stripe customer, which
// services/proBilling.js writes the first time the account starts a web
// checkout (migration 073) and which its subscriptions bill through. Money is
// the one most of these rows can hold. UNVERIFIED_DENY in middleware/auth.js
// keeps an unconfirmed account from requesting or accepting friends and from
// making or joining flocks, but POST /api/pro/checkout has no such gate, so a
// person who signed up, never tapped the link and bought Pro on the web had
// nothing else in the row. The eviction leaves is_premium and
// stripe_customer_id on the tombstoned row, so the subscription went on
// billing an account nobody could sign in to, the new account started free,
// and the Manage page that cancels it sat behind that dead sign-in. A row with
// none of these is the squat the eviction exists for and is evicted on the
// first tap, as it always was. Nothing here is a new door:
// only a caller whose provider vouched for this very address reaches the
// eviction at all, so the warning tells them nothing about an address they
// have not proved they read.
const WARNED_EVICTION_TTL_MS = 10 * 60 * 1000;
const WARNED_EVICTION_MAX_KEYS = 20000;
const WARNED_EVICTION_LOW_WATER = Math.floor(WARNED_EVICTION_MAX_KEYS * 0.9);
const warnedEvictions = new Map();

function warnedEvictionKey(provider, sub, userId) {
  return crypto.createHash('sha256')
    .update(`unconfirmed-warning:${provider}:${String(sub)}:${userId}`)
    .digest('hex');
}

function evictionWasWarned(key, now = Date.now()) {
  const expiresAt = warnedEvictions.get(key);
  if (!expiresAt) return false;
  if (now >= expiresAt) { warnedEvictions.delete(key); return false; }
  return true;
}

// Soonest-to-expire first down to a low water, the rule markOauthIdentityUsed
// spells out: never a clear(), and never a sort on every write of a full map.
function rememberEvictionWarning(key, now = Date.now()) {
  if (warnedEvictions.size >= WARNED_EVICTION_MAX_KEYS) {
    for (const [k, v] of warnedEvictions) if (now >= v) warnedEvictions.delete(k);
    if (warnedEvictions.size >= WARNED_EVICTION_MAX_KEYS) {
      const bySoonest = [...warnedEvictions.entries()].sort((a, b) => a[1] - b[1]);
      for (const [k] of bySoonest) {
        if (warnedEvictions.size <= WARNED_EVICTION_LOW_WATER) break;
        warnedEvictions.delete(k);
      }
    }
  }
  warnedEvictions.set(key, now + WARNED_EVICTION_TTL_MS);
}

// `is_premium IS TRUE` because migration 001 added the column nullable, and a
// NULL is not Pro (services/entitlements.js reads only a literal true).
async function unconfirmedRowHoldsActivity(userId) {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM friendships
                     WHERE (requester_id = $1 OR addressee_id = $1)
                       AND status IN ('accepted', 'pending'))
         OR EXISTS (SELECT 1 FROM flock_members WHERE user_id = $1)
         OR EXISTS (SELECT 1 FROM direct_messages WHERE sender_id = $1 OR receiver_id = $1)
         OR EXISTS (SELECT 1 FROM messages WHERE sender_id = $1)
         OR EXISTS (SELECT 1 FROM users
                     WHERE id = $1 AND (is_premium IS TRUE OR stripe_customer_id IS NOT NULL)) AS holds`,
    [userId]
  );
  return rows[0]?.holds === true;
}

const unconfirmedAccountMessage = (providerLabel) => 'This email already has a Flock account that was never confirmed. '
  + 'To keep its friends and plans, sign in with its email and password. '
  + `To start a new account with ${providerLabel} instead, tap Continue with ${providerLabel} again.`;

// Runs where the eviction would, after every gate that can refuse the request.
async function warnBeforeEvictingUsedAccount(res, existing, provider, sub, providerLabel) {
  if (!(await unconfirmedRowHoldsActivity(existing.id))) return false;
  const key = warnedEvictionKey(provider, sub, existing.id);
  if (evictionWasWarned(key)) {
    console.warn(`[auth] ${providerLabel} sign-in evicting unconfirmed account ${existing.id} after a warning`);
    return false;
  }
  rememberEvictionWarning(key);
  console.warn(`[auth] ${providerLabel} sign-in warned before evicting unconfirmed account ${existing.id}, which holds activity`);
  res.status(409).json({ error: unconfirmedAccountMessage(providerLabel), unconfirmedAccount: true });
  return true;
}

function forgetEvictionWarning(provider, sub, userId) {
  warnedEvictions.delete(warnedEvictionKey(provider, sub, userId));
}

// A reconfirm never reaches it: the delete and export dialogs have no other button to
// send anybody to (THE DELETE AND EXPORT DIALOGS on the Google route).
const SIGNS_IN_WITH = {
  google: 'This email already has a Flock account that signs in with Google. Tap Continue with Google.',
  apple: 'This email already has a Flock account that signs in with Apple. Tap Continue with Apple.',
};

// Anything else, of any type, reads as absent, which is also today's behaviour.
function oauthIntent(reqBody) {
  const value = reqBody ? reqBody.intent : undefined;
  return value === 'signin' || value === 'create' ? value : null;
}

const NO_ACCOUNT_YET = {
  google: 'No Flock account uses this Google account yet.',
  apple: 'No Flock account uses this Apple ID yet.',
};

// GIDSignIn restores the previous sign-in silently and, while the ID token it cached at
// that sign-in is still fresh, hands back THAT token.
async function reconfirmReplayOwner(req, payload) {
  if (!req.body || req.body.reconfirm !== true) return null;
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  if (!process.env.JWT_SECRET) return null;
  let decoded;
  try {
    decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
  } catch {
    return null;
  }
  if (!decoded || !Number.isInteger(decoded.userId)) return null;
  const { rows } = await pool.query(
    'SELECT id, oauth_provider, oauth_id, token_version FROM users WHERE id = $1',
    [decoded.userId]
  );
  const row = rows[0];
  if (!row) return null;
  if (issuedTokenVersion(decoded) !== currentTokenVersion(row)) return null;
  if (row.oauth_provider !== 'google' || row.oauth_id == null) return null;
  if (String(row.oauth_id) !== String(payload.sub)) return null;
  return row.id;
}

// server.js rate limits /api/auth at 10/min PER IP. That is a speed limit on
// one attacker's connection, not on attempts against one account: a credential
// stuffing run spread over a botnet (or a few hundred cloud IPs) gets an
// unbounded number of guesses at a single password, and nothing anywhere
// counts failures per account. Passwords here are 8 chars with one uppercase
// and one digit, which is well inside range for that.
const LOGIN_FAIL_LIMIT = 10;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX_KEYS = 20000;
const loginFailures = new Map();

function loginLockedFor(key, now = Date.now()) {
  const entry = loginFailures.get(key);
  if (!entry) return 0;
  if (now >= entry.expiresAt) { loginFailures.delete(key); return 0; }
  return entry.count >= LOGIN_FAIL_LIMIT ? entry.expiresAt - now : 0;
}

// Evict down to 90%, not to the ceiling: stopping exactly at the ceiling makes
// a map held at the ceiling sort itself on every failed login, which is a CPU
// lever an unauthenticated caller controls. Same low-water rule and the same
// number as routes/publicCrowd.js and utils/probeBudget.js.
const LOGIN_FAIL_LOW_WATER = Math.floor(LOGIN_FAIL_MAX_KEYS * 0.9);

// SECURITY-AUDIT-auth.md R2-2 (MEDIUM). This used to end in
// `loginFailures.clear()`, which reset EVERY account's counter at once — and
// `key` is a canonical address off an UNAUTHENTICATED route, so the caller
// chose when that happened. Credential-stuff `victim@example.com` to the
// 10-failure lockout, then fire 20,001 failures at distinct random addresses;
// the 20,001st wiped the victim's counter and the run resumed from zero. The
// control got weaker the harder it was pushed, which is the exact anti-pattern
// routes/publicCrowd.js, routes/venueSearch.js, routes/safety.js,
// routes/checkin.js, routes/friends.js and utils/blocks.js each already carry a
// comment about. The two maps in this file were the ones that sweep missed.
function evictLoginFailures(now) {
  for (const [k, v] of loginFailures) if (now >= v.expiresAt) loginFailures.delete(k);
  if (loginFailures.size <= LOGIN_FAIL_MAX_KEYS) return;
  const byConsumption = [...loginFailures.entries()].sort((a, b) => a[1].count - b[1].count);
  for (const [k] of byConsumption) {
    if (loginFailures.size <= LOGIN_FAIL_LOW_WATER) break;
    loginFailures.delete(k);
  }
}

function recordLoginFailure(key, now = Date.now()) {
  // Bounded: an attacker cycling addresses must not grow this without limit.
  if (loginFailures.size > LOGIN_FAIL_MAX_KEYS) evictLoginFailures(now);
  const entry = loginFailures.get(key);
  if (!entry || now >= entry.expiresAt) {
    loginFailures.set(key, { count: 1, expiresAt: now + LOGIN_FAIL_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

function clearLoginFailures(key) {
  loginFailures.delete(key);
}

// RESERVED BEFORE THE FIRST AWAIT, NOT RECORDED AFTER THE LAST ONE. /login used
// to read the lock, then await the user lookup and the bcrypt compare, and only
// then record the failure. Every request of a parallel burst therefore read the
// same unlocked counter, so a hundred guesses fired together were a hundred
// guesses checked against the password, whatever LOGIN_FAIL_LIMIT said. The
// attempt now takes its slot in the same synchronous step as the check, so the
// request after the limit finds the address locked however many are in flight.
function reserveLoginAttempt(key, now = Date.now()) {
  const lockedMs = loginLockedFor(key, now);
  if (lockedMs > 0) return { lockedMs, slot: null };
  recordLoginFailure(key, now);
  return { lockedMs: 0, slot: loginFailures.get(key) || null };
}

function settleLoginFailure(key, slot, now = Date.now()) {
  if (!slot || loginFailures.get(key) !== slot) recordLoginFailure(key, now);
}

function releaseLoginAttempt(key, slot) {
  if (!slot || loginFailures.get(key) !== slot) return;
  if (slot.count <= 1) loginFailures.delete(key);
  else slot.count -= 1;
}

// A provider identity token is a bearer credential and was accepted here as
// many times as anyone cared to present it. Anything that saw one once — a
// proxy log, a crash report, an analytics SDK that captured the request body, a
// shared device's URL history — could sign in as that user for the rest of the
// window. Nothing in the previous code made a token single-use.
//
// ONE cache for BOTH providers (SECURITY-AUDIT-auth.md R2-3). An earlier change built
// this for Apple only, and the Google handler sitting immediately below it in
// the same file got neither this nor the nonce check — so the provider with the
// LONGER window was the unprotected one: a Google ID token lives ~1 hour
// against Apple's ~10 minutes. That mattered more than "one extra session",
// because the Flock JWT a replay mints carries a fresh `iat`, and a fresh `iat`
// is the entire sudo-mode proof for an OAuth account (hasFreshSession in
// routes/users.js) — so one captured credential reached account deletion, the
// phone-number change and the full data export.
const OAUTH_REPLAY_MAX_KEYS = 20000;
//   * Apple  - `exp` is `iat + 600` (10 min) and jsonwebtoken's clockTolerance
//     defaults to 0, so ~10 minutes.
// The cap was 15 minutes, inherited from when this cache was Apple-only, where
// 15 > 10 made it true. Against Google it lapsed ~50 minutes before the
// credential did, so the same unmodified credential minted another session
// after a 15-minute wait, with no encoding trick at all. The TTL is now
// derived per token from that token's own `exp` + skew; the cap below is the
// backstop for a token with no usable `exp`, and it must be at least the
// longest acceptance window of the two providers: 70 >= 65.
const OAUTH_VERIFIER_SKEW_MS = 5 * 60 * 1000;
const OAUTH_REPLAY_MAX_TTL_MS = 70 * 60 * 1000;
const OAUTH_REPLAY_MIN_TTL_MS = 60 * 1000;
// Same low-water rule as the login throttle above and routes/publicCrowd.js.
const OAUTH_REPLAY_LOW_WATER = Math.floor(OAUTH_REPLAY_MAX_KEYS * 0.9);
const oauthTokensUsed = new Map();

// The claims that identify ONE issuance of one credential.
const OAUTH_IDENTITY_CLAIMS = ['iss', 'aud', 'azp', 'sub', 'iat', 'exp', 'nonce', 'jti', 'at_hash'];

// Canonical spelling of the signature segment: decode, then re-encode.
function canonicalJwtSignature(rawToken) {
  const segments = String(rawToken == null ? '' : rawToken).split('.');
  if (segments.length !== 3) return null;
  const bytes = Buffer.from(segments[2], 'base64url');
  return bytes.length > 0 ? bytes.toString('base64url') : segments[2];
}

// Returns null when the token cannot be identified at all - no `sub`, or not three
// segments.
function oauthIdentityKey(provider, payload, rawToken) {
  if (!payload || typeof payload !== 'object') return null;
  const sub = payload.sub == null ? '' : String(payload.sub);
  if (!sub) return null;
  const signature = canonicalJwtSignature(rawToken);
  if (signature === null) return null;
  const parts = [String(provider), signature];
  for (const claim of OAUTH_IDENTITY_CLAIMS) {
    const value = payload[claim];
    // `aud` is an array in some issuers' tokens; everything else is scalar.
    parts.push(Array.isArray(value) ? value.map(String).join(',') : (value == null ? '' : String(value)));
  }
  // Length-prefixed so no combination of claim values can spell another one.
  return crypto.createHash('sha256')
    .update(parts.map((part) => `${part.length}:${part}`).join('|'))
    .digest('hex');
}

// oauthIdentityKey above cannot key an access token: it is an opaque bearer string, not a
// JWT, so there is no payload to read and no signature segment to canonicalise.
function googleAccessTokenKey(accessToken) {
  if (typeof accessToken !== 'string' || accessToken === '') return null;
  return crypto.createHash('sha256').update(`google:access_token:${accessToken}`).digest('hex');
}

function oauthIdentityWasUsed(identityKey, now = Date.now()) {
  if (!identityKey) return false;
  const expiresAt = oauthTokensUsed.get(identityKey);
  if (!expiresAt) return false;
  if (now > expiresAt) {
    oauthTokensUsed.delete(identityKey);
    return false;
  }
  return true;
}

function markOauthIdentityUsed(identityKey, expSeconds, now = Date.now()) {
  if (!identityKey) return;
  if (oauthTokensUsed.size > OAUTH_REPLAY_MAX_KEYS) {
    for (const [k, v] of oauthTokensUsed) if (now >= v) oauthTokensUsed.delete(k);
    // Evict SOONEST-TO-EXPIRE first instead, down to a low-water mark.
    if (oauthTokensUsed.size > OAUTH_REPLAY_MAX_KEYS) {
      const bySoonest = [...oauthTokensUsed.entries()].sort((a, b) => a[1] - b[1]);
      for (const [k] of bySoonest) {
        if (oauthTokensUsed.size <= OAUTH_REPLAY_LOW_WATER) break;
        oauthTokensUsed.delete(k);
      }
    }
  }
  // `exp + skew`, not `exp`: the last instant the verifier still accepts this
  // credential is the last instant the entry has to exist for.
  const exp = Number(expSeconds);
  const acceptedUntil = Number.isFinite(exp)
    ? exp * 1000 + OAUTH_VERIFIER_SKEW_MS
    : now + OAUTH_REPLAY_MAX_TTL_MS;
  const ttl = Math.min(Math.max(acceptedUntil - now, OAUTH_REPLAY_MIN_TTL_MS), OAUTH_REPLAY_MAX_TTL_MS);
  oauthTokensUsed.set(identityKey, now + ttl);
}

// That shape is what an earlier change found. The CHECK and the RECORD were separated by
// four-plus `await pool.query` calls, and every `await` yields the event loop,
// so N SIMULTANEOUS presentations of one captured credential all read an empty
// cache before any of them wrote to it. All N minted a session with a fresh
// `iat`, and a fresh `iat` is the entire sudo-mode proof for an OAuth account
// (hasFreshSession in routes/users.js): account deletion, the phone-number
// change and the full data export are reachable from each one. An earlier change's
// re-keying (R3-A2) fixed WHICH key is written and left WHEN it is written
// alone, so it closed sequential replay and did nothing to the parallel case.
function claimOauthIdentity(identityKey, expSeconds, now = Date.now()) {
  if (!identityKey) return false;
  // No `await` between these two calls. That is the invariant.
  if (oauthIdentityWasUsed(identityKey, now)) return false;
  markOauthIdentityUsed(identityKey, expSeconds, now);
  return true;
}

function releaseOauthIdentityClaim(identityKey) {
  if (!identityKey) return;
  oauthTokensUsed.delete(identityKey);
}

// Server-issued OAuth nonces, shared by Apple and Google for the same reason
// the replay cache above is shared: two stores drift, and the drift is exactly
// what R2-3 found. POST /api/auth/apple/nonce and POST /api/auth/google/nonce
// both hand one out of this store; the client passes it to the provider (Apple
// native SDKs want SHA-256 of it, Apple's JS SDK hashes it for you, Google
// Identity Services echoes the raw value) and sends the raw value back with the
// identity token. We accept either spelling in the token's `nonce` claim,
// compared in constant time, and the nonce is spent on first use.
const OAUTH_NONCE_TTL_MS = 10 * 60 * 1000;
const OAUTH_NONCE_MAX_KEYS = 20000;
const OAUTH_NONCE_LOW_WATER = Math.floor(OAUTH_NONCE_MAX_KEYS * 0.9);
const oauthNonces = new Map();

function issueOauthNonce(now = Date.now()) {
  if (oauthNonces.size > OAUTH_NONCE_MAX_KEYS) {
    for (const [k, v] of oauthNonces) if (now >= v) oauthNonces.delete(k);
    // Bounded eviction, soonest-to-expire first, for the same reason the replay cache
    // above uses it.
    if (oauthNonces.size > OAUTH_NONCE_MAX_KEYS) {
      const bySoonest = [...oauthNonces.entries()].sort((a, b) => a[1] - b[1]);
      for (const [k] of bySoonest) {
        if (oauthNonces.size <= OAUTH_NONCE_LOW_WATER) break;
        oauthNonces.delete(k);
      }
    }
  }
  const nonce = crypto.randomBytes(24).toString('base64url');
  oauthNonces.set(nonce, now + OAUTH_NONCE_TTL_MS);
  return nonce;
}

// Validity is checked early, the nonce is spent next to markOauthIdentityUsed.
function oauthNonceValid(nonce, now = Date.now()) {
  const expiresAt = oauthNonces.get(nonce);
  if (!expiresAt) return false;
  if (now >= expiresAt) { oauthNonces.delete(nonce); return false; }
  return true;
}

function spendOauthNonce(nonce) {
  if (nonce) oauthNonces.delete(nonce);
}

// Constant-time string equality that tolerates different lengths.
function constantTimeEquals(a, b) {
  const left = Buffer.from(String(a == null ? '' : a), 'utf8');
  const right = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

// Accept both, in constant time.
function oauthNonceClaimMatches(tokenNonce, suppliedNonce) {
  const hashed = crypto.createHash('sha256').update(String(suppliedNonce)).digest('hex');
  const rawOk = constantTimeEquals(tokenNonce, suppliedNonce);
  const hashOk = constantTimeEquals(tokenNonce, hashed);
  return rawOk || hashOk;
}

// Age gate (C4) — SERVER-SIDE enforcement.
const { ageFromDob, yearEndDob, MIN_AGE } = require('../utils/age');
// utils/clientShell.js says how the app is recognised and why that is enough.
const { isIOSAppRequest } = require('../utils/clientShell');
const UNDERAGE_MSG = "We can't create a Flock account for you.";

// The two refusals a person meets most on the email doors, each worded with
// what to do next rather than only what went wrong: "Email already registered"
// and "Invalid email or password" named the problem and left the fix to be
// guessed. Neither says more than it did: the sign-up refusal already told the
// caller the address had an account, and the sign-in one still does not say
// which of the two fields was wrong (the enumeration rule above /login).
const EMAIL_TAKEN_MSG = 'This email already has a Flock account. Sign in instead, and reset the password there if you need to.';
const LOGIN_MISMATCH_MSG = 'That email and password do not match. Check them and try again, or reset your password.';

// Keys are keyed HMAC digests, never plaintext, for the same reason
// resetBucketKey digests its addresses — and more so here, because this map is
// by construction a list of addresses children typed. The FAQ's safe harbor
// for age-screen data is exactly "use it only to determine age, keep it no
// longer than necessary": a digest can answer "is this a retry?" and nothing
// else, and it expires. In-memory and bounded like the login throttle: per
// process, reset on deploy, a real ceiling on the single-instance deployment.
const UNDERAGE_EMAIL_TTL_MS = 24 * 60 * 60 * 1000;
const UNDERAGE_IP_TTL_MS = 15 * 60 * 1000;
// The whole map's ceiling, and the only thing that triggers an eviction pass.
const UNDERAGE_MAX_KEYS = 20000;
// SECURITY-AUDIT-auth.md A5-2 (MEDIUM): the two kinds of entry get SEPARATE budgets, and
// the two shares add up to exactly UNDERAGE_MAX_KEYS.
const UNDERAGE_EMAIL_MAX_KEYS = 18000;
const UNDERAGE_IP_MAX_KEYS = 2000;
// Evict down to a low water rather than to the ceiling, for the reason
// evictLoginFailures above spells out: a class held AT its ceiling sorts itself
// on every refused signup, which is a CPU lever an unauthenticated caller
// controls. The email class uses the house 90%. The IP class uses 50% instead,
// because it is a tenth the size and a proportional gap would leave only 200
// writes between full passes; at 50% there are at least a thousand.
const UNDERAGE_EMAIL_LOW_WATER = Math.floor(UNDERAGE_EMAIL_MAX_KEYS * 0.9);
const UNDERAGE_IP_LOW_WATER = Math.floor(UNDERAGE_IP_MAX_KEYS * 0.5);
// The floor no flood can push the map below.
const UNDERAGE_LOW_WATER = UNDERAGE_EMAIL_LOW_WATER;
const underageAttempts = new Map();

// The key carries its CLASS in plaintext ahead of the digest.
function underageDigest(label, canonical) {
  const pepper = process.env.BAN_TOMBSTONE_SECRET || process.env.JWT_SECRET || '';
  return pepper
    ? crypto.createHmac('sha256', pepper).update(`underage:${label}:${canonical}`).digest('hex')
    : crypto.createHash('sha256').update(`underage:${label}:${canonical}`).digest('hex');
}

function underageKey(kind, value) {
  const canonical = kind === 'email' ? canonicalEmail(value) : String(value);
  return `${kind}:${underageDigest(kind, canonical)}`;
}

// See recordUnderageAttempt below for the reasoning; this is only the key.
function underagePairKey(email, ip) {
  return `email:${underageDigest('email+ip', `${canonicalEmail(email)}\u0000${String(ip)}`)}`;
}

// THE FIX: TWO BUDGETS, NOT ONE ORDERING. Email entries and IP entries are now
// counted, capped and evicted SEPARATELY (UNDERAGE_EMAIL_MAX_KEYS /
// UNDERAGE_IP_MAX_KEYS). Neither class can spend a single deletion on the
// other, so the "immune end" that made the flood work does not exist. Two
// alternatives were weighed and rejected:
//   * sorting on remaining lifetime as a FRACTION of each entry's own TTL —
//     one line, but it makes the two classes compete on a scale that has no
//     operational meaning, and a later change to either TTL silently re-tunes
//     which class gets deleted;
//   * evicting by insertion age within one map — the ordering the round-23
//     comment argues AGAINST, correctly: the victim's entry is the oldest one
//     there, so age-first deletes precisely the entry the attacker wants gone.
//
// The eviction PASS is triggered by the whole map crossing UNDERAGE_MAX_KEYS,
// and the two class ceilings sum to exactly that number. That equality is what
// makes a pass always find work: if the total is over 20,000 then by pigeonhole
// at least one class is over its own ceiling. Without it, a map sitting at
// 18,000 email + 2,000 IP would sort 20,000 entries on every single refused
// signup and delete nothing — the exact CPU lever the low-water rule exists to
// prevent.
function evictUnderageClass(prefix, maxKeys, lowWater) {
  const mine = [];
  for (const entry of underageAttempts) if (entry[0].startsWith(prefix)) mine.push(entry);
  if (mine.length <= maxKeys) return;
  // Within one class every TTL is identical, so this is newest-first: the flooder's own
  // writes, never the older block they are aimed at.
  mine.sort((a, b) => b[1] - a[1]);
  let size = mine.length;
  for (const [k] of mine) {
    if (size <= lowWater) break;
    underageAttempts.delete(k);
    size -= 1;
  }
}

function evictUnderageAttempts(now = Date.now()) {
  for (const [k, v] of underageAttempts) if (now >= v) underageAttempts.delete(k);
  if (underageAttempts.size <= UNDERAGE_MAX_KEYS) return;
  evictUnderageClass('email:', UNDERAGE_EMAIL_MAX_KEYS, UNDERAGE_EMAIL_LOW_WATER);
  evictUnderageClass('ip:', UNDERAGE_IP_MAX_KEYS, UNDERAGE_IP_LOW_WATER);
}

// THE LOCKOUT HALF, which is what this round found. The EMAIL half of that
// memory used to be written from `POST /api/auth/signup` on an address that is
// nothing more than a string in an UNAUTHENTICATED request body. Nobody proved
// they could read that mailbox. So one request — victim's address, a birthday
// in 2020 — wrote a 24-hour block against a stranger's address, and
// underageBlocked is consulted by password signup AND the Google create branch
// AND the Apple create branch, so all three of the victim's doors answered the
// same neutral refusal. authLimiter allows on the order of 14,400 addresses a
// day from one IP and the block clears only on its TTL or a redeploy, so it was
// a renewable, self-service denial of any chosen person's account, with no way
// for the victim to tell it from a genuine age refusal and no way out.
function recordUnderageAttempt(email, ip, now = Date.now(), { addressProved = false } = {}) {
  // Bounded: a spray of refused signups must not grow this without limit — and
  // must never be able to EMPTY it. Never clear().
  if (underageAttempts.size > UNDERAGE_MAX_KEYS) evictUnderageAttempts(now);
  if (typeof email === 'string' && email.includes('@')) {
    // Exactly one email-class entry per refusal, either way, so the class budget
    // arithmetic above is unchanged.
    if (addressProved) {
      underageAttempts.set(underageKey('email', email), now + UNDERAGE_EMAIL_TTL_MS);
    } else if (ip) {
      underageAttempts.set(underagePairKey(email, ip), now + UNDERAGE_EMAIL_TTL_MS);
    }
  }
  if (ip) underageAttempts.set(underageKey('ip', ip), now + UNDERAGE_IP_TTL_MS);
}

function underageBlocked(email, ip, now = Date.now()) {
  const keys = [];
  if (typeof email === 'string' && email.includes('@')) {
    // Both spellings, because a mailbox can have been refused either way and the reader
    // does not know which.
    keys.push(underageKey('email', email));
    if (ip) keys.push(underagePairKey(email, ip));
  }
  if (ip) keys.push(underageKey('ip', ip));
  for (const key of keys) {
    const expiresAt = underageAttempts.get(key);
    if (expiresAt === undefined) continue;
    if (now >= expiresAt) { underageAttempts.delete(key); continue; }
    return true;
  }
  return false;
}

// `date_of_birth` reaches here straight off the body. Only /signup
// validates it (isISO8601); the login and OAuth paths do not, so anything
// Date() can parse — a number of milliseconds, an array — passed ageFromDob
// and then went into a DATE column, where pg rejected it and the sign-in 500'd.
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/;

// The ONE place a client-supplied date of birth is turned into something safe
// to store. The re-audit: the shape check above lived only inside
// enforceDobOnLogin, so the Google and Apple ACCOUNT-CREATION branches took
// `req.body.date_of_birth` straight off the body, ran it through ageFromDob —
// which is `new Date(x)`, and `new Date(946684800000)` and
// `new Date(['2000-01-01'])` both parse — and then handed the SAME raw value to
// pg as a parameter for a DATE column. That is the exact round-15 bug, still
// live on the two paths that were not audited with it: a 500 on sign-in from a
// body shape an attacker picks. Returns the trimmed string, or null meaning
// "no usable date of birth was supplied".
function suppliedDob(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_DOB_LENGTH) return null;
  if (!ISO_DATE_RE.test(trimmed)) return null;
  return ageFromDob(trimmed) === null ? null : trimmed.slice(0, 10);
}

// Nothing sent for a date of birth: the key missing, JSON null, or an empty or all-blank
// string.
function dobAbsent(raw) {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
}

async function enforceDobOnLogin(user, req, res, { persist = true } = {}) {
  const storedAge = ageFromDob(user.date_of_birth);
  if (storedAge !== null && storedAge < MIN_AGE) {
    res.status(403).json({ error: UNDERAGE_MSG });
    return false;
  }
  if (user.date_of_birth) return true;
  // A full date the app sends anyway (an older build that still asked) is judged below
  // the same as the website's, under-13 freeze included.
  if (isIOSAppRequest(req)) {
    const offered = req.body && req.body.dob_granularity !== 'year'
      ? suppliedDob(req.body.date_of_birth)
      : null;
    if (!offered) return true;
  }
  // Account creation asks for a birth YEAR and the screens send December 31 of it, the
  // conservative end, so a stranger who is under age is refused rather than admitted.
  if (req.body && req.body.dob_granularity === 'year') {
    res.status(403).json({
      error: 'This account already exists and has no date of birth on file. Sign in to it and add your full date of birth there.',
      needsDob: true,
    });
    return false;
  }
  const supplied = suppliedDob(req.body.date_of_birth);
  const age = supplied ? ageFromDob(supplied) : null;
  if (age === null) {
    res.status(403).json({ error: 'Add your date of birth to continue.', needsDob: true });
    return false;
  }
  if (age < MIN_AGE) {
    // The account holder just told us they are under 13.
    await pool.query(
      'UPDATE users SET date_of_birth = $1, token_version = token_version + 1 WHERE id = $2',
      [supplied, user.id]
    );
    revokeUserSessions(req.app.get('io'), user.id);
    // PROVED (R5-H1) only when the ROW proved its address. This runs after
    // /login has checked the password, or after a provider token verified for
    // this row, so the caller holds the account; but a password account that
    // never confirmed its address holds a string somebody typed at signup.
    recordUnderageAttempt(user.email, req.ip, Date.now(), { addressProved: user.email_verified === true });
    res.status(403).json({ error: UNDERAGE_MSG });
    return false;
  }
  // A row the caller does not hold yet: the passing date waits for the call
  // after the claim (see `persist` above this function).
  if (!persist) return true;
  // guarded on date_of_birth IS NULL. Two concurrent sign-ins can
  // both read the row while its date is NULL; if the other one supplied an
  // under-13 date (persisting the actual knowledge above) and this one
  // supplies a passing date, an unguarded write here OVERWROTE the child date
  // — the knowledge the paragraph above promises cannot be un-known was
  // erased by a request racing it, and this request then signed in. The guard
  // makes the first write win. Losing it means somebody else's date landed
  // between our read and this write, so re-read what landed and hold this
  // sign-in to THAT date, exactly as the freeze at the top would have.
  const persisted = await pool.query(
    'UPDATE users SET date_of_birth = $1 WHERE id = $2 AND date_of_birth IS NULL RETURNING date_of_birth',
    [supplied, user.id]
  );
  if (persisted.rowCount === 0) {
    const reread = await pool.query('SELECT date_of_birth FROM users WHERE id = $1', [user.id]);
    const landed = reread.rows[0] ? reread.rows[0].date_of_birth : null;
    const landedAge = ageFromDob(landed);
    if (landedAge !== null && landedAge < MIN_AGE) {
      res.status(403).json({ error: UNDERAGE_MSG });
      return false;
    }
    user.date_of_birth = landed || supplied;
    return true;
  }
  user.date_of_birth = supplied;
  return true;
}
const { isDisposableEmail } = require('../utils/disposableEmail');

// Ban-evasion tombstones (migration 012, routes/users.js). Deleting a BANNED
// account leaves keyed one-way digests of the email, phone and OAuth identity
// it used; this file owns every account CREATION path, so this file is where
// they have to be consulted or the whole control is inert.
function banTombstones() {
  return require('./users');
}

// The user can rename in onboarding.
function clampName(value) {
  return [...value].length > MAX_NAME ? [...value].slice(0, MAX_NAME).join('') : value;
}

function safeOAuthDisplayName(rawName, email, provider) {
  const candidate = typeof rawName === 'string' ? clampName(stripHtml(rawName.trim()).trim()) : '';
  if (candidate && moderateText(candidate).allowed) return candidate;

  const local = typeof email === 'string'
    ? email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)
    : '';
  const placeholder = local && moderateText(local).allowed ? local : 'Friend';
  console.warn(`[auth] ${provider} display name failed moderation or was empty — storing placeholder "${placeholder}"`);
  return placeholder;
}

// But it runs INSIDE THE HANDLER, which is after the validator chain, and that
// position is load-bearing in a way nobody had tested. An ARRAY survives the
// chain intact and is caught here. An OBJECT does not: express-validator's
// `trim()` stringifies its input, so `{"name": {}}` had already become the
// STRING "[object Object]" by the time this saw it, sailed through as a
// perfectly good string, satisfied isLength, and was stored in users.name —
// the column rendered on every invite, roster, chat row and push in the app,
// written from an UNAUTHENTICATED route. The `$ne`-style object that is the
// reflex probe for this lands in exactly the same place.
//
// So any field whose chain carries a SANITIZER needs the shape settled inside
// the chain, ahead of it — which is what `freeText` on `name` below does (it is
// scalarOnly followed by the sanitizers), and the same on PUT
// /api/users/profile. Fields with no sanitizer (password,
// date_of_birth, the OAuth tokens) reach this function unmodified and are fully
// covered by it. The rule is the one validators/shape.js states: settle the
// shape before anything else looks at the value.
// `{"email": ["a@b.com"], "password": ["Password1"]}` every chain below runs
// PER ELEMENT, every element passes, sanitizers write back element by element
// and never collapse the array — so `req.body.email` is STILL an array when the
// handler reads it. routes/users.js PUT /profile, /forgot-password and
// /reset-password all carry this guard; /signup, /login, /google and /apple did
// not, and they are the routes that hand those values to bcrypt (which throws on
// a non-string) and to pg as parameters for text and DATE columns (which is a
// 500, not a 400, from a body shape the caller picks). Validators check
// CONTENT; this checks TYPE, which is the half they structurally cannot do.
function rejectNonStringFields(req, res, fields, message) {
  for (const field of fields) {
    const value = req.body?.[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      res.status(400).json({ error: message });
      return true;
    }
  }
  return false;
}

// interests is TEXT[] and node-pg serialises whatever it is handed into it, so
// the CONTENTS have to be checked and not merely the fact that an array arrived.
//
// bounds nothing either — it strips markup per element and drops non-scalars,
// which is a content rule, not a size one. So the array length AND each
// element's length were both decided by the JSON parser in server.js, on the
// UNAUTHENTICATED route, for a column routes/admin.js renders into the
// moderation queue as evidence about a profile
// (ARRAY_TO_STRING(u.interests, ', ')).
//
// This is routes/users.js's interestsRule, deliberately spelled the same way
// rather than re-derived: the two routes write the same column and a second set
// of numbers would be a second answer to one question. It cannot be IMPORTED —
// requiring routes/users.js at load time here would tie two large route modules
// together at boot (see banTombstones below for the same reasoning) — so
// __tests__/authFieldBounds.test.js asserts the two rules agree, number for
// number, and fails when either side moves.
const interestsRule = body('interests').optional({ nullable: true }).custom((v) => {
  if (!Array.isArray(v)) throw new Error('Interests must be a list');
  if (v.length > MAX_INTERESTS) throw new Error(`Too many interests (max ${MAX_INTERESTS})`);
  for (const item of v) {
    if (typeof item !== 'string') throw new Error('Each interest must be text');
    if (item.length > MAX_INTEREST_LEN) {
      throw new Error(`Each interest must be under ${MAX_INTEREST_LEN} characters`);
    }
  }
  return true;
});

// Validation rules
const signupValidation = [
  // This rule had no width at all, and "normalizeEmail can only shorten — it
  // lowercases and strips Gmail dots and +subaddresses" is the reasoning that
  // left it that way. That reasoning is wrong, and routes/users.js proved it on
  // its own copy of this field: isEmail allows a UTF-8 local part by default and
  // caps it at 64 BYTES, and lowercasing U+0130 (İ, dotted capital I) yields TWO
  // code points. A local part of 32 İ is legal, 32 code points wide, and 64 code
  // points wide once normalized. Put that in front of a long legal domain and a
  // 254-code-point address that passes every check on this route becomes 286 on
  // its way to users.email VARCHAR(255): Postgres 22001, i.e. a 500 on the
  // INSERT, on an unauthenticated route, from an address anybody can type.
  body('email')
    .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
    .isEmail().withMessage('Valid email required')
    .normalizeEmail()
    .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
    .custom((v) => !isDisposableEmail(v)).withMessage('Temporary email addresses cannot be used. Use an address you keep.'),
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .isLength({ max: MAX_PASSWORD }).withMessage('Password is too long')
    .matches(/[A-Z]/).withMessage('Password must contain at least one uppercase letter')
    .matches(/[0-9]/).withMessage('Password must contain at least one number'),
  // freeText = shape -> trim -> stripHtml -> trim, the whole rule in one link.
  freeText(body('name'), 'name').isLength({ min: 1, max: MAX_NAME }).withMessage('Name is required'),
  // `interests` had NO validator on the one account-creation path
  // that accepts it, while PUT /api/users/profile has carried isArray() all
  // along. sanitizeArray() returns a non-array untouched by design (it is a
  // per-element sanitizer, not a shape check), so `{"interests": "x"}` or
  // `{"interests": {"a": 1}}` went straight to pg as a scalar parameter for the
  // TEXT[] column and came back a 500 — on an UNAUTHENTICATED route, from a
  // body shape the caller picks. `nullable` because `sanitizeArray(null || [])`
  // already reads a null as "none given".
  interestsRule,
  // Phone is deliberately NOT accepted at signup.
  body('date_of_birth')
    .if((value, { req }) => !isIOSAppRequest(req) || !dobAbsent(value))
    .exists().withMessage('Add your date of birth to create an account.')
    .isLength({ max: MAX_DOB_LENGTH }).withMessage('Invalid date of birth')
    .isISO8601().withMessage('Invalid date of birth'),
];

const loginValidation = [
  // Bounded the same way and in the same order as signup, so the two paths
  // cannot disagree about which addresses exist. The message stays the generic
  // one on this route: /login answers every bad input with one sentence.
  body('email')
    .isLength({ max: MAX_EMAIL }).withMessage('Valid email required')
    .isEmail().withMessage('Valid email required')
    .normalizeEmail()
    .isLength({ max: MAX_EMAIL }).withMessage('Valid email required'),
  // The password ceiling is a smaller claim, and worth stating exactly. It is a
  // credential this route only ever COMPARES, and the compare reads at most 72
  // bytes, so refusing at 1024 changes the outcome for nobody except an account
  // that SET a password wider than 1024 — which signup could accept until this
  // round, so such an account is possible in principle. It is the same trade
  // routes/users.js made on `current_password`, at a number chosen to be far past
  // anything a password manager generates, and against ~0 live accounts. What it
  // buys is that an unauthenticated caller cannot hand bcrypt a 64KB string.
  body('password').notEmpty().withMessage('Password is required')
    .isLength({ max: MAX_PASSWORD }).withMessage('Invalid email or password'),
];

// POST /api/auth/signup
router.post('/signup', signupValidation, async (req, res) => {
  try {
    // TYPE before CONTENT — see rejectNonStringFields.
    if (rejectNonStringFields(req, res, ['email', 'password', 'name', 'date_of_birth'],
      'Check the details you entered and try again.')) return;

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { email, password, name, interests, date_of_birth } = req.body;
    const safeInterests = sanitizeArray(interests || []).map((v) => String(v).trim());

    // Display names are UGC shown in invites, messages, and search — the same
    // screen profile edits already run (signup skipped it).
    if (rejectIfProfane(res, name)) return;

    // interests is UGC that somebody other than its author reads.
    // routes/admin.js renders it into the moderation queue's profile evidence
    // (ARRAY_TO_STRING(u.interests, ', ')), which is the surface a moderator
    // decides a ban on, and PUT /api/users/profile has screened it since an earlier change — this route, the one that CREATES the row, did not. sanitizeArray
    // above stripped its markup; nothing screened it.
    //
    // The screen runs on what came OUT of sanitizeArray, not on what went in,
    // and the ordering is load-bearing rather than tidy. A tag WRAPPING a word
    // does not hide it (the wordlist tokenizes on the angle brackets, so
    // "<b>shit</b>" is caught either way) — a tag INSIDE one does: "sh<b>it" is
    // three harmless tokens before stripHtml and one slur after it. Screen first
    // and that value is stored, screened, as the slur it becomes. Same reason
    // freeText applies stripHtml before `name` is screened above.
    for (const interest of safeInterests) {
      // Blank only AFTER stripping, i.e. an interest made entirely of markup.
      if (interest === '') {
        return res.status(400).json({ error: 'An interest cannot be blank' });
      }
      if (rejectIfProfane(res, interest)) return;
    }

    // Server-side age gate (C4): DOB is required, and under-13 is rejected regardless of
    // the client gate.
    const judgedDob = yearEndDob(date_of_birth);
    const age = judgedDob ? ageFromDob(judgedDob) : null;
    // The iPhone app asks for no date (isIOSAppRequest), so a request from it with none
    // has no age to judge: the two checks below are skipped and the row stores no date.
    const appSentNoDate = isIOSAppRequest(req) && dobAbsent(date_of_birth);
    if (age === null && !appSentNoDate) {
      return res.status(400).json({ error: 'Add your date of birth to create an account.', needsDob: true });
    }
    if (age !== null && age < MIN_AGE) {
      recordUnderageAttempt(email, req.ip);
      return res.status(403).json({ error: UNDERAGE_MSG });
    }
    if (underageBlocked(email, req.ip)) {
      return res.status(403).json({ error: UNDERAGE_MSG });
    }

    // Check if email already exists.
    const existing = await findUserByEmail(email);
    if (existing) {
      return res.status(400).json({ error: EMAIL_TAKEN_MSG });
    }

    // Checked before the bcrypt hash so a blocked signup costs nothing, and before the
    // INSERT so no row is created for an identity that is not allowed to have one.
    if (await banTombstones().rejectIfBannedIdentity(res, { email })) return;

    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // The column DEFAULT is already FALSE after migration 011, but an INSERT that says so
    // cannot be silently changed by a future default.
    const result = await pool.query(
      `INSERT INTO users (email, password, name, interests, terms_accepted_at, date_of_birth, email_verified)
       VALUES ($1, $2, $3, $4, NOW(), $5, FALSE)
       RETURNING id, email, name, phone, interests, role, profile_image_url, email_verified, created_at`,
      [email, hashedPassword, name, safeInterests, judgedDob]
    );

    const user = result.rows[0];
    linkWaitlistConversion(user.email, user.id);
    // The unmetered first week is once per identity (migration 076): an
    // address that already had an account does not get it again.
    await banTombstones().forfeitGraceIfReturning(user.id, { email });

    // The account exists and can sign in; it just cannot accumulate anything until the
    // link is clicked (see UNVERIFIED_DENY in middleware/auth.js).
    let verificationSent = false;
    let mailRefused = false;
    try {
      const budget = await verificationSendBudget(user.id, req.ip);
      if (budget.ipHour >= RESEND_MAX_PER_HOUR_IP) {
        console.warn(`[auth] verification mail budget exhausted for ip ${req.ip} — skipping send for user ${user.id}`);
      } else {
        const sendResult = await sendVerification(user, req.ip);
        verificationSent = sendResult.sent === true;
        mailRefused = sendResult.suppressed === true;
      }
    } catch (mailErr) {
      console.error('[auth] verification send failed at signup:', mailErr.message);
    }

    // The access token and the refresh credential that renews it (see
    // services/refreshTokens.js).
    const session = await issueSession(user);

    // mailRefused: the address is on the do-not-mail list (a bounce or a spam report on
    // an earlier account).
    res.status(201).json({ ...session, user, emailVerificationRequired: true, verificationSent, mailRefused });
  } catch (err) {
    // Two signups for one address in the same moment: both pass the existence check
    // above, one INSERT wins, and users.email is UNIQUE, so the other lands here with
    // 23505.
    if (err.code === '23505') {
      return res.status(400).json({ error: EMAIL_TAKEN_MSG });
    }
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

// POST /api/auth/verify-email  — { token }, the only thing that spends one
// GET  /api/auth/verify-email?token=...  — links mailed before the link moved
router.post('/verify-email', [
  body('token').isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'This link is not valid. Ask for a new one.' });
    }
    const result = await consumeVerification(req.body.token);
    if (!result.ok) {
      const expired = result.reason === 'expired';
      return res.status(400).json({
        error: expired
          ? 'That link has expired. Ask for a new one.'
          : 'This link is not valid. Ask for a new one.',
        reason: result.reason,
      });
    }
    res.json({ message: 'Email confirmed.', email_verified: true });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({ error: 'Could not confirm your email' });
  }
});

router.get('/verify-email', (req, res) => {
  // A token that is not even the right shape goes straight to the outcome the
  // page would have reached, rather than carrying junk into a fragment.
  res.set('Cache-Control', 'no-store');
  const raw = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!parseVerificationToken(raw)) {
    return res.redirect(302, `${baseWebUrl()}/?email_verified=invalid`);
  }
  return res.redirect(302, verificationLink(raw));
});

// POST /api/auth/resend-verification — authenticated, because the account that
// wants a new link is the one holding the token signup handed it. Rate limited
// per account (a minimum gap, plus hourly and daily caps) and per IP, both
// counted in the database so a redeploy does not reset them.
router.post('/resend-verification', authenticate, async (req, res) => {
  try {
    const userResult = await pool.query(
      'SELECT id, email, name, email_verified FROM users WHERE id = $1',
      [req.user.id]
    );
    const user = userResult.rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (user.email_verified !== false) {
      return res.json({ message: 'Your email is already confirmed.', email_verified: true });
    }
    if (!isMailableAddress(user.email)) {
      return res.status(400).json({ error: 'This account has no email address we can send to.' });
    }

    // Claimed, not read and then written: see claimVerificationSend.
    const claim = await claimVerificationSend(user, req.ip);
    if (!claim.claimed) {
      const { budget } = claim;
      const { tooSoon, legs, capped } = verificationBudgetLegs(budget);
      console.warn(`[auth] verification resend throttled for user ${user.id} from ${req.ip}`);
      // "We just sent one" is only true of the sixty-second gap.
      const gapMs = tooSoon ? Math.max(1, budget.accountLast + RESEND_MIN_GAP_MS - Date.now()) : 0;
      const cappedMs = capped
        ? await mailBudgetRetryMs('email_verifications', 'user_id', user.id, req.ip, legs)
        : 0;
      const ms = Math.max(gapMs, cappedMs);
      const stillWorks = budget.accountLive ? ' The last link we sent still works.' : '';
      return res.status(429).json(refusalBody(res, ms, capped
        ? `That is several confirmation links already. You can ask for another ${waitPhrase(ms)}.${stillWorks}`
        : `We just sent one. Check your inbox, then try again ${waitPhrase(ms)}.`));
    }

    const sendResult = await mailVerificationLink(user, claim.token);
    const sent = sendResult.sent === true;
    // mailRefused is the do-not-mail list only, for the reason given at signup.
    const mailRefused = sendResult.suppressed === true;
    res.json({
      // The clients read the two flags and write their own sentence.
      message: sent ? 'Sent. Check your inbox.'
        : mailRefused ? 'We cannot send mail to this address.'
          : 'That one did not go out. You can ask again.',
      verificationSent: sent,
      mailRefused,
    });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({ error: 'Could not send a new link' });
  }
});

// POST /api/auth/forgot-password — { email }
router.post('/forgot-password', [
  // The message never varies on this route.
  body('email')
    .isLength({ max: MAX_EMAIL }).withMessage('Enter the email you sign in with')
    .isEmail().withMessage('Enter the email you sign in with')
    .normalizeEmail()
    .isLength({ max: MAX_EMAIL }).withMessage('Enter the email you sign in with'),
], async (req, res) => {
  try {
    // TYPE check before the validators' CONTENT check. Given
    // `{"email": ["a@b.com"]}` express-validator runs per element, every
    // element passes isEmail, and req.body.email is STILL an array afterwards
    // (see the same trap in routes/users.js PUT /profile). An array reaching
    // canonicalEmail would silently bucket every such request together, and
    // reaching pg as a parameter for a text column is a 500.
    if (typeof req.body.email !== 'string') {
      return res.status(400).json({ error: 'Enter the email you sign in with' });
    }
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { email } = req.body;
    const emailKey = resetBucketKey(email);

    // Budget first, and it is keyed on the ADDRESS, so it counts identically for
    // addresses that have no account.
    const claim = await claimResetRequest(emailKey, req.ip);
    if (!claim.claimed) {
      const { budget } = claim;
      console.warn(`[auth] password reset throttled from ${req.ip}`);
      // Three per hour, six per DAY, twenty per hour per address.
      const legs = [
        { scope: 'email', interval: '1 hour', count: budget.emailHour, limit: RESET_MAX_PER_HOUR_EMAIL,
          exhausted: budget.emailHour >= RESET_MAX_PER_HOUR_EMAIL },
        { scope: 'email', interval: '1 day', count: budget.emailDay, limit: RESET_MAX_PER_DAY_EMAIL,
          exhausted: budget.emailDay >= RESET_MAX_PER_DAY_EMAIL },
        { scope: 'ip', interval: '1 hour', count: budget.ipHour, limit: RESET_MAX_PER_HOUR_IP,
          exhausted: budget.ipHour >= RESET_MAX_PER_HOUR_IP },
      ];
      const capped = legs.some((l) => l.exhausted);
      const gapMs = budget.emailLast && Date.now() - budget.emailLast < RESET_MIN_GAP_MS
        ? Math.max(1, budget.emailLast + RESET_MIN_GAP_MS - Date.now())
        : 0;
      const cappedMs = capped
        ? await mailBudgetRetryMs('password_reset_requests', 'email_key', emailKey, req.ip, legs)
        : 0;
      const ms = Math.max(gapMs, cappedMs);
      return res.status(429).json(refusalBody(res, ms, capped
        ? `That is several reset requests for this address already. You can ask for another ${waitPhrase(ms)}. Any link already sent still works.`
        : `A reset link was requested for this address a moment ago. Check your inbox and your spam folder, then try again ${waitPhrase(ms)}.`));
    }
    maybePurgeResetRequests();

    const user = await findUserByEmail(email);
    if (user) {
      dispatchResetMail(user, req.ip);
    } else {
      console.warn(`[auth] password reset requested for an address with no account from ${req.ip}`);
    }

    res.json({ message: RESET_NEUTRAL_MESSAGE });
  } catch (err) {
    console.error('Forgot password error:', err);
    // Even the failure is shaped the same way. A 500 on one branch and a 200 on
    // the other would be the oracle this endpoint exists to close.
    res.status(500).json({ error: 'Could not start a password reset. Try again in a moment.' });
  }
});

// POST /api/auth/reset-password/check — { token }
router.post('/reset-password/check', [
  body('token').isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty() || typeof req.body.token !== 'string') {
      return res.json({ valid: false, reason: 'invalid' });
    }
    const result = await inspectReset(req.body.token);
    // An invalid, used or expired token still answers with the reason and nothing else.
    res.json({
      valid: result.ok === true,
      reason: result.ok ? null : result.reason,
      ...(result.ok ? { email: result.row.current_email } : {}),
    });
  } catch (err) {
    console.error('Reset password check error:', err);
    res.status(500).json({ error: 'Could not check that link' });
  }
});

// POST /api/auth/reset-password — { token, password }
//
// The password policy is the one signup enforces, character for character. A
// recovery flow that accepts a weaker password than signup does is just signup
// with the rules switched off.
router.post('/reset-password', [
  body('token').isString().withMessage('This link is not valid. Ask for a new one.')
    .isLength({ max: MAX_LINK_TOKEN }).withMessage('This link is not valid. Ask for a new one.'),
  // The same ceiling signup carries, for the same reason it carries a floor: a
  // recovery flow that accepts a password signup would refuse is signup with the
  // rules switched off, in either direction. See the bcrypt note on
  // signupValidation — the bound is about who decides the width, not about the
  // 72 bytes bcrypt reads.
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .isLength({ max: MAX_PASSWORD }).withMessage('Password is too long')
    .matches(/[A-Z]/).withMessage('Password must contain at least one uppercase letter')
    .matches(/[0-9]/).withMessage('Password must contain at least one number'),
], async (req, res) => {
  try {
    // Same array-shaped-body trap as above; bcrypt.hash on a non-string is a
    // 500 rather than a 400.
    for (const field of ['token', 'password']) {
      if (typeof req.body[field] !== 'string') {
        return res.status(400).json({ error: 'This link is not valid. Ask for a new one.' });
      }
    }
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const result = await consumeReset(req.body.token, req.body.password);
    if (!result.ok) {
      const copy = {
        expired: 'That link has expired. Ask for a new one.',
        used: 'That link has already been used. Ask for a new one.',
      };
      return res.status(400).json({
        error: copy[result.reason] || 'This link is not valid. Ask for a new one.',
        reason: result.reason,
      });
    }

    // The token_version bump already killed every REST session; this drops the
    // live Socket.io connections those tokens are holding, which authenticate
    // once at the handshake and would otherwise keep receiving the account's
    // DMs, flock messages and location until the recheck timer noticed.
    revokeUserSessions(req.app.get('io'), result.userId);

    // And lift the sign-in lockout on this address.
    clearLoginFailures(canonicalEmail(result.email));

    // paymentHandlesCleared: consumeReset removed the Venmo, Cash App and
    // Zelle details the row held (see the UPDATE there for why). Sent only
    // when there were some, so the done screen can say to add them again
    // rather than leave the first bill split to discover it.
    res.json({
      message: 'Password updated. Sign in with your new password.',
      ...(result.paymentHandlesCleared ? { paymentHandlesCleared: true } : {}),
    });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Could not set a new password. Try again in a moment.' });
  }
});

// POST /api/auth/login
router.post('/login', loginValidation, async (req, res) => {
  // Outside the try so the catch can hand a reserved attempt back.
  let throttleKey = null;
  let loginSlot = null;
  try {
    // TYPE before CONTENT — see rejectNonStringFields.
    if (rejectNonStringFields(req, res, ['email', 'password'], 'Invalid email or password')) return;

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { email, password } = req.body;

    throttleKey = canonicalEmail(email);
    const reservation = reserveLoginAttempt(throttleKey);
    const lockedMs = reservation.lockedMs;
    loginSlot = reservation.slot;
    if (lockedMs > 0) {
      console.warn(`Login throttled for ${throttleKey} from ${req.ip} at ${new Date().toISOString()}`);
      return res.status(429).json(refusalBody(res, lockedMs,
        `Too many failed sign-in attempts. You can try again ${waitPhrase(lockedMs)}.`));
    }

    const result = await pool.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    const user = result.rows[0] || null;

    // ROUND 24 (R4-A2) left this line character-for-character alone and changed
    // only which library `bcrypt` names — see the require at the top. The
    // constant cost is the enumeration defence and had to survive; what changed
    // is that the cost is now paid on a threadpool thread instead of on the one
    // thread every other request needs. The equal-work property is pinned by
    // __tests__/loginThreadAndHashParity.test.js, which counts the compares an
    // unknown address and a wrong password each provoke and asserts both spend
    // one against a real hash of the same cost factor.
    const validPassword = await bcrypt.compare(password, user?.password || DUMMY_PASSWORD_HASH);
    if (!user || !user.password || !validPassword) {
      // Already counted by the reservation above; counted again only if a
      // concurrent success cleared that slot.
      settleLoginFailure(throttleKey, loginSlot);
      loginSlot = null;
      const why = !user ? 'unknown email' : !user.password ? 'oauth account' : 'bad password';
      console.warn(`Failed login attempt (${why}) for ${maskAddress(email)} from ${req.ip} at ${new Date().toISOString()}`);
      return res.status(401).json({ error: LOGIN_MISMATCH_MSG });
    }

    clearLoginFailures(throttleKey);
    loginSlot = null;

    if (!(await enforceDobOnLogin(user, req, res))) return;

    // Access token plus refresh credential; see the signup response.
    const session = await issueSession(user);

    // Strip password from response
    const { password: _, apple_refresh_token: _art, token_version: _tv, ...safeUser } = user;
    // How this account signs in, derived the way GET /me derives it.
    safeUser.sign_in_method = user.oauth_provider || 'password';
    res.json({ ...session, user: safeUser });
  } catch (err) {
    // Our failure, not a wrong password: the reserved attempt is handed back.
    if (throttleKey !== null && loginSlot) releaseLoginAttempt(throttleKey, loginSlot);
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// server.js mounts authLimiter, 10 requests a minute per ADDRESS, in front of
// this whole router. That is the right meter for the doors that take a
// credential (login, signup, the Google and Apple sign-ins, the password
// reset, the verification link): nobody is identified yet, so an address is
// the only key there is, and it is the only bound on the bcrypt compare.
const SIGNED_IN_ROUTES = new Set([
  'GET /me',
  'POST /logout',
  'POST /logout-all',
  'POST /resend-verification',
]);

// The renewal (POST /refresh below) is the one exempt route that does not run behind
// `authenticate`, because it exists for the moment the access token has run out.
const SESSION_RENEWAL_ROUTES = new Set([
  'POST /refresh',
]);

// Matched the way Express routes: case insensitive, a trailing slash optional,
// and HEAD answered by the GET handler. A spelling this misses is charged to
// authLimiter, which is the safe direction to be wrong in.
function isSignedInRoute(req) {
  const method = req.method === 'HEAD' ? 'GET' : String(req.method || '').toUpperCase();
  let p = String(req.path || '').toLowerCase();
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  const key = `${method} ${p}`;
  return SIGNED_IN_ROUTES.has(key) || SESSION_RENEWAL_ROUTES.has(key);
}

// POST /api/auth/refresh — { refreshToken } -> { token, refreshToken }
//
// One refusal for every dead credential, whatever the reason, so the answer
// says nothing about which credentials exist. The 403 is the ban, worded as
// middleware/auth.js words it, so the app says the same thing either way.
router.post('/refresh', [
  body('refreshToken').isString().isLength({ max: MAX_REFRESH_TOKEN }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      // Not something this app ever sends, so it is refused before any query, as a 400
      // like every malformed body on this router.
      return res.status(400).json({ error: 'Session expired, please sign in again' });
    }
    const result = await exchangeRefreshToken(req.body.refreshToken);
    if (!result.ok) {
      // The reason goes to the log and never into the answer (one refusal for
      // every dead credential, above). Only a replay or a fork logged anything
      // before (services/refreshTokens.js); a revoked family, an expired or
      // unknown credential and one from before a token_version bump were
      // refused in silence. On 21 November four of five renewals sent at once
      // from one address were answered 401 with no line at all, and the next
      // day that browser was signed out, with no way to tell which (22
      // November 2026).
      console.warn(`[auth] refresh refused: ${result.reason}${result.userId ? ` (user ${result.userId})` : ''}`);
      if (result.status === 403) {
        return res.status(403).json({ error: 'This account has been suspended for violating our community guidelines.' });
      }
      return res.status(401).json({ error: 'Session expired, please sign in again' });
    }
    // Never cached anywhere between here and the device: both halves are live
    // credentials.
    res.set('Cache-Control', 'no-store');
    res.json({ token: result.token, refreshToken: result.refreshToken });
  } catch (err) {
    console.error('Refresh session error:', err);
    // A 500, never a 401: the credential may be perfectly good, and a 401 here
    // would end a session over a database blip.
    res.status(500).json({ error: 'Could not renew your session. Try again in a moment.' });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      // bio is selected here because the app boots authUser from this route, and
      // profileBio seeds from authUser.bio.
      `SELECT id, email, name, phone, interests, role, profile_image_url, bio, venmo_username, cashapp_cashtag, zelle_identifier, email_verified, created_at, updated_at, oauth_provider, birdie_ai_consent_at
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // The provider name is not itself sent; only the method.
    const { oauth_provider: provider, ...user } = result.rows[0];
    user.sign_in_method = provider || 'password';
    user.demo_account = demoUserIds().includes(Number(user.id));
    res.json({ user });
  } catch (err) {
    console.error('Get current user error:', err);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// POST /api/auth/logout
// Single-device sign-out. Access tokens carry no per-session id, so the only
// thing that can revoke one is revoking EVERY session at once (token_version),
// and doing that here would sign a user out of their laptop every time they
// signed out of their phone. So the access token stays advisory: the client
// discards it and it runs out within the day. POST /api/auth/logout-all below
// is the one that revokes everything.
const LOGOUT_DEVICE_DELETE_ATTEMPTS = 3;
router.post('/logout', authenticateAllowExpired, [
  body('pushToken').optional({ values: 'null' }).isString().trim()
    .isLength({ min: 8, max: MAX_PUSH_TOKEN }).withMessage('Invalid push token'),
  body('refreshToken').optional({ values: 'null' }).isString()
    .isLength({ max: MAX_REFRESH_TOKEN }).withMessage('Invalid refresh token'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
    if (refreshToken) {
      try {
        await revokeRefreshFamily(refreshToken, req.user.id);
      } catch (err) {
        console.error(`[auth] refresh credential revocation failed at sign-out for user ${req.user.id}:`, err.message);
      }
    }
    const pushToken = typeof req.body?.pushToken === 'string' ? req.body.pushToken.trim() : '';
    if (pushToken) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          await pool.query(
            'DELETE FROM device_tokens WHERE user_id = $1 AND token = $2',
            [req.user.id, pushToken]
          );
          break;
        } catch (err) {
          if (attempt >= LOGOUT_DEVICE_DELETE_ATTEMPTS) throw err;
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
      }
    }
    res.json({ message: 'Signed out' });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ error: 'Failed to sign out this device' });
  }
});

// POST /api/auth/logout-all — sign out on every device, for real.
router.post('/logout-all', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      'UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1 RETURNING id',
      [req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    revokeUserSessions(req.app.get('io'), req.user.id);
    // An outstanding reset link survives this, and a reset link overwrites the password
    // and re-revokes every session.
    pool.query('DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL', [req.user.id])
      .catch((e) => console.error(`[auth] reset link retirement failed for user ${req.user.id}:`, e.message));
    console.warn(`[auth] all sessions revoked for user ${req.user.id} at ${new Date().toISOString()}`);
    res.json({ message: 'Signed out on all devices' });
  } catch (err) {
    console.error('Logout-all error:', err);
    res.status(500).json({ error: 'Failed to sign out other devices' });
  }
});

// POST /api/auth/google — Google OAuth sign-in.

// google-auth-library 10.x refuses an ID token in verifySignedJwtWithCertsAsync
// with an Error whose message starts with what was wrong and then quotes the
// token, its header or its whole payload, the address and the Google subject
// included. Two of those messages ("Token used too late", "Invalid token
// signature") reached the 401 at the bottom of the /google handler. The rest
// (a key id Google does not publish, another app's audience, another issuer, a
// token issued in the future, a missing iat) were answered 500 "Google sign-in
// failed" and printed in full by its console.error: an unauthenticated 500
// anyone could produce with a JWT of their own, which is the round-20 shape
// guard's complaint again, with the payload in the log on top.
const GOOGLE_CERT_FETCH_FAILURE = 'Failed to retrieve verification certificates';
const GOOGLE_TOKEN_REFUSALS = Object.freeze([
  'Wrong number of segments in token',
  "Can't parse token envelope",
  "Can't parse token payload",
  'No pem found for envelope',
  // "Invalid token signature" in 10.x; the shorter prefix is the one the
  // handler's catch has always read as an expired sign-in.
  'Invalid token',
  'No issue time in token',
  'No expiration time in token',
  'iat field using invalid format',
  'exp field using invalid format',
  'Expiration time too far in future',
  'Token used too early',
  'Token used too late',
  'Invalid issuer',
  'Wrong recipient',
  '"ES256" signatures must be',
  'Cannot convert object to primitive value',
]);

const errorMessageOf = (err) => (err && typeof err.message === 'string' ? err.message : '');

function googleCertificateFetchFailed(err) {
  return errorMessageOf(err).startsWith(GOOGLE_CERT_FETCH_FAILURE);
}

// The listed prefix a refusal starts with, or null when it is not one.
function googleTokenRefusal(err) {
  const message = errorMessageOf(err);
  return GOOGLE_TOKEN_REFUSALS.find((prefix) => message.startsWith(prefix)) || null;
}

// An unlisted failure, renamed so the 500's log line carries its class and
// nothing it said.
function googleVerifyFault(err) {
  const name = err && typeof err.name === 'string' && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  return new Error(`Google ID token check failed with an unlisted ${name}`);
}

// POST /api/auth/google/nonce — hand out a single-use nonce for the next Google
// sign-in. The Apple twin below is the same endpoint over the same store; see
// the oauthNonces block above for why this exists and why sending one is not
// mandatory yet.
router.post('/google/nonce', (req, res) => {
  res.json({ nonce: issueOauthNonce(), expiresInSeconds: OAUTH_NONCE_TTL_MS / 1000 });
});

router.post('/google', [
  // `optional({ nullable: true })`: `optional()` skips only
  // `undefined`, and the handler below already reads a missing credential as
  // absent — `if (!req.body.credential && !req.body.access_token)` is what
  // decides. A client that spells the unused half of this pair as an explicit
  // null was answered "Invalid value" by the chain instead.
  body('credential').optional({ nullable: true }).isString()
    .isLength({ max: MAX_OAUTH_TOKEN }).withMessage('Google sign-in failed'),
  body('access_token').optional({ nullable: true }).isString()
    .isLength({ max: MAX_OAUTH_ACCESS_TOKEN }).withMessage('Google sign-in failed'),
  // the nonce the client asked us for at POST
  // /api/auth/google/nonce and then handed to Google. Same bound as the Apple
  // twin, and optional for the same reason — no shipped client sends one yet.
  body('nonce').optional({ nullable: true }).isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  let claimedIdentity = null;
  let identityClaimCommitted = false;
  try {
    // TYPE before CONTENT — see rejectNonStringFields.
    if (rejectNonStringFields(req, res, ['credential', 'access_token', 'nonce', 'date_of_birth'],
      'Google sign-in failed')) return;

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (!req.body.credential && !req.body.access_token) {
      return res.status(400).json({ error: 'Google credential is required' });
    }

    const suppliedNonce = typeof req.body.nonce === 'string' ? req.body.nonce.trim() : '';
    let credentialExp = null;
    let credentialIdentity = null;

    // NOT THE PICTURE (2026-10-06). Both branches below used to read Google's
    // `picture` claim and store it as the avatar: a link to Google's image host
    // for a new account, and the same link COALESCEd onto a claimed one. That
    // was the only avatar in the app that skipped the upload route
    // (routes/users.js): no moderateImage screen, no metadata strip, and not a
    // data URL, so what it showed was whatever Google served at that moment,
    // after any check. A picture the upload screen refuses could be set as the
    // Google photo and carried onto every roster, chat row and friends list by
    // signing in. The claim is no longer read. A Google account starts with the
    // initial, as an email signup does, and a photo goes through the upload
    // like any other. Migration 120 cleared the links already stored.
    let googleId, email, name, emailVerified;
    if (req.body.credential) {
      // The access_token branch below already fails closed via its aud comparison.
      if (!process.env.GOOGLE_CLIENT_ID) {
        console.error('GOOGLE_CLIENT_ID not set — refusing Google sign-in');
        return res.status(500).json({ error: 'Google sign-in is not configured' });
      }
      // A Google ID token is a JWT: three base64url segments.
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(req.body.credential)) {
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      // Verify the Google ID token.
      let ticket;
      try {
        ticket = await googleClient.verifyIdToken({
          idToken: req.body.credential,
          audience: process.env.GOOGLE_CLIENT_ID,
        });
      } catch (err) {
        const refusal = googleTokenRefusal(err);
        if (refusal) {
          console.warn(`[auth] refused Google ID token: ${refusal} (${req.ip})`);
          return res.status(401).json({ error: 'Google sign-in expired, please try again' });
        }
        throw googleCertificateFetchFailed(err) ? err : googleVerifyFault(err);
      }
      const gp = ticket.getPayload();
      ({ sub: googleId, email, name } = gp);
      emailVerified = gp.email_verified === true || gp.email_verified === 'true';
      credentialExp = gp.exp;

      // The shape regex above is the pre-verify guard that still keeps malformed input
      // away from the library.
      credentialIdentity = oauthIdentityKey('google', gp, req.body.credential);
      if (!credentialIdentity) {
        console.warn(`[auth] refused Google sign-in: credential cannot be made single-use (${req.ip})`);
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      if (!claimOauthIdentity(credentialIdentity, credentialExp)) {
        // Build 53's Confirm-it's-you hands back the token its sign-in spent;
        // reconfirmReplayOwner above says when that is accepted and why it is no weaker.
        const replayOwner = await reconfirmReplayOwner(req, gp);
        if (replayOwner === null) {
          console.warn(`[auth] rejected replayed Google credential from ${req.ip}`);
          return res.status(401).json({ error: 'Google sign-in expired, please try again' });
        }
        console.warn(`[auth] accepted a re-sent Google credential to confirm signed-in account ${replayOwner} (${req.ip})`);
      } else {
        claimedIdentity = credentialIdentity;
      }

      // THE iOS SDK'S OWN NONCE (22 November 2026).
      {
        const tokenNonce = typeof gp.nonce === 'string' ? gp.nonce : '';
        if (suppliedNonce) {
          if (!oauthNonceValid(suppliedNonce)) {
            console.warn(`[auth] Google sign-in with unknown or spent nonce from ${req.ip}`);
            return res.status(401).json({ error: 'Google sign-in expired, please try again' });
          }
          if (!oauthNonceClaimMatches(tokenNonce, suppliedNonce)) {
            console.warn(`[auth] Google ID token nonce did not match the issued nonce (${req.ip})`);
            return res.status(401).json({ error: 'Google sign-in expired, please try again' });
          }
        } else if (tokenNonce && oauthNonceValid(tokenNonce)) {
          console.warn(`[auth] Google ID token is bound to a nonce we issued, sent without it (${req.ip})`);
          return res.status(401).json({ error: 'Google sign-in expired, please try again' });
        } else if (process.env.GOOGLE_REQUIRE_NONCE === 'true') {
          return res.status(400).json({ error: 'Google sign-in failed' });
        }
      }
    } else {
      const at = req.body.access_token;
      // The flag makes nonce binding mandatory. It used to be read in the
      // `credential` branch only, so turning it on refused half of POST
      // /api/auth/google and left the other half signing people in with no
      // nonce at all — an operator who set it believed the endpoint was bound
      // and it was not, which is worse than not having the flag.
      //
      // An access token cannot satisfy the requirement. There is no nonce claim
      // anywhere in the flow: tokeninfo does not return one, the token is not a
      // JWT, and nothing about it is bound to a value this server issued. So the
      // only honest reading of "nonce required" here is that this branch is
      // closed while the flag is on. Refused BEFORE the outbound fetch, so a
      // request that cannot succeed does not cost a call to Google.
      if (process.env.GOOGLE_REQUIRE_NONCE === 'true') {
        console.warn(`[auth] refused Google access-token sign-in: GOOGLE_REQUIRE_NONCE is on and an access token carries no nonce (${req.ip})`);
        return res.status(400).json({ error: 'Google sign-in failed' });
      }
      // sign-in blocked on Google with no deadline — a Google
      // brownout parked login requests (and pg pool slots) for ~5 minutes.
      const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(at)}`, { signal: upstreamSignal('oauth') });
      if (!infoRes.ok) {
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      const info = await infoRes.json();
      if (info.aud !== process.env.GOOGLE_CLIENT_ID) {
        return res.status(401).json({ error: 'Google sign-in failed' });
      }
      // The old comment at the success line below argued that an access token is
      // "legitimately re-presentable" and that Google re-validates it live at
      // tokeninfo, so replay protection was unnecessary here. Both halves of
      // that are true and neither one addresses the consequence: every
      // presentation reaches signUserToken, and every token signUserToken mints
      // carries a FRESH `iat`. A fresh `iat` is the entire sudo-mode proof for
      // an OAuth account (hasFreshSession in routes/users.js), and it gates
      // DELETE /api/users/me, the phone-number change and the full data export.
      const accessKey = googleAccessTokenKey(at);
      if (!accessKey) {
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      const expiresIn = Number(info.expires_in);
      const accessAcceptedUntil = Number.isFinite(expiresIn)
        ? Math.floor(Date.now() / 1000) + expiresIn
        : undefined;
      if (!claimOauthIdentity(accessKey, accessAcceptedUntil)) {
        console.warn(`[auth] rejected replayed Google access token from ${req.ip}`);
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      claimedIdentity = accessKey;
      const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${at}` },
        signal: upstreamSignal('oauth'), // an earlier change
      });
      if (!profileRes.ok) {
        return res.status(401).json({ error: 'Google sign-in failed' });
      }
      const profile = await profileRes.json();
      if (profile.email_verified === false) {
        return res.status(401).json({ error: 'Google account email is not verified' });
      }
      ({ sub: googleId, email, name } = profile);
      // FAIL CLOSED: `!== false` treated an absent field as verified.
      emailVerified = profile.email_verified === true || profile.email_verified === 'true';
    }

    if (!email) {
      return res.status(400).json({ error: 'Google account has no email' });
    }
    // An address wider than the column is a Postgres 22001, i.e. a 500 on a sign-in,
    // rather than a refusal this route chose to make.
    if (email.length > MAX_EMAIL || String(googleId).length > MAX_OAUTH_ID) {
      console.warn(`[auth] refused Google sign-in: provider identity is wider than the column that holds it`);
      return res.status(400).json({ error: 'Google account email is not usable' });
    }

    // Check if user exists by oauth_id or email
    let result = await pool.query(
      `SELECT * FROM users WHERE oauth_provider = 'google' AND oauth_id = $1`,
      [googleId]
    );

    let user;
    let createdAccount = false;
    if (result.rows.length > 0) {
      // Existing Google user — log in
      user = result.rows[0];
    } else {
      // Whatever the address holds, the Google account picked is not the one this Flock
      // account signs in with, and noAccount is the answer the dialog words as exactly
      // that.
      if (req.body && req.body.reconfirm === true) {
        return res.status(403).json({ error: 'No Flock account uses this Google account.', noAccount: true });
      }
      // Rows already linked to another provider stay untouchable (no cross-provider
      // takeover).
      const existing = await findUserByEmail(email);

      // an existing row only gets HANDED OVER if it proved it owns
      // this mailbox. See claimDecision above for the three outcomes.
      let claimTarget = null;
      if (existing) {
        // An Apple account on an address Google vouches the caller reads:
        // say which button opens it (SIGNS_IN_WITH above).
        if (existing.oauth_provider === 'apple' && emailVerified) {
          return res.status(409).json({ error: SIGNS_IN_WITH.apple, signInWith: 'apple' });
        }
        if (existing.oauth_provider || !emailVerified) {
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        // a claim of a BANNED row silently handed the ban to the
        // address's real owner. Squat `victim@gmail.com`, earn a ban on it,
        // and the victim's first Google sign-in welded their Google identity
        // onto a suspended account: every request 403s, with no explanation
        // and nothing they can do. Refuse the claim instead — and never lift
        // the ban here, because "sign in with Google on the same address"
        // would then be a one-click ban evasion for any password account.
        if (existing.is_banned) {
          console.warn(`[auth] refused Google claim of BANNED account ${existing.id} (${maskAddress(email)})`);
          return res.status(403).json({
            error: 'An account with this email has been suspended. Contact support if you think that is a mistake.',
          });
        }
        const decision = claimDecision(existing, email);
        if (decision === 'refuse') {
          console.warn(`[auth] refused Google claim of account ${existing.id}: verified address does not match ${maskAddress(email)}`);
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        if (decision === 'claim') claimTarget = existing;
      }

      if (claimTarget) {
        // THE AGE GATE RUNS BEFORE THE HANDOVER (2026-11-19). The claim below
        // clears the password, the payment handles and every session, and it
        // used to be written before enforceDobOnLogin further down could still
        // refuse the sign-in. An account made in the iPhone app has no date of
        // birth on file, so its owner's first Google sign-in on the website
        // converted it and was then asked for a date: whoever stopped there was
        // left signed out of an account whose password no longer worked, which
        // happened in production. Asked first, a refusal changes nothing. A
        // passing date it accepts is written by the check below, on the claimed
        // row, not on this one (see `persist` on enforceDobOnLogin).
        if (!(await enforceDobOnLogin(claimTarget, req, res, { persist: false }))) return;
        // The round-16 squat is closed against an attacker who cannot read the
        // victim's mail. It is NOT closed against one who gets the victim to
        // read it for them, which costs nothing: the squatter registers the
        // victim's address, and the verification mail the signup sends lands in
        // the VICTIM's inbox. One click from a person who assumes a stray
        // confirmation email is theirs and the row is "proved", the
        // UNVERIFIED_DENY gate opens, and the squatter writes venmo_username,
        // cashapp_cashtag and zelle_identifier onto it. When the real owner
        // later signs in with Google, claimDecision says 'claim' — correctly,
        // the address IS theirs — and this statement handed them the row with
        // the attacker's payout handles still on it. Every bill split the victim
        // runs from then on pays the attacker, under the victim's own name.
        //
        // ACCEPTED COST: a genuine password-to-Google upgrader re-enters their
        // payment handles once. That is a settings screen; the alternative is a
        // silent payment redirect that neither party can see.
        const claimed = await pool.query(
          `UPDATE users SET oauth_provider = 'google', oauth_id = $1, password = NULL,
             email_verified = TRUE, verified_email = email,
             venmo_username = NULL, cashapp_cashtag = NULL, zelle_identifier = NULL,
             token_version = token_version + 1, updated_at = NOW()
           WHERE id = $2 AND email = $3 AND email_verified = TRUE RETURNING *`,
          [googleId, claimTarget.id, claimTarget.email]
        );
        if (claimed.rows.length === 0) {
          console.warn(`[auth] Google claim of account ${claimTarget.id} not written: the account changed while the sign-in was in flight`);
          return res.status(503).json({ error: "Google sign-in didn't complete. Try again in a moment." });
        }
        user = claimed.rows[0];
        // the bump kills REST sessions on the next request, but a
        // Socket.io connection authenticates ONCE at the handshake. Without
        // this the squatter's live socket stays in `user:{id}` and keeps
        // receiving the real owner's DMs, flock messages and location the
        // whole time. See revokeUserSessions in middleware/auth.js.
        revokeUserSessions(req.app.get('io'), claimTarget.id);
        console.warn(`[auth] Google verified-email claim of password account ${claimTarget.id} (${maskAddress(email)})`);
      } else {
        // Reached either because nothing held this address, or because an unverified
        // squat held it and is about to lose it.
        if (oauthIntent(req.body) === 'signin') {
          return res.status(409).json({ error: NO_ACCOUNT_YET.google, noAccount: true, canCreate: true });
        }
        // The iPhone app asks for none, see appSentNoDate below.
        const googleDob = yearEndDob(suppliedDob(req.body.date_of_birth));
        const dobAge = googleDob ? ageFromDob(googleDob) : null;
        // A date it does send is judged below like the website's.
        const appSentNoDate = googleDob === null && isIOSAppRequest(req);
        if (dobAge === null && !appSentNoDate) {
          // CREATION, not backfill, and the client has to be able to tell.
          return res.status(403).json({
            error: 'No Flock account yet. Add the year you were born, then tap Continue with Google again.',
            needsDob: true,
            dobGranularity: 'year',
          });
        }
        // (`dobAge !== null` because `null < 13` is true in JavaScript.)
        if (dobAge !== null && dobAge < MIN_AGE) {
          // PROVED when Google vouched for the address (R5-H1).
          recordUnderageAttempt(email, req.ip, Date.now(), { addressProved: emailVerified === true });
          return res.status(403).json({ error: UNDERAGE_MSG });
        }
        if (underageBlocked(email, req.ip)) {
          return res.status(403).json({ error: UNDERAGE_MSG });
        }
        if (isDisposableEmail(email)) {
          return res.status(400).json({ error: 'Temporary email addresses cannot be used. Use an address you keep.' });
        }
        if (!emailVerified) {
          console.warn(`[auth] refused Google account creation for an address Google did not vouch for (${req.ip})`);
          return res.status(401).json({ error: 'Google account email is not verified' });
        }
        if (await banTombstones().rejectIfBannedIdentity(res, {
          email, oauthProvider: 'google', oauthId: googleId,
        })) return;
        // The last gate before the eviction: a row with friends, plans or messages in it
        // is warned about once before it is displaced (see
        // warnBeforeEvictingUsedAccount).
        if (existing && (await warnBeforeEvictingUsedAccount(res, existing, 'google', googleId, 'Google'))) return;
        if (existing && !(await releaseSquattedAddress(existing, req))) {
          // It verified itself in the last few milliseconds. Nothing has been
          // changed; ask for a retry, which will now take the claim path.
          return res.status(409).json({ error: 'Something changed on this account. Try signing in again.' });
        }
        if (existing) forgetEvictionWarning('google', googleId, existing.id);
        // the provider name is UGC and was stored unscreened here.
        const googleName = safeOAuthDisplayName(name, email, 'Google');
        // email_verified TRUE: Google already proved this address and must not be asked
        // again.
        result = await pool.query(
          `INSERT INTO users (email, name, oauth_provider, oauth_id, terms_accepted_at, date_of_birth, email_verified, verified_email)
           VALUES ($1, $2, 'google', $3, NOW(), $4, TRUE, $5)
           RETURNING *`,
          [email, googleName, googleId, googleDob, email]
        );
        user = result.rows[0];
        createdAccount = true;
        linkWaitlistConversion(user.email, user.id);
        // First week once per identity (migration 076), by address and by
        // Google subject.
        await banTombstones().forfeitGraceIfReturning(user.id, {
          email, oauthProvider: 'google', oauthId: googleId,
        });
      }
    }

        if (!(await enforceDobOnLogin(user, req, res))) return;

    // both branches commit. This used to be
    // `if (req.body.credential)`, back when the access-token branch took no
    // claim to commit; it now takes one, for the fresh-`iat` reason spelled out
    // at the claim itself. Keyed off `claimedIdentity` rather than off which
    // field the body carried, so a third credential shape added later cannot
    // take a claim and silently fail to keep it — which would release the
    // winner's entry and make the credential replayable again.
    if (claimedIdentity) identityClaimCommitted = true;
    // The nonce belongs to the ID-token path alone; an access token never
    // carries one, and spending an empty string is a no-op either way.
    if (req.body.credential) {
      spendOauthNonce(suppliedNonce);
    }

    // Access token plus refresh credential; see the signup response.
    const session = await issueSession(user);
    const { password: _, apple_refresh_token: _art, token_version: _tv, ...safeUser } = user;
    // See the /login response: the field the profile form and the account
    // sheets read, present from the first session rather than the second.
    safeUser.sign_in_method = user.oauth_provider || 'password';
    res.json({ ...session, user: safeUser, ...(createdAccount ? { created: true } : {}) });
  } catch (err) {
    console.error('Google OAuth error:', err);
    // The same answer the pre-check gives when it is not raced.
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'An account with this email already exists. Sign in the way you originally signed up.',
      });
    }
    if (err.message?.includes('Token used too late') || err.message?.includes('Invalid token')) {
      return res.status(401).json({ error: 'Google sign-in expired, please try again' });
    }
    res.status(500).json({ error: 'Google sign-in failed' });
  } finally {
    // The release half of R4-A1.
    if (claimedIdentity && !identityClaimCommitted) releaseOauthIdentityClaim(claimedIdentity);
  }
});

// POST /api/auth/apple — Sign in with Apple (REQUIRED for App Store
// submission whenever Google login is offered). Mirrors the /google
// flow: verify the token, find-or-create the user, issue a Flock JWT.
router.post('/apple/nonce', (req, res) => {
  res.json({ nonce: issueOauthNonce(), expiresInSeconds: OAUTH_NONCE_TTL_MS / 1000 });
});

// An identity token is accepted for either and never for anything else.
const APPLE_APP_AUDIENCE = process.env.APPLE_BUNDLE_ID || 'com.flockcorp.flock';
const APPLE_WEB_CLIENT_ID = process.env.APPLE_WEB_CLIENT_ID || 'com.flockcorp.flock.web';

router.post('/apple', [
  body('identityToken').notEmpty().withMessage('Apple identityToken is required')
    .isLength({ max: MAX_OAUTH_TOKEN }).withMessage("Apple sign-in didn't complete. Try again in a moment."),
  // `fullName` is LEGITIMATELY structured — Apple's SDK hands over
  // `{ givenName, familyName }` — so it keeps isObject() rather than a scalar
  // guard, and the handler re-derives both halves through String() + stripHtml
  // before they can reach a column. `nullable` on all three for the same reason
  // as the Google branch: the handler already treats absent as absent
  // (`fullName?.givenName`, `typeof req.body.nonce === 'string' ? … : ''`).
  //
  // ROUND 21 — THE HALVES ARE BOUNDED TOO, and this was the sharpest gap on the
  // router. `isObject()` says the container is an object and says nothing about
  // what is in it, and the handler's `String(fullName.givenName)` is a
  // TYPE defence, not a WIDTH one: a 60,000-character givenName was composed
  // into a display name and written to users.name VARCHAR(255), which is a
  // Postgres 22001 — an unauthenticated 500 from a body the caller writes. The
  // String() coercion also has the "[object Object]" failure the round-20 note
  // describes for `name`: `{"givenName": {}}` is not a name, it is the shape
  // probe, and it would have been stored as one. Apple's SDK sends strings or
  // sends nothing.
  body('fullName').optional({ nullable: true }).isObject()
    .custom((v) => {
      for (const half of ['givenName', 'familyName']) {
        const part = v[half];
        if (part === undefined || part === null) continue;
        if (typeof part !== 'string') throw new Error("Apple sign-in didn't complete. Try again in a moment.");
        if (part.length > MAX_NAME) throw new Error("Apple sign-in didn't complete. Try again in a moment.");
      }
      return true;
    }),
  // Apple's code is an opaque ~50 characters.
  body('authorizationCode').optional({ nullable: true }).isString()
    .isLength({ max: MAX_OAUTH_TOKEN }).withMessage("Apple sign-in didn't complete. Try again in a moment."),
  // Named now so it reads as the same kind of number as the ones above.
  body('nonce').optional({ nullable: true }).isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  // Declared out here so the `finally` at the bottom can see them.
  let claimedIdentity = null;
  let identityClaimCommitted = false;
  try {
    // TYPE before CONTENT — see rejectNonStringFields.
    if (rejectNonStringFields(req, res, ['identityToken', 'nonce', 'authorizationCode', 'date_of_birth'],
      "Apple sign-in didn't complete. Try again in a moment.")) return;

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { identityToken, fullName, authorizationCode } = req.body;

    // Verify Apple's signed identity token using their rotating JWKS
    const payload = await new Promise((resolve, reject) => {
      jwt.verify(
        identityToken,
        appleGetSigningKey,
        {
          algorithms: ['RS256'],
          issuer: 'https://appleid.apple.com',
          audience: [APPLE_APP_AUDIENCE, APPLE_WEB_CLIENT_ID],
        },
        (err, decoded) => {
          if (err) reject(err); else resolve(decoded);
        }
      );
    });

    // A website token's authorization code exchanges only as the website, and
    // the refresh token it buys is stored with that client id so that account
    // deletion revokes it as the website (routes/users.js). NULL is the app,
    // which is what every token stored before the website had Apple was.
    const tokenAudiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const fromAppleWeb = tokenAudiences.includes(APPLE_WEB_CLIENT_ID);
    const appleRefreshClientId = fromAppleWeb ? APPLE_WEB_CLIENT_ID : null;

    const appleId = payload.sub;
    const email = payload.email || null;
    // Fail closed — an absent claim is not a vouched address, exactly as on the Google
    // side.
    const appleEmailVerified = payload.email_verified === true || payload.email_verified === 'true';

    if (!appleId) {
      return res.status(400).json({ error: 'Apple token missing user id' });
    }
    // Provider data on a signature-verified token, so this is a backstop rather than a
    // gate anybody can reach — an Apple sub is about 44 characters.
    if (String(appleId).length > MAX_OAUTH_ID) {
      console.warn('[auth] refused Apple sign-in: provider identity is wider than users.oauth_id');
      return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
    }

    // an identity token was accepted as many times as it was
    // presented, for the ~10 minutes it stays valid. Re-keyed an earlier change
    // (R3-A2), which is why this now sits AFTER jwt.verify rather than before
    // it: the old key was SHA-256 of the token string, and the last character
    // of an RS256 signature has 16 spellings that all verify, so one captured
    // token still bought 16 sign-ins here. The identity it keys on now only
    // exists once the token is decoded. jwt.verify is itself the cheap
    // pre-verify guard - a malformed token never gets past its parse.
    const identityKey = oauthIdentityKey('apple', payload, identityToken);
    if (!identityKey) {
      console.warn(`[auth] refused Apple sign-in: identity token cannot be made single-use (${req.ip})`);
      return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
    }
    if (!claimOauthIdentity(identityKey, payload.exp)) {
      console.warn(`[auth] rejected replayed Apple identity token from ${req.ip}`);
      return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
    }
    claimedIdentity = identityKey;

    const suppliedNonce = typeof req.body.nonce === 'string' ? req.body.nonce.trim() : '';
    {
      const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce : '';
      if (suppliedNonce) {
        if (!oauthNonceValid(suppliedNonce)) {
          console.warn(`[auth] Apple sign-in with unknown or spent nonce from ${req.ip}`);
          return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
        }
        if (!oauthNonceClaimMatches(tokenNonce, suppliedNonce)) {
          console.warn(`[auth] Apple identity token nonce did not match the issued nonce (${req.ip})`);
          return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
        }
      } else if (tokenNonce) {
        console.warn(`[auth] Apple identity token carries a nonce the client did not send (${req.ip})`);
        return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
      } else if (fromAppleWeb) {
        console.warn(`[auth] refused an Apple website sign-in that carries no nonce (${req.ip})`);
        return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
      } else if (process.env.APPLE_REQUIRE_NONCE === 'true') {
        return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
      }
    }

    // Find by oauth_id first (linkage by Apple sub never changes)
    let result = await pool.query(
      `SELECT * FROM users WHERE oauth_provider = 'apple' AND oauth_id = $1`,
      [appleId]
    );

    let user = result.rows[0] || null;

    // Nothing is written and the single-use code is not spent.
    if (!user && req.body && req.body.reconfirm === true) {
      return res.status(403).json({ error: 'No Flock account uses this Apple ID.', noAccount: true });
    }

    // The account could never be used and could never be recreated.
    {
      const { isConfigured: appleCfg } = require('../services/appleAuth');
      if (!authorizationCode && appleCfg() && !user?.apple_refresh_token) {
        return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
      }
    }

    // Set when an address-holding row is found that is NOT claimable, so the
    // creation path below knows it has to release the address first.
    let existingByEmail = null;
    let claimExchanged = false;
    let claimRefreshToken = null;

    if (!user && email) {
      // Rows linked to another provider are never absorbed.
      existingByEmail = await findUserByEmail(email);
      if (existingByEmail) {
        // The Google twin of the Apple sentence on the Google route: only for
        // an address Apple vouches the caller reads (SIGNS_IN_WITH above).
        if (existingByEmail.oauth_provider === 'google' && appleEmailVerified) {
          return res.status(409).json({ error: SIGNS_IN_WITH.google, signInWith: 'google' });
        }
        if (existingByEmail.oauth_provider || !appleEmailVerified) {
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        // same refusal as the Google branch — never hand a banned
        // row to the address's verified owner, and never lift the ban here.
        if (existingByEmail.is_banned) {
          console.warn(`[auth] refused Apple claim of BANNED account ${existingByEmail.id} (${maskAddress(email)})`);
          return res.status(403).json({
            error: 'An account with this email has been suspended. Contact support if you think that is a mistake.',
          });
        }
        // same three-way decision as the Google branch.
        const decision = claimDecision(existingByEmail, email);
        if (decision === 'refuse') {
          console.warn(`[auth] refused Apple claim of account ${existingByEmail.id}: verified address does not match ${maskAddress(email)}`);
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        if (decision === 'claim') {
          // The age gate before the handover, as at the Google claim above: a sign-in it
          // refuses must not have converted the account first.
          if (!(await enforceDobOnLogin(existingByEmail, req, res, { persist: false }))) return;
          if (authorizationCode) {
            const { exchangeAppleCode, isConfigured: appleConfigured } = require('../services/appleAuth');
            try {
              const tokens = await exchangeAppleCode(authorizationCode, appleRefreshClientId || undefined);
              if (tokens?.refresh_token) {
                claimRefreshToken = tokens.refresh_token;
              } else if (appleConfigured()) {
                return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
              }
            } catch (e) {
              console.error('Apple code exchange error:', e.message);
              if (appleConfigured()) {
                return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
              }
            }
            claimExchanged = true;
          }
          // A squat whose verification link the victim clicks arrives here loaded with
          // the attacker's payout handles, and clearing the password does not remove
          // them.
          const claimed = await pool.query(
            `UPDATE users SET oauth_provider = 'apple', oauth_id = $1, password = NULL,
               email_verified = TRUE, verified_email = email,
               venmo_username = NULL, cashapp_cashtag = NULL, zelle_identifier = NULL,
               token_version = token_version + 1, updated_at = NOW()
             WHERE id = $2 AND email = $3 AND email_verified = TRUE RETURNING *`,
            [appleId, existingByEmail.id, existingByEmail.email]
          );
          if (claimed.rows.length === 0) {
            console.warn(`[auth] Apple claim of account ${existingByEmail.id} not written: the account changed while the sign-in was in flight`);
            return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
          }
          user = claimed.rows[0];
          // kill the squatter's live Socket.io connection too — the
          // token_version bump alone never reaches an already-open socket.
          revokeUserSessions(req.app.get('io'), existingByEmail.id);
          console.warn(`[auth] Apple verified-email claim of password account ${existingByEmail.id} (${maskAddress(email)})`);
        }
        // 'evict' falls through to creation below, which releases the address
        // only after every remaining gate has passed.
      }
    }

    // Set only on the creation path below.
    let createdNow = false;
    if (!user) {
      // New user — Apple may not give us name/email after the first sign-in.
      const givenName = fullName?.givenName ? stripHtml(String(fullName.givenName).trim()) : '';
      const familyName = fullName?.familyName ? stripHtml(String(fullName.familyName).trim()) : '';
      const composedName = [givenName, familyName].filter(Boolean).join(' ').trim();
      // fullName comes from the client and was stored unscreened.
      const fallbackName = safeOAuthDisplayName(
        composedName || (email ? email.split('@')[0] : ''),
        email,
        'Apple'
      );

      // The `finally` hands the identity token back.
      if (oauthIntent(req.body) === 'signin') {
        return res.status(409).json({ error: NO_ACCOUNT_YET.apple, noAccount: true, canCreate: true });
      }
      // A date of birth Apple never supplies.
      const appleDob = yearEndDob(suppliedDob(req.body.date_of_birth));
      const appleDobAge = appleDob ? ageFromDob(appleDob) : null;
      // A date either one sends is judged below exactly as before.
      const appSentNoDate = appleDob === null && isIOSAppRequest(req);
      if (appleDobAge === null && !appSentNoDate) {
        // CREATION, not backfill, and the client has to be able to tell.
        return res.status(403).json({
          error: 'No Flock account yet. Add the year you were born, then tap Continue with Apple again.',
          needsDob: true,
          dobGranularity: 'year',
        });
      }
      // Same under-13 refusal + retry lockout as the other two creation paths.
      if (appleDobAge !== null && appleDobAge < MIN_AGE) {
        // PROVED only when Apple actually gave us an address AND vouched for it (R5-H1),
        // the same rule as the Google twin.
        recordUnderageAttempt(email, req.ip, Date.now(), {
          addressProved: Boolean(email) && appleEmailVerified === true,
        });
        return res.status(403).json({ error: UNDERAGE_MSG });
      }
      if (underageBlocked(email, req.ip)) {
        return res.status(403).json({ error: UNDERAGE_MSG });
      }
      // Apple's private relay domain is not on it.
      if (email && isDisposableEmail(email)) {
        return res.status(400).json({ error: 'Temporary email addresses cannot be used. Use an address you keep.' });
      }
      if (email && !appleEmailVerified) {
        console.warn(`[auth] refused Apple account creation for an address Apple did not vouch for (${req.ip})`);
        return res.status(401).json({ error: 'Apple account email is not verified' });
      }
      // The Apple sub is the durable half here: Apple's private relay means the address
      // may be absent or rotated, but the sub is the same identity forever.
      if (await banTombstones().rejectIfBannedIdentity(res, {
        email, oauthProvider: 'apple', oauthId: appleId,
      })) return;
      // A row with friends, plans or messages in it is warned about once before it is
      // displaced (warnBeforeEvictingUsedAccount).
      if (existingByEmail && (await warnBeforeEvictingUsedAccount(res, existingByEmail, 'apple', appleId, 'Apple'))) return;
      // A refusal leaves nothing behind.
      let newAppleRefreshToken = null;
      if (authorizationCode) {
        const { exchangeAppleCode, isConfigured: appleConfigured } = require('../services/appleAuth');
        try {
          const tokens = await exchangeAppleCode(authorizationCode, appleRefreshClientId || undefined);
          if (tokens?.refresh_token) {
            newAppleRefreshToken = tokens.refresh_token;
          } else if (appleConfigured()) {
            return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
          }
        } catch (e) {
          console.error('Apple code exchange error:', e.message);
          if (appleConfigured()) {
            return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
          }
        }
      }
      // the last gate has now passed, so it is safe to take the
      // address off an unverified squat. Nothing above this line writes.
      if (existingByEmail && !(await releaseSquattedAddress(existingByEmail, req))) {
        return res.status(409).json({ error: 'Something changed on this account. Try signing in again.' });
      }
      if (existingByEmail) forgetEvictionWarning('apple', appleId, existingByEmail.id);
      const storedEmail = email
        || `apple_${String(appleId).replace(/[^a-zA-Z0-9]/g, '')}@apple-signin.invalid`;
      if (storedEmail.length > MAX_EMAIL) {
        console.warn(`[auth] refused Apple account creation: address is ${storedEmail.length} characters, wider than users.email`);
        return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
      }
      // email_verified TRUE only when Apple actually gave us an address it vouched for.
      result = await pool.query(
        `INSERT INTO users (email, name, oauth_provider, oauth_id, terms_accepted_at, date_of_birth, email_verified, verified_email, apple_refresh_token, apple_refresh_client_id)
         VALUES ($1, $2, 'apple', $3, NOW(), $4, TRUE, $5, $6, $7)
         RETURNING *`,
        [storedEmail, fallbackName, appleId, appleDob, storedEmail, newAppleRefreshToken,
          newAppleRefreshToken ? appleRefreshClientId : null]
      );
      user = result.rows[0];
      createdNow = true;
      linkWaitlistConversion(user.email, user.id);
      // First week once per identity (migration 076). The Apple subject is the
      // durable half, as it is for the ban tombstone above.
      await banTombstones().forfeitGraceIfReturning(user.id, {
        email, oauthProvider: 'apple', oauthId: appleId,
      });
    }

    // Existing accounts only: a just-created row already carries its token, and
    // the single-use code it was bought with cannot be exchanged again.
    if (authorizationCode && !createdNow) {
      const { exchangeAppleCode, isConfigured: appleConfigured } = require('../services/appleAuth');
      try {
        // A claimed row's code was exchanged before the claim (see there).
        const tokens = claimExchanged
          ? { refresh_token: claimRefreshToken }
          : await exchangeAppleCode(authorizationCode, appleRefreshClientId || undefined);
        if (tokens?.refresh_token) {
          // The id stays at $2 so the statement reads the same as it always has.
          await pool.query('UPDATE users SET apple_refresh_token = $1, apple_refresh_client_id = $3 WHERE id = $2',
            [tokens.refresh_token, user.id, appleRefreshClientId]);
        } else if (appleConfigured()) {
          // Fail the sign-in instead of creating an unrevokeable account.
          return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
        }
      } catch (e) {
        console.error('Apple code exchange error:', e.message);
        if (appleConfigured()) {
          return res.status(503).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
        }
      }
    }

        if (!(await enforceDobOnLogin(user, req, res))) return;

    // The sign-in is complete: KEEP the claim taken at the check above, and spend the
    // nonce.
    identityClaimCommitted = true;
    spendOauthNonce(suppliedNonce);

    // Access token plus refresh credential; see the signup response.
    const session = await issueSession(user);
    const { password: _, apple_refresh_token: _art, token_version: _tv, ...safeUser } = user;
    // See the /login response: the field the profile form and the account
    // sheets read, present from the first session rather than the second.
    safeUser.sign_in_method = user.oauth_provider || 'password';
    // `created: true` when this request INSERTed the row, as on the Google
    // route; createdNow is set by that INSERT and by nothing else.
    res.json({ ...session, user: safeUser, ...(createdNow ? { created: true } : {}) });
  } catch (err) {
    console.error('Apple Sign In error:', err);
    // The same answer the pre-check gives when it is not raced.
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'An account with this email already exists. Sign in the way you originally signed up.',
      });
    }
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Apple sign-in expired, please try again' });
    }
    if (err.name === 'JsonWebTokenError') {
      return res.status(401).json({ error: 'Invalid Apple identity token' });
    }
    res.status(500).json({ error: 'Apple sign-in failed' });
  } finally {
    // The release half of R4-A1.
    if (claimedIdentity && !identityClaimCommitted) releaseOauthIdentityClaim(claimedIdentity);
  }
});

module.exports = router;

// The one canonical-email alphabet, shared with routes/users.js so its email
// uniqueness check compares in the same one this file's lookups do. Named
// exports rather than __testing: routes/users.js is a caller, not a test.
module.exports.canonicalEmail = canonicalEmail;
module.exports.EMAIL_CANONICAL_SQL = EMAIL_CANONICAL_SQL;
// server.js's authLimiter skips these (see SIGNED_IN_ROUTES above). A named
// export for the same reason as the two above: server.js is a caller.
module.exports.isSignedInRoute = isSignedInRoute;
module.exports.SIGNED_IN_ROUTES = SIGNED_IN_ROUTES;
module.exports.SESSION_RENEWAL_ROUTES = SESSION_RENEWAL_ROUTES;

// Exported for backend/__tests__/authSurface.test.js. The SQL half of the
// canonical match (EMAIL_MATCH_SQL) is verified by inspection against
// canonicalEmail's unit tests, the same way routes' SQL is covered elsewhere
// in this suite — no test here touches a real database.
module.exports.__testing = {
  canonicalEmail,
  EMAIL_MATCH_SQL,
  buildMailBudgetQuery,
  loginLockedFor,
  recordLoginFailure,
  clearLoginFailures,
  reserveLoginAttempt,
  settleLoginFailure,
  releaseLoginAttempt,
  LOGIN_FAIL_LIMIT,
  // An earlier change
  mintVerificationToken,
  parseVerificationToken,
  verifierMatches,
  claimDecision,
  isMailableAddress,
  suppliedDob,
  constantTimeEquals,
  oauthNonceClaimMatches,
  issueOauthNonce,
  oauthNonceValid,
  spendOauthNonce,
  oauthIdentityKey,
  oauthIdentityWasUsed,
  markOauthIdentityUsed,
  // Exported so __tests__/oauthReplayAtomicity.test.js can drive the claim and the
  // release directly as well as through the two routes.
  claimOauthIdentity,
  releaseOauthIdentityClaim,
  clearOauthIdentityClaims: () => oauthTokensUsed.clear(),
  // 2026-11-24: the once-only warning before an unconfirmed account that holds
  // something is evicted. Test-only reset, the same shape as the one above.
  clearEvictionWarnings: () => warnedEvictions.clear(),
  WARNED_EVICTION_TTL_MS,
  googleAccessTokenKey,
  canonicalJwtSignature,
  OAUTH_REPLAY_MAX_TTL_MS,
  OAUTH_VERIFIER_SKEW_MS,
  oauthTokenWasUsed: oauthIdentityWasUsed,
  markOauthTokenUsed: markOauthIdentityUsed,
  appleNonceClaimMatches: oauthNonceClaimMatches,
  issueAppleNonce: issueOauthNonce,
  appleNonceValid: oauthNonceValid,
  spendAppleNonce: spendOauthNonce,
  appleTokenWasUsed: oauthIdentityWasUsed,
  markAppleTokenUsed: markOauthIdentityUsed,
  VERIFICATION_TTL_HOURS,
  RESEND_MIN_GAP_MS,
  RESEND_MAX_PER_HOUR_ACCOUNT,
  RESEND_MAX_PER_DAY_ACCOUNT,
  RESEND_MAX_PER_HOUR_IP,
  // An earlier change (password reset)
  resetBucketKey,
  RESET_TTL_MINUTES,
  RESET_MIN_GAP_MS,
  RESET_MAX_PER_HOUR_EMAIL,
  RESET_MAX_PER_DAY_EMAIL,
  RESET_MAX_PER_HOUR_IP,
  RESET_NEUTRAL_MESSAGE,
  // Exported so __tests__/authFieldBounds.test.js
  // drives each field from the route's own number instead of retyping it.
  MAX_EMAIL,
  MAX_OAUTH_ID,
  MAX_NAME,
  MAX_PASSWORD,
  MAX_INTERESTS,
  MAX_INTEREST_LEN,
  MAX_DOB_LENGTH,
  MAX_LINK_TOKEN,
  MAX_OAUTH_TOKEN,
  MAX_OAUTH_ACCESS_TOKEN,
  MAX_PUSH_TOKEN,
  MAX_REFRESH_TOKEN,
  clampName,
  UNDERAGE_MSG,
  recordUnderageAttempt,
  underageBlocked,
  UNDERAGE_EMAIL_TTL_MS,
  UNDERAGE_IP_TTL_MS,
  UNDERAGE_MAX_KEYS,
  UNDERAGE_LOW_WATER,
  // the two class budgets that replaced the single ordering.
  UNDERAGE_EMAIL_MAX_KEYS,
  UNDERAGE_EMAIL_LOW_WATER,
  UNDERAGE_IP_MAX_KEYS,
  UNDERAGE_IP_LOW_WATER,
  evictUnderageAttempts,
  underageKey,
  underagePairKey,
  seedUnderageAttempt: (key, expiresAt) => underageAttempts.set(key, expiresAt),
  underageAttemptHas: (key) => underageAttempts.has(key),
  clearUnderageAttempts: () => underageAttempts.clear(),
  underageAttemptCount: () => underageAttempts.size,
  flushResetMail: () => Promise.allSettled([...pendingResetMail]),
  RESET_ROW_RETENTION_DAYS,
  flushResetSweeps: () => Promise.allSettled([...pendingResetSweeps]),
  rewindResetPurgeClock: () => { lastResetPurge = 0; },
};

// 1. FIXED in an earlier change. routes/users.js, PUT /profile used to change `email`
//    without resetting email_verified / verified_email. "Contained" was too
//    generous a word for it: claimDecision() refused to hand the row over, and
//    that refusal is a 409 the address's real owner can never get past, so
//    verifying your own mailbox and then moving onto victim@gmail was a
//    PERMANENT squat on that address across all three sign-in paths. PUT
//    /profile now clears both columns whenever the address changes, which turns
//    that state back into 'evict'. The route does not mail the new link itself
//    (it would tie this router into the mail stack for one call); it returns
//    emailVerificationRequired so the client calls /resend-verification.
// 2. routes/users.js, routes/friends.js and routes/flocks.js should each mount
//    `requireVerified` from middleware/auth.js on the routes listed in
//    UNVERIFIED_DENY there. The middleware backstop covers them today; the
//    explicit mount is what keeps them covered after a refactor.
//
// 5. frontend/src/index.js scrubs guest invite tokens out of every PostHog and
//    Sentry payload (`/i/<token>` -> `/i/:token`) and nothing else. The reset
//    link keeps its token in the URL FRAGMENT for exactly that reason: a
//    fragment never reaches the server, never goes out in a Referer, and cannot
//    be spent by a mailbox scanner prefetching the link. It IS still part of
//    `window.location.href`, which is what posthog-js reports as $current_url,
//    so the scrub in index.js should be widened to strip `#token=` and
//    `?token=` as well. The reset screen replaces the URL on mount, which wins
//    the race in practice but is not a guarantee.
