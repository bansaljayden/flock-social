const express = require('express');
const crypto = require('crypto');
// Native bcrypt. The JavaScript version would hold the only thread for 50 ms per sign-in attempt.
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
  TOKEN_ALGORITHMS, UNVERIFIED_MESSAGE, issuedTokenVersion, currentTokenVersion,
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
const { readInvite, placeHolder, openInvitedVenue } = require('../services/venueInvites');
const { listedNightsAt } = require('../services/listedNights');
// freeText only where a sanitizer runs ahead of rejectNonStringFields.
const { freeText, EMAIL_FORM, rejectInvalid } = require('../validators/shape');

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Apple's rotating public keys, for checking identity tokens.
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

// Compared against when /login finds no account, so an unknown address costs the same time.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('flock-login-timing-equalizer', SALT_ROUNDS);

// The same bounds as routes/users.js, held together by authFieldBounds.test.js.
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

// Mirrors normalizeEmail()'s Gmail defaults and normalizedAddress() in routes/users.js.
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

// The stored column in the same form. routes/users.js uses it too; a second copy that drifted would
// allow shadow accounts.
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

// Otherwise somebody could register another person's address, add payment handles, and wait for the
// owner to sign in with Google or Apple.
const VERIFICATION_TTL_HOURS = 24;

const RESEND_MIN_GAP_MS = 60 * 1000;
const RESEND_MAX_PER_HOUR_ACCOUNT = 5;
const RESEND_MAX_PER_DAY_ACCOUNT = 10;
// The per-IP number is deliberately loose.
const RESEND_MAX_PER_HOUR_IP = 30;

// `.invalid` is what the Apple path stores when Apple omits the email.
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

// Checked before any query. The selector is a fixed-width hex string.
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

// `db` is the pool, or the client of claimVerificationSend's transaction.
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

async function sendVerification(user, ip, { venue = false } = {}) {
  if (!isMailableAddress(user.email)) {
    return { sent: false, skipped: true, reason: 'unreachable-address' };
  }
  const token = await issueVerification(user, ip);
  return mailVerificationLink(user, token, { venue });
}

// The mail half of sendVerification, for a link already issued.
async function mailVerificationLink(user, token, { venue = false } = {}) {
  const link = verificationLink(token, { venue });
  const result = await sendVerificationEmail({
    to: user.email,
    name: user.name,
    link,
    hours: VERIFICATION_TTL_HOURS,
  });
  // On a laptop with no Resend key this is the only way to finish a signup.
  if (result.skipped && process.env.NODE_ENV !== 'production') {
    console.log(`[auth] verification link for ${user.email}: ${link}`);
  }
  // Awaited, so the person's next request reads it.
  if (result.sent !== true) await markVerificationMailFailed(token);
  return result;
}

async function markVerificationMailFailed(token) {
  try {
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

// Rolling windows counted in SQL, plus a minimum gap between sends.
function buildMailBudgetQuery(table, keyColumn, key, ip, legs) {
  const params = [];
  const bind = (value) => { params.push(value); return `$${params.length}`; };
  const parts = [];
  for (const leg of legs) {
    if (!leg.exhausted) continue;
    const column = leg.scope === 'ip' ? 'request_ip' : keyColumn;
    const match = bind(leg.scope === 'ip' ? (ip || null) : key);
    // How many rows have to age out before there is a slot.
    const offset = bind(Math.max(0, leg.count - leg.limit));
    parts.push(
      `(SELECT created_at FROM ${table}
         WHERE ${column} = ${match} AND created_at > NOW() - INTERVAL '${leg.interval}'
         ORDER BY created_at ASC OFFSET ${offset}::int LIMIT 1) + INTERVAL '${leg.interval}'`
    );
  }
  if (parts.length === 0) return null;
  // GREATEST ignores NULLs, so a leg with no matching row does not vote.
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

// The used-up legs, and whether the sixty-second gap is still running.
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

// Signup's own send skips this: a new account has no sends to count, and authLimiter holds the
// per-IP leg.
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
    // An unknown selector must not answer faster than a known one.
    verifierMatches(parsed.verifier, crypto.createHash('sha256').update('absent').digest('hex'));
    return { ok: false, reason: 'invalid' };
  }
  if (!verifierMatches(parsed.verifier, row.verifier_hash)) return { ok: false, reason: 'invalid' };

  if (row.used_at) {
    // Already verified is the outcome they wanted, so it is not an error.
    return row.email_verified === true
      ? { ok: true, alreadyVerified: true, userId: row.user_id }
      : { ok: false, reason: 'used' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };

  // A link proves the address it was mailed to, not one the account changed to since.
  if (canonicalEmail(row.email) !== canonicalEmail(row.current_email)) {
    return { ok: false, reason: 'stale' };
  }

  // Two clicks at once both pass the checks above; one wins here.
  const claimed = await pool.query(
    'UPDATE email_verifications SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING id',
    [row.id]
  );
  if (claimed.rowCount === 0) return { ok: false, reason: 'used' };

  // Re-checks the address, so an edit landing in between is not stamped as verified.
  const updated = await pool.query(
    `UPDATE users SET email_verified = TRUE, verified_email = email, updated_at = NOW()
      WHERE id = $1 AND LOWER(email) = LOWER($2) RETURNING id`,
    [row.user_id, row.current_email]
  );
  if (updated.rowCount === 0) return { ok: false, reason: 'stale' };

  console.log(`[auth] email verified for user ${row.user_id}`);
  return { ok: true, userId: row.user_id };
}

const RESET_TTL_MINUTES = 60;
const RESET_MIN_GAP_MS = 60 * 1000;
const RESET_MAX_PER_HOUR_EMAIL = 3;
const RESET_MAX_PER_DAY_EMAIL = 6;
const RESET_MAX_PER_HOUR_IP = 20;

// Never "we sent you an email": for an address with no account we did not.
const RESET_NEUTRAL_MESSAGE = "If there's an account for that address, we sent a link. Check your inbox, and your spam folder.";

// Keyed, because a plain SHA-256 of an email address can be reversed with a wordlist.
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

// Recorded whether or not an account was found, so the budget says nothing about which exist.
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
// Not awaited by the request; tests wait on it.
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
  // Only rows already used or expired, so it cannot touch a live link.
  sweepInBackground('reset token', () => pool.query(
    `DELETE FROM password_resets
      WHERE (used_at IS NOT NULL OR expires_at <= NOW())
        AND created_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [RESET_ROW_RETENTION_DAYS]
  ));
}

// At most one live reset link per account.
async function issueReset(user, ip) {
  const { selector, verifierHash, token } = mintVerificationToken();
  // A missing row answers 'invalid', whose copy says a newer link replaced this one.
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

// Not awaited; tests wait on it through __testing.flushResetMail.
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
  // A reset would not lift the ban, so the mail would be a lie, and one an abuser could send on
  // demand.
  if (user.is_banned) {
    console.warn(`[auth] password reset requested for banned account ${user.id} — mailing nothing`);
    return;
  }
  if (!isMailableAddress(user.email)) {
    // Placeholder addresses can never receive mail.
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
    // An unknown selector must not answer faster than a known one.
    verifierMatches(parsed.verifier, crypto.createHash('sha256').update('absent').digest('hex'));
    return { ok: false, reason: 'invalid' };
  }
  if (!verifierMatches(parsed.verifier, row.verifier_hash)) return { ok: false, reason: 'invalid' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  // A link proves the address it was mailed to, not one the account moved to since.
  if (canonicalEmail(row.email) !== canonicalEmail(row.current_email)) return { ok: false, reason: 'invalid' };
  // Setting a password on an OAuth row would add a credential its owner never chose.
  if (row.oauth_provider || !row.has_password) return { ok: false, reason: 'invalid' };
  if (row.is_banned) return { ok: false, reason: 'invalid' };
  return { ok: true, row };
}

// Spend a reset token and set the new password.
async function consumeReset(rawToken, newPassword) {
  const found = await inspectReset(rawToken);
  if (!found.ok) return found;
  const row = found.row;

  // Two submissions at once both pass the checks above; one wins here.
  const claimed = await pool.query(
    'UPDATE password_resets SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING id',
    [row.id]
  );
  if (claimed.rowCount === 0) return { ok: false, reason: 'used' };

  const hashed = await bcrypt.hash(newPassword, SALT_ROUNDS);

  // Payment handles go too: whoever registered the address first may have added theirs, and bills
  // would pay them.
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
  // Rows older than migration 011 were set to TRUE.
  if (existing.email_verified === false) {
    return existing.verified_email ? 'refuse' : 'evict';
  }
  // An older row with no recorded address: trust the one it holds.
  if (!existing.verified_email) return 'claim';
  return canonicalEmail(existing.verified_email) === canonicalEmail(providerEmail) ? 'claim' : 'refuse';
}

// Take the ADDRESS away from a never-verified row without taking its data.
async function releaseSquattedAddress(existing, req) {
  // Random bytes, because PUT /api/users/profile accepts any address: a predictable tombstone could
  // be parked and block the real owner's Google sign-in.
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
  // Zero rows means it verified itself in between, and it must not be displaced.
  if (result.rowCount === 0) return false;
  await pool.query(
    'UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
    [existing.id]
  );
  revokeUserSessions(req.app.get('io'), existing.id);
  console.warn(`[auth] released squatted address from unverified account ${existing.id}`);
  return true;
}

// Friends, a plan, a message or money. Evicting one with money would leave a subscription nobody
// can open.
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

// Never a clear(), and never a sort on every write of a full map.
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

// IS TRUE because the column is nullable.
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

// Not for a reconfirm: the delete and export dialogs have no other button to offer.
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

// GIDSignIn hands back its cached ID token while that is still fresh.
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

// The /api/auth limiter is per IP, so without this a botnet could guess one account's password
// without limit.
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

// Down to 90%: a map held at its ceiling would sort itself on every failed login.
const LOGIN_FAIL_LOW_WATER = Math.floor(LOGIN_FAIL_MAX_KEYS * 0.9);

// Never clear(): that would unlock an account by failing on enough other addresses.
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

// Reserved before the first await, or a parallel burst would all read the same unlocked counter.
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

// A provider's identity token works once. Google and Apple share one cache.
const OAUTH_REPLAY_MAX_KEYS = 20000;
// Covers the longest window either provider accepts: Google's hour plus 5 minutes.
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

// Null when there is no `sub` or not three segments.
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

// An access token is opaque, so oauthIdentityKey cannot key it.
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
  // The verifier accepts it until exp + skew, so the entry has to last that long.
  const exp = Number(expSeconds);
  const acceptedUntil = Number.isFinite(exp)
    ? exp * 1000 + OAUTH_VERIFIER_SKEW_MS
    : now + OAUTH_REPLAY_MAX_TTL_MS;
  const ttl = Math.min(Math.max(acceptedUntil - now, OAUTH_REPLAY_MIN_TTL_MS), OAUTH_REPLAY_MAX_TTL_MS);
  oauthTokensUsed.set(identityKey, now + ttl);
}

// One synchronous step, or copies of one captured credential sent together would all pass.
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

// One store for Apple and Google. The client may send the nonce raw or as SHA-256; it is compared
// in constant time and spent on first use.
const OAUTH_NONCE_TTL_MS = 10 * 60 * 1000;
const OAUTH_NONCE_MAX_KEYS = 20000;
const OAUTH_NONCE_LOW_WATER = Math.floor(OAUTH_NONCE_MAX_KEYS * 0.9);
const oauthNonces = new Map();

function issueOauthNonce(now = Date.now()) {
  if (oauthNonces.size > OAUTH_NONCE_MAX_KEYS) {
    for (const [k, v] of oauthNonces) if (now >= v) oauthNonces.delete(k);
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

// Each says what to do next. The sign-in one still does not say which field was wrong.
const EMAIL_TAKEN_MSG = 'This email already has a Flock account. Sign in instead, and reset the password there if you need to.';
const LOGIN_MISMATCH_MSG = 'That email and password do not match. Check them and try again, or reset your password.';

// Keyed digests, because this is a list of addresses children typed: it can say "is this a retry"
// and nothing else, and it expires.
const UNDERAGE_EMAIL_TTL_MS = 24 * 60 * 60 * 1000;
const UNDERAGE_IP_TTL_MS = 15 * 60 * 1000;
// The whole map's ceiling, and the only thing that triggers an eviction pass.
const UNDERAGE_MAX_KEYS = 20000;
// The two shares add up to UNDERAGE_MAX_KEYS.
const UNDERAGE_EMAIL_MAX_KEYS = 18000;
const UNDERAGE_IP_MAX_KEYS = 2000;
// Down to a low water, or a full class would sort itself on every refused signup. IP entries use
// 50% because that class is a tenth the size.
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

// Counted and evicted separately, so filling one class cannot push out the other.
function evictUnderageClass(prefix, maxKeys, lowWater) {
  const mine = [];
  for (const entry of underageAttempts) if (entry[0].startsWith(prefix)) mine.push(entry);
  if (mine.length <= maxKeys) return;
  // Newest first: a flooder's own writes, never the older block they are aimed at.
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

// Blocked on its address only when the owner proved it, or anyone could shut a stranger out with a
// child's birthday.
function recordUnderageAttempt(email, ip, now = Date.now(), { addressProved = false } = {}) {
  // Never clear(): a spray of refused signups must not empty it.
  if (underageAttempts.size > UNDERAGE_MAX_KEYS) evictUnderageAttempts(now);
  if (typeof email === 'string' && email.includes('@')) {
    // One email entry per refusal either way, or the budget above is wrong.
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
    // Both spellings: the reader does not know which was refused.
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

// Only /signup validates date_of_birth; a number or an array would otherwise reach a DATE column
// and 500.
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/;

// The trimmed string, or null for no usable date.
function suppliedDob(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_DOB_LENGTH) return null;
  if (!ISO_DATE_RE.test(trimmed)) return null;
  return ageFromDob(trimmed) === null ? null : trimmed.slice(0, 10);
}

// Missing, null or blank.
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
  // A date an older app still sends is judged like the website's, under-13 freeze included.
  if (isIOSAppRequest(req)) {
    const offered = req.body && req.body.dob_granularity !== 'year'
      ? suppliedDob(req.body.date_of_birth)
      : null;
    if (!offered) return true;
  }
  // The screens send December 31, so somebody who might be under age is refused.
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
    // The caller holds the account, but an unconfirmed address is only what somebody typed at
    // signup.
    recordUnderageAttempt(user.email, req.ip, Date.now(), { addressProved: user.email_verified === true });
    res.status(403).json({ error: UNDERAGE_MSG });
    return false;
  }
  // They do not hold this row yet, so the passing date is written after the claim.
  if (!persist) return true;
  // The first write wins, so a passing date cannot replace an under-13 one. If it loses, hold this
  // sign-in to what landed.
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

// Deleting a banned account leaves digests of its email, phone and OAuth identity; every creation
// path here has to check them.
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

// The validators leave an array an array, and bcrypt or Postgres would answer 500. Runs after them,
// so a trimmed field needs freeText too.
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

// The same rule as routes/users.js, compared by authFieldBounds.test.js.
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

const signupValidation = [
  // Checked on both sides: lowercasing can lengthen an address (U+0130) past VARCHAR(255).
  body('email')
    .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
    .isEmail().withMessage('Valid email required')
    .normalizeEmail(EMAIL_FORM)
    .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
    .custom((v) => !isDisposableEmail(v)).withMessage('Temporary email addresses cannot be used. Use an address you keep.'),
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .isLength({ max: MAX_PASSWORD }).withMessage('Password is too long')
    .matches(/[A-Z]/).withMessage('Password must contain at least one uppercase letter')
    .matches(/[0-9]/).withMessage('Password must contain at least one number'),
  // freeText = shape -> trim -> stripHtml -> trim, the whole rule in one link.
  freeText(body('name'), 'name').isLength({ min: 1, max: MAX_NAME }).withMessage('Name is required'),
  // sanitizeArray() returns a non-array untouched, so the shape is checked here.
  interestsRule,
  // Phone is deliberately NOT accepted at signup.
  body('date_of_birth')
    .if((value, { req }) => !isIOSAppRequest(req) || !dobAbsent(value))
    .exists().withMessage('Add your date of birth to create an account.')
    .isLength({ max: MAX_DOB_LENGTH }).withMessage('Invalid date of birth')
    .isISO8601().withMessage('Invalid date of birth'),
];

const loginValidation = [
  // Bounded as in signup, with this route's one generic message.
  body('email')
    .isLength({ max: MAX_EMAIL }).withMessage('Valid email required')
    .isEmail().withMessage('Valid email required')
    .normalizeEmail(EMAIL_FORM)
    .isLength({ max: MAX_EMAIL }).withMessage('Valid email required'),
  // bcrypt reads 72 bytes, so this only stops an unauthenticated 64 KB string.
  body('password').notEmpty().withMessage('Password is required')
    .isLength({ max: MAX_PASSWORD }).withMessage('Invalid email or password'),
];

const INVITE_OVER_MSG = 'That link has expired or part of it is missing.';
const INVITED_PLACE_TAKEN_MSG = 'That business is already on Flock under another account. If it is yours, email social@flockcorp.com and we will sort it out.';

// { token } is a venue's own link (services/venueInvites.js). `state` is open, account (its address
// has signed up) or taken (another account holds the place).
router.post('/venue-invite', async (req, res) => {
  try {
    const invite = readInvite(req.body?.token);
    if (!invite) return res.status(410).json({ error: INVITE_OVER_MSG });
    const [account, holder] = await Promise.all([findUserByEmail(invite.email), placeHolder(invite.placeId)]);
    const state = holder && holder !== account?.id ? 'taken' : account ? 'account' : 'open';
    console.log(`[venue-invite] ${invite.name} opened its link (${state}).`);
    const nights = state === 'open' ? listedNightsAt(invite.placeId).map(({ id: _id, ...night }) => night) : [];
    res.json({ state, name: invite.name, town: invite.town, email: invite.email, ...(nights.length > 0 ? { nights } : {}) });
  } catch (err) {
    console.error('Venue invite error:', err);
    res.status(500).json({ error: 'That link could not be checked just now.' });
  }
});

// Opening the link proved the address. Null means it goes on as an ordinary sign-up.
async function acceptInvite(user, invite, ip) {
  try {
    const confirmed = await consumeVerification(await issueVerification(user, ip));
    if (!confirmed.ok) return null;
  } catch (err) {
    console.error(`[venue-invite] user ${user.id} was not confirmed by the link:`, err.message);
    return null;
  }
  try {
    const { verified } = await openInvitedVenue(user, invite);
    return { user: { email_verified: true, role: 'venue_owner' }, verified };
  } catch (err) {
    console.error(`[venue-invite] the venue of user ${user.id} was not set up:`, err.message);
    return { user: { email_verified: true }, verified: false };
  }
}

// For a signed-in account that did not sign up through the link. At any other address it must be
// confirmed already, and the claim waits for a person.
router.post('/accept-venue-invite', authenticate, async (req, res) => {
  try {
    const invite = readInvite(req.body?.token);
    if (!invite) return res.status(410).json({ error: INVITE_OVER_MSG });
    const holder = await placeHolder(invite.placeId);
    if (holder && holder !== req.user.id) return res.status(409).json({ error: INVITED_PLACE_TAKEN_MSG });
    const mailedToThem = canonicalEmail(invite.email) === canonicalEmail(req.user.email);
    if (req.user.email_verified !== true && !mailedToThem) {
      return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
    }
    if (req.user.email_verified !== true) {
      const confirmed = await consumeVerification(await issueVerification(req.user, req.ip));
      if (!confirmed.ok) return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
    }
    const { verified, opened } = await openInvitedVenue(req.user, mailedToThem ? invite : { ...invite, published: false });
    res.json({ verified, opened });
  } catch (err) {
    console.error('Accept venue invite error:', err);
    res.status(500).json({ error: 'Your venue could not be added just now.' });
  }
});

router.post('/signup', signupValidation, async (req, res) => {
  try {
    if (rejectNonStringFields(req, res, ['email', 'password', 'name', 'date_of_birth', 'venue_invite'],
      'Check the details you entered and try again.')) return;

    if (rejectInvalid(req, res)) return;

    const { email, password, name, interests, date_of_birth } = req.body;
    const safeInterests = sanitizeArray(interests || []).map((v) => String(v).trim());

    if (rejectIfProfane(res, name)) return;

    // After sanitizeArray: a tag inside a word hides it from the word list.
    for (const interest of safeInterests) {
      // Blank only AFTER stripping, i.e. an interest made entirely of markup.
      if (interest === '') {
        return res.status(400).json({ error: 'An interest cannot be blank' });
      }
      if (rejectIfProfane(res, interest)) return;
    }

    // Required here whatever the client sent.
    const judgedDob = yearEndDob(date_of_birth);
    const age = judgedDob ? ageFromDob(judgedDob) : null;
    // The iPhone app asks for no date, so with none sent there is no age to judge and none is
    // stored.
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

    // A venue's own link signs up the address it was mailed to and no other.
    const invite = req.body.venue_invite ? readInvite(req.body.venue_invite) : null;
    if (req.body.venue_invite && (!invite || canonicalEmail(invite.email) !== canonicalEmail(email))) {
      return res.status(410).json({ error: INVITE_OVER_MSG });
    }

    const existing = await findUserByEmail(email);
    if (existing) {
      return res.status(400).json({ error: EMAIL_TAKEN_MSG });
    }
    if (invite && await placeHolder(invite.placeId)) {
      return res.status(409).json({ error: INVITED_PLACE_TAKEN_MSG });
    }

    // Before the hash and the INSERT, so a blocked signup costs nothing.
    if (await banTombstones().rejectIfBannedIdentity(res, { email })) return;

    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Said here so a changed column default cannot alter it.
    const result = await pool.query(
      `INSERT INTO users (email, password, name, interests, terms_accepted_at, date_of_birth, email_verified)
       VALUES ($1, $2, $3, $4, NOW(), $5, FALSE)
       RETURNING id, email, name, phone, interests, role, profile_image_url, email_verified, created_at`,
      [email, hashedPassword, name, safeInterests, judgedDob]
    );

    const user = result.rows[0];
    linkWaitlistConversion(user.email, user.id);
    // Once per identity (migration 076).
    await banTombstones().forfeitGraceIfReturning(user.id, { email });

    const invited = invite && await acceptInvite(user, invite, req.ip);
    if (invited) {
      const opened = { ...user, ...invited.user };
      return res.status(201).json({
        ...(await issueSession(opened)), user: opened, emailVerificationRequired: false, venueVerified: invited.verified,
      });
    }

    // It can sign in, but UNVERIFIED_DENY in middleware/auth.js holds until the link is opened.
    let verificationSent = false;
    let mailRefused = false;
    try {
      const budget = await verificationSendBudget(user.id, req.ip);
      if (budget.ipHour >= RESEND_MAX_PER_HOUR_IP) {
        console.warn(`[auth] verification mail budget exhausted for ip ${req.ip} — skipping send for user ${user.id}`);
      } else {
        const sendResult = await sendVerification(user, req.ip, { venue: req.body.venue === true });
        verificationSent = sendResult.sent === true;
        mailRefused = sendResult.suppressed === true;
      }
    } catch (mailErr) {
      console.error('[auth] verification send failed at signup:', mailErr.message);
    }

    const session = await issueSession(user);

    // mailRefused: the address is on the do-not-mail list.
    res.status(201).json({ ...session, user, emailVerificationRequired: true, verificationSent, mailRefused });
  } catch (err) {
    // Two signups at once for one address: the loser lands here.
    if (err.code === '23505') {
      return res.status(400).json({ error: EMAIL_TAKEN_MSG });
    }
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

// The GET is for links mailed before the link moved.
router.post('/verify-email', [
  body('token').isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res, 'This link is not valid. Ask for a new one.')) return;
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
  // A malformed token goes straight to the outcome, not into a fragment.
  res.set('Cache-Control', 'no-store');
  const raw = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!parseVerificationToken(raw)) {
    return res.redirect(302, `${baseWebUrl()}/?email_verified=invalid`);
  }
  return res.redirect(302, verificationLink(raw));
});

// Limits are counted in the database, so a deploy does not reset them.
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

    const sendResult = await mailVerificationLink(user, claim.token, { venue: Boolean(req.body) && req.body.venue === true });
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
    .normalizeEmail(EMAIL_FORM)
    .isLength({ max: MAX_EMAIL }).withMessage('Enter the email you sign in with'),
], async (req, res) => {
  try {
    // Type first: isEmail passes each element of an array and leaves it an array, which would share
    // one bucket or 500 in pg.
    if (typeof req.body.email !== 'string') {
      return res.status(400).json({ error: 'Enter the email you sign in with' });
    }
    if (rejectInvalid(req, res)) return;

    const { email } = req.body;
    const emailKey = resetBucketKey(email);

    // Keyed on the address, so it counts the same with no account.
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
    // The same answer on every branch, or a 500 would say the account exists.
    res.status(500).json({ error: 'Could not start a password reset. Try again in a moment.' });
  }
});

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

// The same password policy as signup.
router.post('/reset-password', [
  body('token').isString().withMessage('This link is not valid. Ask for a new one.')
    .isLength({ max: MAX_LINK_TOKEN }).withMessage('This link is not valid. Ask for a new one.'),
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .isLength({ max: MAX_PASSWORD }).withMessage('Password is too long')
    .matches(/[A-Z]/).withMessage('Password must contain at least one uppercase letter')
    .matches(/[0-9]/).withMessage('Password must contain at least one number'),
], async (req, res) => {
  try {
    // An array here would make bcrypt answer 500.
    for (const field of ['token', 'password']) {
      if (typeof req.body[field] !== 'string') {
        return res.status(400).json({ error: 'This link is not valid. Ask for a new one.' });
      }
    }
    if (rejectInvalid(req, res)) return;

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

    // Live sockets authenticate once, so the token_version bump alone would leave them receiving
    // DMs and locations.
    revokeUserSessions(req.app.get('io'), result.userId);

    // And lift the sign-in lockout on this address.
    clearLoginFailures(canonicalEmail(result.email));

    // Only when consumeReset removed some, so the done screen can say to add them again.
    res.json({
      message: 'Password updated. Sign in with your new password.',
      ...(result.paymentHandlesCleared ? { paymentHandlesCleared: true } : {}),
    });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Could not set a new password. Try again in a moment.' });
  }
});

router.post('/login', loginValidation, async (req, res) => {
  // Outside the try so the catch can hand a reserved attempt back.
  let throttleKey = null;
  let loginSlot = null;
  try {
    if (rejectNonStringFields(req, res, ['email', 'password'], 'Invalid email or password')) return;

    if (rejectInvalid(req, res)) return;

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

    // An unknown address must spend one real compare too (loginThreadAndHashParity.test.js).
    const validPassword = await bcrypt.compare(password, user?.password || DUMMY_PASSWORD_HASH);
    if (!user || !user.password || !validPassword) {
      // Counted again only if a concurrent success cleared the slot.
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

// authLimiter is per IP, which is right for the credential doors. These run signed in, so they are
// metered per account instead.
const SIGNED_IN_ROUTES = new Set([
  'GET /me',
  'POST /logout',
  'POST /logout-all',
  'POST /resend-verification',
]);

// Exempt without `authenticate`: it exists for when the access token has run out.
const SESSION_RENEWAL_ROUTES = new Set([
  'POST /refresh',
]);

// Matched the way Express routes. A spelling this misses is charged to authLimiter, the safe
// direction.
function isSignedInRoute(req) {
  const method = req.method === 'HEAD' ? 'GET' : String(req.method || '').toUpperCase();
  let p = String(req.path || '').toLowerCase();
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  const key = `${method} ${p}`;
  return SIGNED_IN_ROUTES.has(key) || SESSION_RENEWAL_ROUTES.has(key);
}

// One refusal for every dead credential, so the answer says nothing about which exist.
router.post('/refresh', [
  body('refreshToken').isString().isLength({ max: MAX_REFRESH_TOKEN }),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res, 'Session expired, please sign in again')) return;
    const result = await exchangeRefreshToken(req.body.refreshToken);
    if (!result.ok) {
      // The reason is logged, never answered.
      console.warn(`[auth] refresh refused: ${result.reason}${result.userId ? ` (user ${result.userId})` : ''}`);
      if (result.status === 403) {
        return res.status(403).json({ error: 'This account has been suspended for violating our community guidelines.' });
      }
      return res.status(401).json({ error: 'Session expired, please sign in again' });
    }
    // Both halves are live credentials.
    res.set('Cache-Control', 'no-store');
    res.json({ token: result.token, refreshToken: result.refreshToken });
  } catch (err) {
    console.error('Refresh session error:', err);
    // Never a 401, which would end a good session over a database blip.
    res.status(500).json({ error: 'Could not renew your session. Try again in a moment.' });
  }
});

router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      // bio is here because the app boots authUser from this route.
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

// One device only: access tokens carry no session id, so the client drops its own and it runs out
// within the day. /logout-all revokes everything.
const LOGOUT_DEVICE_DELETE_ATTEMPTS = 3;
router.post('/logout', authenticateAllowExpired, [
  body('pushToken').optional({ values: 'null' }).isString().trim()
    .isLength({ min: 8, max: MAX_PUSH_TOKEN }).withMessage('Invalid push token'),
  body('refreshToken').optional({ values: 'null' }).isString()
    .isLength({ max: MAX_REFRESH_TOKEN }).withMessage('Invalid refresh token'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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
    // An outstanding reset link could otherwise set a new password.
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

// The library's message quotes the token or its payload, so it is neither logged nor answered.
// Failing to fetch Google's certificates is a 500.
const GOOGLE_CERT_FETCH_FAILURE = 'Failed to retrieve verification certificates';
const GOOGLE_TOKEN_REFUSALS = Object.freeze([
  'Wrong number of segments in token',
  "Can't parse token envelope",
  "Can't parse token payload",
  'No pem found for envelope',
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

// Keeps the error's class in the log and nothing it said.
function googleVerifyFault(err) {
  const name = err && typeof err.name === 'string' && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  return new Error(`Google ID token check failed with an unlisted ${name}`);
}

router.post('/google/nonce', (req, res) => {
  res.json({ nonce: issueOauthNonce(), expiresInSeconds: OAUTH_NONCE_TTL_MS / 1000 });
});

router.post('/google', [
  // Nullable, because a client may spell the unused half of the pair as null; the handler decides.
  body('credential').optional({ nullable: true }).isString()
    .isLength({ max: MAX_OAUTH_TOKEN }).withMessage('Google sign-in failed'),
  body('access_token').optional({ nullable: true }).isString()
    .isLength({ max: MAX_OAUTH_ACCESS_TOKEN }).withMessage('Google sign-in failed'),
  // Optional: no shipped client sends one yet.
  body('nonce').optional({ nullable: true }).isString().isLength({ max: MAX_LINK_TOKEN }),
], async (req, res) => {
  let claimedIdentity = null;
  let identityClaimCommitted = false;
  try {
    if (rejectNonStringFields(req, res, ['credential', 'access_token', 'nonce', 'date_of_birth'],
      'Google sign-in failed')) return;

    if (rejectInvalid(req, res)) return;
    if (!req.body.credential && !req.body.access_token) {
      return res.status(400).json({ error: 'Google credential is required' });
    }

    const suppliedNonce = typeof req.body.nonce === 'string' ? req.body.nonce.trim() : '';
    let credentialExp = null;
    let credentialIdentity = null;

    // Google's `picture` is not read: it would skip the upload route's screen and metadata strip.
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

      credentialIdentity = oauthIdentityKey('google', gp, req.body.credential);
      if (!credentialIdentity) {
        console.warn(`[auth] refused Google sign-in: credential cannot be made single-use (${req.ip})`);
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      if (!claimOauthIdentity(credentialIdentity, credentialExp)) {
        // Build 53's Confirm-it's-you hands back the token its sign-in spent
        // (reconfirmReplayOwner).
        const replayOwner = await reconfirmReplayOwner(req, gp);
        if (replayOwner === null) {
          console.warn(`[auth] rejected replayed Google credential from ${req.ip}`);
          return res.status(401).json({ error: 'Google sign-in expired, please try again' });
        }
        console.warn(`[auth] accepted a re-sent Google credential to confirm signed-in account ${replayOwner} (${req.ip})`);
      } else {
        claimedIdentity = credentialIdentity;
      }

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
      // An access token carries no nonce, so this branch is closed while the flag is on.
      if (process.env.GOOGLE_REQUIRE_NONCE === 'true') {
        console.warn(`[auth] refused Google access-token sign-in: GOOGLE_REQUIRE_NONCE is on and an access token carries no nonce (${req.ip})`);
        return res.status(400).json({ error: 'Google sign-in failed' });
      }
      // With no deadline a Google brownout would park sign-ins and their database connections.
      const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(at)}`, { signal: upstreamSignal('oauth') });
      if (!infoRes.ok) {
        return res.status(401).json({ error: 'Google sign-in expired, please try again' });
      }
      const info = await infoRes.json();
      if (info.aud !== process.env.GOOGLE_CLIENT_ID) {
        return res.status(401).json({ error: 'Google sign-in failed' });
      }
      // Claimed once: each session minted from it has a fresh `iat`, which is what proves an
      // account with no password (hasFreshSession in routes/users.js).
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
        signal: upstreamSignal('oauth'),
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
    // Otherwise a Postgres 22001 and a 500.
    if (email.length > MAX_EMAIL || String(googleId).length > MAX_OAUTH_ID) {
      console.warn(`[auth] refused Google sign-in: provider identity is wider than the column that holds it`);
      return res.status(400).json({ error: 'Google account email is not usable' });
    }

    let result = await pool.query(
      `SELECT * FROM users WHERE oauth_provider = 'google' AND oauth_id = $1`,
      [googleId]
    );

    let user;
    let createdAccount = false;
    if (result.rows.length > 0) {
      user = result.rows[0];
    } else {
      // The Google account picked is not the one this account signs in with.
      if (req.body && req.body.reconfirm === true) {
        return res.status(403).json({ error: 'No Flock account uses this Google account.', noAccount: true });
      }
      // Rows linked to another provider are never taken over.
      const existing = await findUserByEmail(email);

      // See claimDecision for the three outcomes.
      let claimTarget = null;
      if (existing) {
        // Say which button opens it (SIGNS_IN_WITH).
        if (existing.oauth_provider === 'apple' && emailVerified) {
          return res.status(409).json({ error: SIGNS_IN_WITH.apple, signInWith: 'apple' });
        }
        if (existing.oauth_provider || !emailVerified) {
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        // Claiming a banned row would hand the ban to the address's real owner. Never lift it here
        // either, or this would be a one-click ban evasion.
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
        // Before the handover, which clears the password and sessions: somebody who stops at the
        // date question must not lose the account.
        if (!(await enforceDobOnLogin(claimTarget, req, res, { persist: false }))) return;
        // The payment handles go too: whoever registered the address first would receive the
        // owner's money.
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
        // A socket authenticates once, so without this the squatter's keeps receiving the owner's
        // DMs and locations.
        revokeUserSessions(req.app.get('io'), claimTarget.id);
        console.warn(`[auth] Google verified-email claim of password account ${claimTarget.id} (${maskAddress(email)})`);
      } else {
        // Nothing held the address, or an unverified squat is about to lose it.
        if (oauthIntent(req.body) === 'signin') {
          return res.status(409).json({ error: NO_ACCOUNT_YET.google, noAccount: true, canCreate: true });
        }
        // The iPhone app asks for none, see appSentNoDate below.
        const googleDob = yearEndDob(suppliedDob(req.body.date_of_birth));
        const dobAge = googleDob ? ageFromDob(googleDob) : null;
        // A date it does send is judged below like the website's.
        const appSentNoDate = googleDob === null && isIOSAppRequest(req);
        if (dobAge === null && !appSentNoDate) {
          return res.status(403).json({
            error: 'No Flock account yet. Add the year you were born, then tap Continue with Google again.',
            needsDob: true,
            dobGranularity: 'year',
          });
        }
        // (`dobAge !== null` because `null < 13` is true in JavaScript.)
        if (dobAge !== null && dobAge < MIN_AGE) {
          // PROVED when Google vouched for the address.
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
        // A row with friends, plans or messages is warned about once
        // (warnBeforeEvictingUsedAccount).
        if (existing && (await warnBeforeEvictingUsedAccount(res, existing, 'google', googleId, 'Google'))) return;
        if (existing && !(await releaseSquattedAddress(existing, req))) {
          // It verified itself just now, and nothing has been changed. A retry takes the claim
          // path.
          return res.status(409).json({ error: 'Something changed on this account. Try signing in again.' });
        }
        if (existing) forgetEvictionWarning('google', googleId, existing.id);
        // The provider name is UGC and was stored unscreened here.
        const googleName = safeOAuthDisplayName(name, email, 'Google');
        // Google already proved this address.
        result = await pool.query(
          `INSERT INTO users (email, name, oauth_provider, oauth_id, terms_accepted_at, date_of_birth, email_verified, verified_email)
           VALUES ($1, $2, 'google', $3, NOW(), $4, TRUE, $5)
           RETURNING *`,
          [email, googleName, googleId, googleDob, email]
        );
        user = result.rows[0];
        createdAccount = true;
        linkWaitlistConversion(user.email, user.id);
        // Once per identity (migration 076), by address and Google subject.
        await banTombstones().forfeitGraceIfReturning(user.id, {
          email, oauthProvider: 'google', oauthId: googleId,
        });
      }
    }

        if (!(await enforceDobOnLogin(user, req, res))) return;

    // Keyed off `claimedIdentity`, so no credential shape can take a claim and fail to keep it.
    if (claimedIdentity) identityClaimCommitted = true;
    // An access token never carries a nonce.
    if (req.body.credential) {
      spendOauthNonce(suppliedNonce);
    }

    // Access token plus refresh credential; see the signup response.
    const session = await issueSession(user);
    const { password: _, apple_refresh_token: _art, token_version: _tv, ...safeUser } = user;
    safeUser.sign_in_method = user.oauth_provider || 'password';
    res.json({ ...session, user: safeUser, ...(createdAccount ? { created: true } : {}) });
  } catch (err) {
    console.error('Google OAuth error:', err);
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
    if (claimedIdentity && !identityClaimCommitted) releaseOauthIdentityClaim(claimedIdentity);
  }
});

// Required for the App Store wherever Google sign-in is offered.
router.post('/apple/nonce', (req, res) => {
  res.json({ nonce: issueOauthNonce(), expiresInSeconds: OAUTH_NONCE_TTL_MS / 1000 });
});

// An identity token is accepted for either and never for anything else.
const APPLE_APP_AUDIENCE = process.env.APPLE_BUNDLE_ID || 'com.flockcorp.flock';
const APPLE_WEB_CLIENT_ID = process.env.APPLE_WEB_CLIENT_ID || 'com.flockcorp.flock.web';

router.post('/apple', [
  body('identityToken').notEmpty().withMessage('Apple identityToken is required')
    .isLength({ max: MAX_OAUTH_TOKEN }).withMessage("Apple sign-in didn't complete. Try again in a moment."),
  // Apple sends { givenName, familyName }, so this stays an object.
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
    if (rejectNonStringFields(req, res, ['identityToken', 'nonce', 'authorizationCode', 'date_of_birth'],
      "Apple sign-in didn't complete. Try again in a moment.")) return;

    if (rejectInvalid(req, res)) return;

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

    // The refresh token is stored with its client id, so account deletion revokes it as that client
    // (routes/users.js). NULL is the app.
    const tokenAudiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const fromAppleWeb = tokenAudiences.includes(APPLE_WEB_CLIENT_ID);
    const appleRefreshClientId = fromAppleWeb ? APPLE_WEB_CLIENT_ID : null;

    const appleId = payload.sub;
    const email = payload.email || null;
    // An absent claim is not a vouched address.
    const appleEmailVerified = payload.email_verified === true || payload.email_verified === 'true';

    if (!appleId) {
      return res.status(400).json({ error: 'Apple token missing user id' });
    }
    // A backstop: the token's signature is already verified.
    if (String(appleId).length > MAX_OAUTH_ID) {
      console.warn('[auth] refused Apple sign-in: provider identity is wider than users.oauth_id');
      return res.status(400).json({ error: "Apple sign-in didn't complete. Try again in a moment." });
    }

    // After jwt.verify, because the last character of an RS256 signature has 16 valid spellings, so
    // the raw string cannot be the key.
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

    // Held but not claimable, so the creation path has to release the address first.
    let existingByEmail = null;
    let claimExchanged = false;
    let claimRefreshToken = null;

    if (!user && email) {
      // Rows linked to another provider are never absorbed.
      existingByEmail = await findUserByEmail(email);
      if (existingByEmail) {
        // Only for an address Apple vouches the caller reads (SIGNS_IN_WITH).
        if (existingByEmail.oauth_provider === 'google' && appleEmailVerified) {
          return res.status(409).json({ error: SIGNS_IN_WITH.google, signInWith: 'google' });
        }
        if (existingByEmail.oauth_provider || !appleEmailVerified) {
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        // As in the Google branch: no handover of a banned row, and no lifting the ban.
        if (existingByEmail.is_banned) {
          console.warn(`[auth] refused Apple claim of BANNED account ${existingByEmail.id} (${maskAddress(email)})`);
          return res.status(403).json({
            error: 'An account with this email has been suspended. Contact support if you think that is a mistake.',
          });
        }
        // Same three-way decision as the Google branch.
        const decision = claimDecision(existingByEmail, email);
        if (decision === 'refuse') {
          console.warn(`[auth] refused Apple claim of account ${existingByEmail.id}: verified address does not match ${maskAddress(email)}`);
          return res.status(409).json({
            error: 'An account with this email already exists. Sign in the way you originally signed up.',
          });
        }
        if (decision === 'claim') {
          // Before the handover, as at the Google claim above.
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
          // Clearing the password alone would leave the squatter's payout handles.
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
          // The token_version bump never reaches an open socket.
          revokeUserSessions(req.app.get('io'), existingByEmail.id);
          console.warn(`[auth] Apple verified-email claim of password account ${existingByEmail.id} (${maskAddress(email)})`);
        }
        // 'evict' falls through; the address is released only after every remaining gate has
        // passed.
      }
    }

    // Set only on the creation path below.
    let createdNow = false;
    if (!user) {
      // New user — Apple may not give us name/email after the first sign-in.
      const givenName = fullName?.givenName ? stripHtml(String(fullName.givenName).trim()) : '';
      const familyName = fullName?.familyName ? stripHtml(String(fullName.familyName).trim()) : '';
      const composedName = [givenName, familyName].filter(Boolean).join(' ').trim();
      // FullName comes from the client and was stored unscreened.
      const fallbackName = safeOAuthDisplayName(
        composedName || (email ? email.split('@')[0] : ''),
        email,
        'Apple'
      );

      // The `finally` hands the identity token back.
      if (oauthIntent(req.body) === 'signin') {
        return res.status(409).json({ error: NO_ACCOUNT_YET.apple, noAccount: true, canCreate: true });
      }
      const appleDob = yearEndDob(suppliedDob(req.body.date_of_birth));
      const appleDobAge = appleDob ? ageFromDob(appleDob) : null;
      // A date either one sends is judged below exactly as before.
      const appSentNoDate = appleDob === null && isIOSAppRequest(req);
      if (appleDobAge === null && !appSentNoDate) {
        return res.status(403).json({
          error: 'No Flock account yet. Add the year you were born, then tap Continue with Apple again.',
          needsDob: true,
          dobGranularity: 'year',
        });
      }
      // Same under-13 refusal + retry lockout as the other two creation paths.
      if (appleDobAge !== null && appleDobAge < MIN_AGE) {
        // Only when Apple gave an address and vouched for it.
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
      // The address may be absent or rotated by the private relay; the sub is not.
      if (await banTombstones().rejectIfBannedIdentity(res, {
        email, oauthProvider: 'apple', oauthId: appleId,
      })) return;
      // As in the Google route (warnBeforeEvictingUsedAccount).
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
      // Every gate has passed; nothing above this line writes.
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
      // Once per identity (migration 076).
      await banTombstones().forfeitGraceIfReturning(user.id, {
        email, oauthProvider: 'apple', oauthId: appleId,
      });
    }

    // A new row already has its token, and the code cannot be exchanged twice.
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

    identityClaimCommitted = true;
    spendOauthNonce(suppliedNonce);

    // Access token plus refresh credential; see the signup response.
    const session = await issueSession(user);
    const { password: _, apple_refresh_token: _art, token_version: _tv, ...safeUser } = user;
    safeUser.sign_in_method = user.oauth_provider || 'password';
    res.json({ ...session, user: safeUser, ...(createdNow ? { created: true } : {}) });
  } catch (err) {
    console.error('Apple Sign In error:', err);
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
    if (claimedIdentity && !identityClaimCommitted) releaseOauthIdentityClaim(claimedIdentity);
  }
});

module.exports = router;

// routes/users.js uses these for its own uniqueness check.
module.exports.canonicalEmail = canonicalEmail;
module.exports.EMAIL_CANONICAL_SQL = EMAIL_CANONICAL_SQL;
// server.js's authLimiter skips these.
module.exports.isSignedInRoute = isSignedInRoute;
module.exports.SIGNED_IN_ROUTES = SIGNED_IN_ROUTES;
module.exports.SESSION_RENEWAL_ROUTES = SESSION_RENEWAL_ROUTES;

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
  claimOauthIdentity,
  releaseOauthIdentityClaim,
  clearOauthIdentityClaims: () => oauthTokensUsed.clear(),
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
  resetBucketKey,
  RESET_TTL_MINUTES,
  RESET_MIN_GAP_MS,
  RESET_MAX_PER_HOUR_EMAIL,
  RESET_MAX_PER_DAY_EMAIL,
  RESET_MAX_PER_HOUR_IP,
  RESET_NEUTRAL_MESSAGE,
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
  // The two class budgets that replaced the single ordering.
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

