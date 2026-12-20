const express = require('express');
const { canonicalAvatarUrl } = require('../services/avatarArt');
const { baseApiUrl } = require('../services/emailService');
// SECURITY-AUDIT-auth.md A5-1 (MEDIUM). This file was the half of the bcrypt
// swap that f9699d1 missed. routes/auth.js moved its login compare to the
// native library so the pure-JS key schedule stops running on the only thread;
// this file kept `bcryptjs` and kept running THREE compares and one hash on it
// — and one of those is repeatable at will, which the login compare is not.
//
// THE DOOR. PUT /api/users/profile clears the proof throttle on a CORRECT
// password (deliberately: a user who mistypes and then gets it right must not
// be held back), so a caller who owns an account and knows its password is
// never throttled by proofFailures and is bounded only by apiLimiter at
// 3000/15 min per IP, about 200/min. Measured by the audit: one `bcryptjs`
// compare is 43 ms and 8 concurrent compares are 341 ms of wall time with
// exactly ONE event-loop turn available inside it — 8.6 s of head-of-line
// blocking per minute per address. Seven addresses and one free account
// saturate the process. That is R4-A2's mechanism at an eighth of the address
// cost, because apiLimiter is 300x looser than authLimiter's 10/min.
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { body, param, query, validationResult } = require('express-validator');
const multer = require('multer');
const { stripImageMetadata } = require('../utils/imageMetadata');
const path = require('path');
const pool = require('../config/database');
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const { isDisposableEmail } = require('../utils/disposableEmail');
const {
  authenticate,
  authenticateAllowBanned,
  revokeUserSessions,
  signedInAt,
  currentTokenVersion,
  TOKEN_ALGORITHMS,
  UNVERIFIED_MESSAGE,
} = require('../middleware/auth');
const { issueSession } = require('../services/refreshTokens');
// stripHtml is no longer imported here: the one chain that called it is now
// freeText(), which applies it (and the trailing trim it was missing).
const { sanitizeArray } = require('../utils/sanitize');
const { rejectIfProfane, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { revokeAppleToken, isConfigured: appleAuthConfigured } = require('../services/appleAuth');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
const { isBlockedBetween, getInvisibleUserIds } = require('../utils/blocks');
// Deleting an account CASCADEs away every flock the account created, which is
// somebody else's plan for tonight. DELETE /api/flocks/:id has always told the
// members; this route never did. Same two helpers it uses, for the same reason
// its comments give: the members have to be captured before the delete and
// handed to the emit, and the people who are not in the app are exactly the
// ones who would otherwise turn up at the bar. See the fan-out in
// deleteAccount.
const { emitToFlockMembers, refreshLiveIdentity } = require('../sockets/handlers');
const { pushIfOffline, isPushConfigured, recipientZone } = require('../services/pushHelper');
// The profile streak counts the person's own calendar days.
const { validTimeZone } = require('../utils/venueZone');
// has one answer in this codebase and it is the sweep's.
const { graceHours: flockGraceHours } = require('../services/flockSweep');
// The plans that CASCADE away with the account keep what other people's open reports name
// in them, as every plan delete does.
const { PRESERVE_REPORTED_HOSTED_CONTENT_SQL, EVIDENCE_RETENTION_DAYS } = require('../utils/reportEvidence');
// The card answers a question about SOMEBODY ELSE by bare sequential id, which
// is the exact shape utils/probeBudget.js was written for. See cardProbeBudget.
const { createUserBudget } = require('../utils/probeBudget');
// Contact discovery. `phoneDiscoveryHash` is the ONLY thing written into
// users.phone_hash, and it is an HMAC over a canonical E.164 string under a
// namespace of its own — deliberately a different namespace from the ban
// tombstone digests below, so neither table's rows can be compared with the
// other's. See utils/phone.js.
const { phoneDiscoveryHash } = require('../utils/phone');
const { effectiveSettings, suggestableToSql } = require('../utils/invitesAndSuggestions');
const SUGGESTABLE_SQL = suggestableToSql('u', '$1');
const { customerIdFor: stripeCustomerIdFor, closeCustomer: closeStripeCustomer, holdCheckoutLock } = require('../services/proBilling');
const { closeVenueCustomer, venueCheckoutKey } = require('../services/venueBilling');
// Held as a module object so a test can replace opsAlert after this loads.
const opsAlertModule = require('../services/opsAlert');

const router = express.Router();
const SALT_ROUNDS = 10;

// users.id is SERIAL (INT4). Same ceiling, same reason as routes/flocks.js:
// an unbounded isInt() lets "9999999999" reach the query and come back a 500
// ("integer out of range") instead of a clean 400.
const INT4_MAX = 2147483647;

// DELETE /api/users/me is defined FIRST, with its own ban-tolerant auth, and is
// the only route in the app that runs without the ban check. See deleteAccount
// at the bottom of this file and the comment on makeAuthenticate in
// middleware/auth.js — this replaces a URL-regex carve-out that any DELETE
// request could satisfy with a crafted query string.
router.delete('/me', authenticateAllowBanned, deleteAccount);

router.use(authenticate);

// user_settings table lives in migrations/003 — route-owned DDL raced the
// migration runner on fresh deployments (see REVIEW-ROUND5).

// Magic bytes for image validation.
const IMAGE_SIGNATURES = {
  jpeg: [Buffer.from([0xFF, 0xD8, 0xFF])],
  png:  [Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])],
  gif:  [
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]),  // GIF, version 87a
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),  // GIF, version 89a
  ],
  // 'RIFF' alone is a container header, not an image one: WAV and AVI open the
  // same four bytes. The 'WEBP' form type at offset 8 is what makes it an image.
  webp: [Buffer.from([0x52, 0x49, 0x46, 0x46])], // RIFF header
};

// Returns the format the BYTES say this is, or null.
function detectImageFormat(buf) {
  try {
    for (const [format, sigs] of Object.entries(IMAGE_SIGNATURES)) {
      for (const sig of sigs) {
        if (!buf.subarray(0, sig.length).equals(sig)) continue;
        if (format === 'webp' && buf.toString('latin1', 8, 12) !== 'WEBP') continue;
        return format;
      }
    }
    return null;
  } catch {
    return null;
  }
}

const DETECTED_MIME = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

// multer's other ceilings default to Infinity: `fields`, `parts` and `files` are
// all unbounded unless they are named. `fileSize` therefore bounded the FILE at
// 5 MB and bounded the REQUEST at nothing at all: a single multipart body of
// ordinary text fields (`name=a&name=a&...`, no file part at all) is accumulated
// into `req.body` by multer's own field handler, one allocation per field, until
// the client stops sending. That is a gigabyte of heap on a Railway container
// with a few hundred megabytes of it, from one connection, and the billed-image
// limiter in server.js cannot help: it refuses REQUESTS, and this is one
// request. The dyno OOMs and every user is offline while it restarts.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB max
    files: 1,
    parts: 2,
    fields: 1,
    fieldSize: 4 * 1024,
    fieldNameSize: 100,
    headerPairs: 100,
  },
  fileFilter: (req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|webp/;
    const extOk = allowed.test(path.extname(file.originalname).toLowerCase());
    const mimeOk = allowed.test(file.mimetype);
    if (extOk && mimeOk) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPEG, PNG, GIF, WebP) are allowed'));
    }
  },
});

// The avatar ceiling, and the number the user is told Cap the STORED data URL, not just
// the raw upload.
const MAX_AVATAR_DATA_URL_BYTES = 600 * 1024;

// routes/stories.js runs the identical convention.
//
// What was wrong is that the conversion lived in someone's head: two literals,
// no arithmetic between them, so neither could be moved safely and neither a
// reader nor a test could tell whether they still agreed. It is written down
// now, and it is written down INCLUDING THE PREFIX, which is the part that
// bites here. Base64 is 4 bytes out for every 3 in, so the naive inverse of
// 600 KB is exactly 450 KB — and a 450 KB photo encodes to exactly 614,400
// bytes, which is the ceiling to the byte, so `data:image/jpeg;base64,` on the
// front pushes it over and the advertised number would be one a user cannot
// actually use. Taking the prefix off first, then rounding the photo size DOWN
// to a round number, leaves the slack the sentence promises.
const DATA_URL_PREFIX_BYTES = 'data:image/jpeg;base64,'.length; // the longest of the four
const advertisedPhotoKb = (ceilingBytes) =>
  Math.floor(Math.floor((ceilingBytes - DATA_URL_PREFIX_BYTES) / 4) * 3 / 1024 / 50) * 50;

const ADVERTISED_AVATAR_KB = advertisedPhotoKb(MAX_AVATAR_DATA_URL_BYTES);
const AVATAR_TOO_LARGE_MESSAGE =
  `That photo is too large to use as a profile picture. Please pick a smaller photo (under about ${ADVERTISED_AVATAR_KB} KB).`;

// GET /api/users/profile - Get current user's full profile
router.get('/profile', async (req, res) => {
  try {
    const result = await pool.query(
      // phone_discoverable is here because the client cannot render an honest
      // toggle for it otherwise, and a settings switch that does not show its
      // real state is worse than no switch. phone_hash is NOT here and must
      // never be: it is a matching key, the row's owner has no use for it, and
      // the fewer places it is copied to the better.
      `SELECT id, email, name, phone, phone_discoverable, interests, role, profile_image_url, bio, venmo_username, cashapp_cashtag, zelle_identifier, is_premium, created_at, updated_at
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Include flock count
    const flockCount = await pool.query(
      "SELECT COUNT(*) FROM flock_members WHERE user_id = $1 AND status = 'accepted'",
      [req.user.id]
    );

    const profile = result.rows[0];
    profile.flock_count = parseInt(flockCount.rows[0].count);

    res.json({ user: profile });
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ error: 'Failed to get profile' });
  }
});

// GET /:id/card answers "is there a user behind this id, and what are they
// called?" — the same question routes/friends.js already meters with
// friendProbeBudget, and it answers it with MORE than the friend probe leaked
// (name, avatar and the free-text bio). It shipped with no probe budget, so the
// only ceiling in front of it was the router-wide apiLimiter: 3,000 requests
// per 15 minutes PER IP, i.e. ~288,000 sequential ids a day, and rotating IPs
// multiplies that while the account stays the same.
const cardProbeBudget = createUserBudget({ name: 'card-probe', hourly: 120, daily: 400 });

// The budget above closed `GET /:id/card`. It did not close the CLASS, because
// `GET /search` answers the same question — "who is behind this identity, and
// what are they called?" — and answers it more efficiently, since it does not
// require guessing an id. Everything else about that route was already right
// (LIKE metacharacters escaped, `q` capped at users.name's width, blocked pairs
// mutually invisible, caller excluded, no email in the projection) and none of
// it is a ceiling. Iterating `q` over two-character substrings is 676 requests,
// well inside one 15-minute apiLimiter window, and each 200 returns up to 20
// {id, name, avatar}. For any realistic user base that is the whole table.
const searchProbeBudget = createUserBudget({ name: 'search-probe', hourly: 90, daily: 300 });

// GET /api/users/:id/card - Mini profile card for any user: id, name, avatar, bio.
router.get('/:id/card',
  param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const targetId = parseInt(req.params.id, 10);

      // Charged on every probe at somebody else, hit or miss. Charging only on
      // hits would leave the misses free and unbounded, and "the free answers
      // are the misses" is the enumeration signal itself (routes/friends.js
      // makes the same call for the same reason).
      const withinBudget = targetId === req.user.id || cardProbeBudget.allow(req.user.id);

      // Queried even when the budget is spent, so the exhausted path does the same one
      // lookup a genuine miss does and cannot be separated from it by response time.
      const result = await pool.query(
        'SELECT id, name, profile_image_url, bio, is_banned FROM users WHERE id = $1',
        [targetId]
      );
      // Banned reads as deleted: a banned account's content is withdrawn everywhere else,
      // and its card must not be the one surface that still vouches for it.
      if (!withinBudget || result.rows.length === 0 || result.rows[0].is_banned) {
        return res.status(404).json({ error: 'User not found' });
      }

      // Mutual invisibility (utils/blocks.js): if either side blocked the other, neither
      // can pull the other's card.
      if (await isBlockedBetween(req.user.id, targetId)) {
        return res.status(404).json({ error: 'User not found' });
      }

      const u = result.rows[0];
      res.json({ id: u.id, name: u.name, profile_image_url: u.profile_image_url, bio: u.bio });
    } catch (err) {
      console.error('Get user card error:', err);
      res.status(500).json({ error: 'Failed to get user' });
    }
  }
);

// Mirrors express-validator's normalizeEmail() defaults, for COMPARISON only.
function normalizedAddress(addr) {
  if (typeof addr !== 'string') return '';
  const at = addr.lastIndexOf('@');
  if (at < 1) return addr.toLowerCase();
  let local = addr.slice(0, at).toLowerCase();
  let domain = addr.slice(at + 1).toLowerCase();
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.split('+')[0].replace(/\./g, '');
  return `${local}@${domain}`;
}

// WHETHER PUT /profile IS MOVING THE ACCOUNT, asked in the sanitizer's own alphabet.
const validator = require('validator');

function sanitizedAddress(addr) {
  if (typeof addr !== 'string') return '';
  const trimmed = addr.trim();
  const out = trimmed ? validator.normalizeEmail(trimmed) : false;
  return typeof out === 'string' ? out : trimmed.toLowerCase();
}

// requirement: banned accounts can still sign in (the ban is enforced by
// middleware/auth.js on API calls, not by the sign-in routes), so a banned user
// can always obtain the proof and finish deleting.
const REAUTH_WINDOW_MS = 5 * 60 * 1000;

function tokenIssuedAtMs(req) {
  const header = req?.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  // Split exactly the way middleware/auth.js does.
  const token = header.split(' ')[1];
  if (!token) return null;
  try {
    // Re-verified, not just decoded: this must never accept an unsigned or tampered
    // `iat`.
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: TOKEN_ALGORITHMS || ['HS256'],
    });
    const at = signedInAt(decoded);
    return at === null ? null : at * 1000;
  } catch {
    return null;
  }
}

function hasFreshSession(req, now = Date.now()) {
  const issuedAt = tokenIssuedAtMs(req);
  if (issuedAt === null) return false;
  // A token minted "in the future" is clock skew between the signer and this
  // process, not an attack (the signer is this same app), so it counts as fresh.
  return now - issuedAt <= REAUTH_WINDOW_MS;
}

// Asking for a password creates a place to GUESS a password. Nothing else in
// this file counted attempts, and the API limiter is 300 requests / 15 min PER
// IP, which is not a limit at all for someone with a stolen token and a handful
// of cloud addresses: they could sit on DELETE /api/users/me and brute force
// the account password (8 characters, one uppercase, one digit), which is worth
// far more than the account itself because people reuse it. Each guess also
// costs the server a full bcrypt round, so an unbounded guesser is a CPU drain
// on top. routes/auth.js does exactly this for /login; this is the
// same primitive for the two proofs in this file.
const ATTEMPT_MAX_KEYS = 20000;
// Evict down to 90%, not to the ceiling. Stopping exactly at the ceiling makes
// a map held AT the ceiling sort itself on every single record(), which is a
// CPU lever the caller controls. Same low-water rule and the same number as
// routes/auth.js evictLoginFailures, routes/publicCrowd.js and
// utils/probeBudget.js.
const ATTEMPT_LOW_WATER = Math.floor(ATTEMPT_MAX_KEYS * 0.9);

// A control that gets WEAKER the harder it is pushed does not get to stay in the tree on
// the strength of an argument about how many accounts exist.
function evictAttempts(hits, now) {
  for (const [k, v] of hits) if (now >= v.expiresAt) hits.delete(k);
  if (hits.size <= ATTEMPT_MAX_KEYS) return;
  const byConsumption = [...hits.entries()].sort((a, b) => a[1].count - b[1].count);
  for (const [k] of byConsumption) {
    if (hits.size <= ATTEMPT_LOW_WATER) break;
    hits.delete(k);
  }
}

function attemptLimiter({ limit, windowMs }) {
  const hits = new Map();
  return {
    lockedFor(key, now = Date.now()) {
      const entry = hits.get(key);
      if (!entry) return 0;
      if (now >= entry.expiresAt) { hits.delete(key); return 0; }
      return entry.count >= limit ? entry.expiresAt - now : 0;
    },
    record(key, now = Date.now()) {
      // Bounded: a caller cycling keys must not grow this without limit — and
      // must never be able to EMPTY it.
      if (hits.size > ATTEMPT_MAX_KEYS) evictAttempts(hits, now);
      const entry = hits.get(key);
      if (!entry || now >= entry.expiresAt) {
        hits.set(key, { count: 1, expiresAt: now + windowMs });
        return;
      }
      entry.count += 1;
    },
    // Per-KEY, not wholesale: this deletes the caller's own entry and nothing else.
    forgive(key) {
      const entry = hits.get(key);
      if (!entry) return;
      if (entry.count <= 1) hits.delete(key);
      else entry.count -= 1;
    },
    clear(key) { hits.delete(key); },
    // Tests only. Production code must never reset a throttle wholesale.
    clearAll() { hits.clear(); },
    size() { return hits.size; },
  };
}

// Wrong current-password / deletion-password proofs.
const proofFailures = attemptLimiter({ limit: 5, windowMs: 15 * 60 * 1000 });
// The refusal, with the real window in it. lockedFor() has always returned the
// milliseconds left, and the three routes that call this threw them away for
// "a few minutes" against a window of fifteen. That is the advice
// utils/retryAfter.js exists to stop: the person came back at three, was
// refused again, and read that as the feature being broken. /login already
// says it this way, and the client renders the sentence as sent.
function tooManyProofs(res, lockedMs, extra = {}) {
  return res.status(429).json({
    ...refusalBody(res, lockedMs, `Too many incorrect passwords. You can try again ${waitPhrase(lockedMs)}.`),
    ...extra,
  });
}

// Phone-number CHANGE attempts, successful ones included. The uniqueness check
// added below answers "is this number registered here?", which is an
// enumeration oracle that would otherwise run at the API limiter's 300 per 15
// minutes and bypass the contact-sync budget POST /api/friends/find-by-phone is
// metered by. Nobody changes their number five times an hour.
const phoneChangeAttempts = attemptLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });

// The phone branch got this treatment and the email branch beside it did not,
// even though the email uniqueness check answers the strictly more valuable
// question: "does an account exist at this address?" That is the same oracle
// POST /api/auth/signup answers, and signup is behind the 10/min auth limiter
// precisely because of it — while PUT /api/users/profile sits behind the general
// API limiter at 3000/15min, roughly 200/min. So the profile form was a ~20x
// cheaper way to enumerate Flock's user base by address than the endpoint that
// was rate limited for exactly that reason, and the "already in use" 400 and the
// 200 are both answers.
const emailChangeAttempts = attemptLimiter({ limit: 10, windowMs: 60 * 60 * 1000 });
const TOO_MANY_EMAIL_CHANGES_MESSAGE =
  'You have changed your email address several times already. Try again later.';

// A banned user is allowed to delete their own account (Apple 5.1.1(v)), and
// before this nothing survived that deletion, so the ban was reversible by the
// banned person: delete, sign up again on the same email, get a clean row.
const BAN_TOMBSTONE_RETENTION_DAYS = 365;

// Dedicated env var if set, JWT_SECRET otherwise (always present — the server cannot mint
// a token without it).
function identityPepper() {
  return process.env.BAN_TOMBSTONE_SECRET || process.env.JWT_SECRET || '';
}

// `kind` is inside the HMAC input so an email digest can never be compared
// against, or collide with, a phone digest.
function identityDigest(kind, value) {
  const key = identityPepper();
  if (!key || !value) return null;
  return crypto.createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
}

//   tombstone  the last 10 digits, 7 or more. Looser is CORRECT here. This
//              answers "is the person creating this account the banned person
//              who left", and the banned person is actively trying to look
//              different: a country code added, a leading 1 dropped, a number
//              stored in a shape `toE164` would decline. A tombstone that only
//              matched perfectly formed numbers would be evaded by retyping.
function canonicalPhone(phone) {
  if (typeof phone !== 'string' && typeof phone !== 'number') return '';
  const digits = String(phone).replace(/\D/g, '').slice(-10);
  return digits.length >= 7 ? digits : '';
}

function identityDigests({ email, phone, oauthProvider, oauthId } = {}) {
  const canonicalMail = typeof email === 'string' ? normalizedAddress(email.trim()) : '';
  const canonicalNumber = canonicalPhone(phone);
  const oauthKey = oauthProvider && oauthId
    ? `${String(oauthProvider).toLowerCase()}:${String(oauthId)}`
    : '';
  return {
    emailHash: canonicalMail ? identityDigest('email', canonicalMail) : null,
    phoneHash: canonicalNumber ? identityDigest('phone', canonicalNumber) : null,
    oauthHash: oauthKey ? identityDigest('oauth', oauthKey) : null,
  };
}

// The signup-side lookup. Exported for routes/auth.js, which owns every account
// creation path (password signup, Google, Apple).
async function isIdentityBanned(identity) {
  try {
    const { emailHash, phoneHash, oauthHash } = identityDigests(identity || {});
    if (!emailHash && !phoneHash && !oauthHash) return false;
    const result = await pool.query(
      `SELECT 1 FROM banned_identities
        WHERE expires_at > NOW()
          AND (($1::text IS NOT NULL AND email_hash = $1)
            OR ($2::text IS NOT NULL AND phone_hash = $2)
            OR ($3::text IS NOT NULL AND oauth_hash = $3))
        LIMIT 1`,
      [emailHash, phoneHash, oauthHash]
    );
    maybePurgeExpired();
    return result.rows.length > 0;
  } catch (err) {
    console.error('[ban-tombstone] lookup failed, allowing signup:', err.message);
    return false;
  }
}

// social@flockcorp.com is the address the app actually sends from
// (services/emailService.js). Inventing a support@ that nobody reads would be
// worse than saying nothing, and this is the only route a false positive (a
// recycled phone number) has back to a human.
const BANNED_IDENTITY_MESSAGE =
  'This account cannot be created. If you believe this is a mistake, contact social@flockcorp.com.';

// Mirrors rejectIfProfane(res, name) in utils/moderation.js: returns true when
// it has already sent the response, so the caller writes one line.
async function rejectIfBannedIdentity(res, identity) {
  if (!(await isIdentityBanned(identity))) return false;
  console.warn(`[ban-tombstone] blocked signup for a tombstoned identity at ${new Date().toISOString()}`);
  res.status(403).json({ error: BANNED_IDENTITY_MESSAGE });
  return true;
}

// Written inside the account-deletion transaction (see deleteAccount) so the tombstone
// and the row's disappearance are the same atomic event.
async function recordBannedIdentity(client, user) {
  // A grandfathered row (verified before migration 011) carries email_verified
  // TRUE with a NULL verified_email; claimDecision() in routes/auth.js trusts
  // exactly that state, so this mirrors it — a null recorded address on a
  // verified row means "trust the address it holds". The attack this closes is
  // an UNVERIFIED squat, which has email_verified === false and never reaches
  // here.
  //
  // the first cut of this fix required verified_email to
  // MATCH the current email and tombstoned user.email. That branded the address
  // the row HOLDS, and it only did so when the row also still held the address
  // it had PROVED — so an account that moved off its proven address before the
  // ban landed shed the tombstone entirely. Deleting it recorded nothing about
  // an email, and the banned person signed up again on the original address with
  // a clean row. (The ban blocks PUT /profile, so the move has to happen before
  // the ban; that narrows the window, it does not close it.)
  const provenAddress = user.verified_email
    || (user.email_verified === true ? user.email : null);
  const { emailHash, phoneHash, oauthHash } = identityDigests({
    email: provenAddress || undefined,
    phone: user.phone,
    oauthProvider: user.oauth_provider,
    oauthId: user.oauth_id,
  });
  if (!emailHash && !phoneHash && !oauthHash) {
    // No usable identifier (no pepper configured, or an Apple relay row with nothing but
    // a placeholder address).
    console.warn('[ban-tombstone] no usable identifier for the deleted banned account, nothing recorded');
    return false;
  }
  await client.query(
    `INSERT INTO banned_identities (email_hash, phone_hash, oauth_hash, banned_at, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + ($5::int * INTERVAL '1 day'))`,
    [emailHash, phoneHash, oauthHash, user.banned_at || null, BAN_TOMBSTONE_RETENTION_DAYS]
  );
  return true;
}

// Best-effort and outside any transaction: it must never be able to fail an account
// deletion.
async function purgeExpiredBannedIdentities() {
  try {
    const result = await pool.query('DELETE FROM banned_identities WHERE expires_at <= NOW()');
    return result.rowCount || 0;
  } catch (err) {
    console.error('[ban-tombstone] purge failed:', err.message);
    return 0;
  }
}

// There is no scheduler in this app, and hanging retention off "a banned
// account happened to be deleted" would mean a quiet year leaves expired rows
// on disk indefinitely. Signups are the one thing that reliably happens, so the
// lookup triggers the purge — at most once an hour per process, fire and
// forget, so it can never add latency to a signup or fail one.
const PURGE_INTERVAL_MS = 60 * 60 * 1000;
let lastPurgeAt = 0;

function maybePurgeExpired(now = Date.now()) {
  if (now - lastPurgeAt < PURGE_INTERVAL_MS) return false;
  lastPurgeAt = now;
  purgeExpiredBannedIdentities().catch(() => {});
  return true;
}

// The unmetered first week is once per identity (migration 076) services/entitlements.js
// gives a verified account younger than seven days the limits Pro has.
const GRACE_IDENTITY_RETENTION_DAYS = 365;

function graceDigests({ email, oauthProvider, oauthId } = {}) {
  const canonicalMail = typeof email === 'string' ? normalizedAddress(email.trim()) : '';
  // Apple's no-email placeholder (.invalid) proves nothing about a mailbox and
  // is derived from the Apple subject anyway, which the oauth digest covers.
  const mail = canonicalMail && !/\.invalid$/i.test(canonicalMail) ? canonicalMail : '';
  const oauthKey = oauthProvider && oauthId
    ? `${String(oauthProvider).toLowerCase()}:${String(oauthId)}`
    : '';
  return {
    emailHash: mail ? identityDigest('grace-email', mail) : null,
    oauthHash: oauthKey ? identityDigest('grace-oauth', oauthKey) : null,
  };
}

const GRACE_SPENT_INSERT_SQL = `INSERT INTO grace_spent_identities (email_hash, oauth_hash, expires_at)
       VALUES ($1::text, $2::text, NOW() + make_interval(days => $3::int))`;

// The address a row PROVED (verified_email, or a grandfathered verified row's
// email), never one it merely holds. Same rule, and the same order, as
// recordBannedIdentity above.
function provenAddressOf(user) {
  if (!user) return null;
  return user.verified_email || (user.email_verified === true ? user.email : null);
}

// Called after the deletion has COMMITTED, and best-effort: a failure here
// costs one free week to somebody who comes back, which must never be able to
// stand in the way of an account deletion (Apple 5.1.1(v)). The address used is
// the one the account PROVED, never the one it merely holds, for the same
// poison-pill reason recordBannedIdentity spells out: a squatter who registered
// a stranger's mailbox must not be able to leave a mark on it.
async function recordGraceSpentIdentity(user) {
  try {
    if (!user) return false;
    const provenAddress = provenAddressOf(user);
    const { emailHash, oauthHash } = graceDigests({
      email: provenAddress || undefined,
      oauthProvider: user.oauth_provider,
      oauthId: user.oauth_id,
    });
    if (!emailHash && !oauthHash) return false;
    await pool.query(GRACE_SPENT_INSERT_SQL, [emailHash, oauthHash, GRACE_IDENTITY_RETENTION_DAYS]);
    return true;
  } catch (err) {
    console.error('[grace] could not record the identity of a deleted account; a re-signup on it would get another first week:', err.message);
    return false;
  }
}

async function forfeitGraceIfReturning(userId, identity) {
  try {
    const { emailHash, oauthHash } = graceDigests(identity || {});
    if (!emailHash && !oauthHash) return false;
    const r = await pool.query(
      `UPDATE users SET grace_forfeited = TRUE
        WHERE id = $1::int
          AND EXISTS (SELECT 1 FROM grace_spent_identities
                       WHERE expires_at > NOW()
                         AND (($2::text IS NOT NULL AND email_hash = $2::text)
                           OR ($3::text IS NOT NULL AND oauth_hash = $3::text)))`,
      [userId, emailHash, oauthHash]
    );
    maybePurgeExpiredGrace();
    return Boolean(r && r.rowCount > 0);
  } catch (err) {
    console.error('[grace] returning-identity check failed; the new account keeps its first week:', err.message);
    return false;
  }
}

async function purgeExpiredGraceIdentities() {
  try {
    const result = await pool.query('DELETE FROM grace_spent_identities WHERE expires_at <= NOW()');
    return result.rowCount || 0;
  } catch (err) {
    console.error('[grace] purge failed:', err.message);
    return 0;
  }
}

// Hung off signups like the ban purge above, at most once an hour per process,
// fire and forget.
let lastGracePurgeAt = 0;
function maybePurgeExpiredGrace(now = Date.now()) {
  if (now - lastGracePurgeAt < PURGE_INTERVAL_MS) return false;
  lastGracePurgeAt = now;
  purgeExpiredGraceIdentities().catch(() => {});
  return true;
}

//                     https://api.flockcorp.com/api/avatars/<style>/svg?seed=<seed>.
//
//                     Deliberately generous for exactly that reason: routes/
//                     auth.js has never had a maximum, so a longer password may
//                     already exist and must still be typeable.
//   MAX_INTERESTS     interests is TEXT[], which has no width at all, so both of
//                     these come from the picker. The interests screen in
//                     frontend/src/App.js offers 12 suggestions on top of 3
//                     defaults, so 15 chips are reachable without typing a
//                     single character. 30 is double that, which covers somebody
//                     who types their own and never removes any.
const MAX_NAME = 255;
const MAX_EMAIL = 255;
const MAX_PHONE = 20;
const MAX_SEARCH_QUERY = 255;
const MAX_AVATAR_URL = 255;
const MAX_PASSWORD = 1024;
const MAX_INTERESTS = 30;
const MAX_INTEREST_LEN = 40;
// users.bio is TEXT (migration 026), so the column has no width of its own and this
// ceiling is the whole bound.
const MAX_BIO = 200;

// interests is TEXT[] and node-pg will serialize whatever it is handed into it,
// so the contents have to be checked and not merely the fact that an array
// arrived. Before this, the chain was `isArray()` and nothing else, and
// sanitizeArray (utils/sanitize.js) bounds nothing either — it strips markup per
// element and drops non-scalars, which is a content rule, not a size one. So the
// array length AND each element's length were both decided by server.js.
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

// PUT /api/users/profile - Update current user's profile (requires current password)
router.put('/profile',
  [
    // `scalarOnly` at the HEAD of this chain, not in the handler loop below
    //. That loop catches an array, because an array survives the
    // chain intact — but `trim()` stringifies an OBJECT, so `{"name": {}}` had
    // already become the string "[object Object]" by the time the loop saw it,
    // passed as a perfectly good string, and was stored in users.name. Shape has
    // to be settled before the first sanitizer, not after the last one.
    freeText(body('name').optional({ nullable: true }), 'name')
      .isLength({ min: 1, max: MAX_NAME }).withMessage(`Name must be 1-${MAX_NAME} characters`),
    // Same treatment as name: shape -> trim -> stripHtml -> trim, then the ceiling.
    freeText(body('bio').optional({ nullable: true }), 'bio')
      .isLength({ max: MAX_BIO }).withMessage(`Bio must be ${MAX_BIO} characters or fewer`),
    // normalizeEmail() matches signup and login (routes/auth.js), so
    // `v.ictim@gmail.com` cannot be stored as a distinct row that shadows
    // `victim@gmail.com` in the LOWER(email) lookups those paths use.
    body('email').optional({ nullable: true })
      .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
      .isEmail().withMessage('Valid email required')
      .normalizeEmail()
      .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long'),
      // The disposable-domain rule is applied in the handler, once the stored address is
      // known: it is a rule about MOVING to such an address, not about naming one.
    body('phone').optional({ nullable: true, checkFalsy: true }).trim()
      .isMobilePhone().withMessage('Invalid phone number')
      .isLength({ max: MAX_PHONE }).withMessage('Phone number is too long'),
    interestsRule,
    // Optional at the validator layer: OAuth accounts have no password, and a notEmpty()
    // here 400'd their profile edits before the OAuth-aware handler below could run.
    body('current_password').optional({ nullable: true }).isString()
      .isLength({ max: MAX_PASSWORD }).withMessage('Password is too long'),
    body('new_password').optional({ nullable: true })
      .isLength({ min: 8 }).withMessage('New password must be at least 8 characters')
      .isLength({ max: MAX_PASSWORD }).withMessage('New password is too long')
      .matches(/[A-Z]/).withMessage('Password must contain at least one uppercase letter')
      .matches(/[0-9]/).withMessage('Password must contain at least one number'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { name, email, phone, interests, bio, current_password, new_password } = req.body;

      // ARRAY-SHAPED FIELDS WALK PAST express-validator. Given
      // `{"phone": ["+12025550122"]}` the chain runs per ELEMENT, every element
      // passes isMobilePhone, and req.body.phone is STILL AN ARRAY afterwards —
      // sanitizers write back element by element and never collapse it. It then
      // goes to pg as an array parameter for a text column, which stores the
      // literal `{"+12025550122"}`: a value that is not a phone number, is
      // still matched digit-for-digit by find-by-phone, and can overflow
      // VARCHAR(20) into a 500. The same shape hits name, email and the two
      // password fields (bcrypt throws on a non-string, which is another 500).
      for (const [field, value] of Object.entries({ name, email, phone, bio, current_password, new_password })) {
        if (value !== undefined && value !== null && typeof value !== 'string') {
          return res.status(400).json({ error: `Invalid ${field.replace('_', ' ')}` });
        }
      }

      // UGC text filter on display name (Apple 1.2).
      if (name && rejectIfProfane(res, name)) return;

      // Same UGC screen for the bio, on the stripped string (freeText already
      // ran), for the same Apple 1.2 reason as the name above.
      if (bio && rejectIfProfane(res, bio)) return;

      // interests is UGC that somebody other than its author reads: routes/
      // admin.js renders it into the moderation queue's profile evidence
      // (ARRAY_TO_STRING(u.interests, ', ')), which is the surface a moderator
      // decides a ban on. sanitizeArray already stripped its markup; nothing
      // screened it.
      let safeInterests = null;
      if (interests) {
        safeInterests = sanitizeArray(interests).map((v) => String(v).trim());
        for (const interest of safeInterests) {
          // Blank only AFTER stripping, i.e. an interest made entirely of markup.
          if (interest === '') {
            return res.status(400).json({ error: 'An interest cannot be blank' });
          }
          if (rejectIfProfane(res, interest)) return;
        }
      }

      // Fetch current user with password
      const userResult = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = userResult.rows[0];

      // The sign-in check (middleware/auth.js) read the account a moment ago and this is
      // a second read.
      if (currentTokenVersion(user) !== currentTokenVersion(req.user)) {
        return res.status(401).json({ error: 'Session expired, please sign in again' });
      }

      if (user.password) {
        // bounded. See proofFailures above — this is a password
        // guessing surface for anyone holding a token, and it counted nothing.
        const lockedMs = proofFailures.lockedFor(user.id);
        if (lockedMs > 0) return tooManyProofs(res, lockedMs);
        const validPassword = await bcrypt.compare(
          typeof current_password === 'string' ? current_password : '',
          user.password
        );
        if (!validPassword) {
          proofFailures.record(user.id);
          // reauthRequired: the client treats any other 401 on a signed-in request as a
          // dead session, cleared it, and said "Your session expired".
          return res.status(401).json({ error: 'Current password is incorrect', reauthRequired: 'password' });
        }
        proofFailures.clear(user.id);
      } else if (new_password) {
        return res.status(400).json({ error: 'This account signs in with Google or Apple and has no password.' });
      }

      // Check email uniqueness if changing email
      const changingEmail = Boolean(email) && String(email).trim() !== sanitizedAddress(user.email);
      if (changingEmail) {
        // The same block all three account-creation paths in routes/auth.js
        // apply. Without it a throwaway address that signup refused was one
        // profile save away: create the account on an address you keep, then
        // move it to the disposable one here. Applied only to a CHANGE
        // (audit, 2026-09-05): the form sends the current
        // address on every save, so a rule at the validator refused every
        // name, bio and phone edit on an account whose domain joined the list
        // after it signed up, and there was no address such a person could
        // type to get their own account back.
        if (isDisposableEmail(email)) {
          return res.status(400).json({ error: 'Temporary email addresses cannot be used. Use an address you keep.' });
        }
        // PERMANENT EMAIL SQUAT. Nothing here ever verified that the
        // caller owns the address they are moving to, and an OAuth row needs no
        // password to reach this handler at all. So: sign in with your own
        // Google account, set email = victim@gmail.com, and the victim can
        // never join Flock — Google 409s, Apple 409s, password signup says
        // "already registered". The round-8 claim logic in routes/auth.js
        // deliberately refuses to claim a row that already carries an
        // oauth_provider, so that squat is the exact case it cannot break, and
        // no admin route exists to undo it.
        if (user.oauth_provider) {
          return res.status(400).json({
            error: 'This account signs in with Google or Apple, so its email is managed by that provider and cannot be changed here.',
          });
        }
        // An OAuth row is refused outright just above.
        if (!user.password && !hasFreshSession(req)) {
          return res.status(401).json({
            error: 'For your security, sign in again before changing your email address.',
            reauthRequired: 'reauth',
          });
        }

        if (emailChangeAttempts.lockedFor(req.user.id) > 0) {
          return res.status(429).json({ error: TOO_MANY_EMAIL_CHANGES_MESSAGE });
        }
        emailChangeAttempts.record(req.user.id);

        // SHADOW ACCOUNT. This was a plain LOWER() match
        // while every lookup in routes/auth.js compares in the CANONICAL
        // alphabet, and the two sides of that comparison are written in
        // different ones: the submitted address has been through
        // normalizeEmail() (Gmail dots and +subaddresses stripped) while an
        // OAuth row stores the provider's address verbatim, dots and all. So a
        // victim signed in with Google as `john.doe@gmail.com`, an attacker
        // moved their own row onto `johndoe@gmail.com`, LOWER() saw no clash,
        // the users.email UNIQUE index saw a different string, and two rows
        // owned one mailbox. That is precisely the hole canonicalEmail() was
        // written for; this route was the one door still open to it.
        const { canonicalEmail, EMAIL_CANONICAL_SQL } = require('./auth');
        const emailCheck = await pool.query(
          `SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id != $2
              OR ${EMAIL_CANONICAL_SQL} = $3 AND id != $2`,
          [email, req.user.id, canonicalEmail(email)]
        );
        if (emailCheck.rows.length > 0) {
          return res.status(400).json({ error: 'Email is already in use' });
        }

        // the same gap MEDIUM 3 closed for phone, left open
        // for email. banned_identities.email_hash is consulted on the three
        // ACCOUNT CREATION paths in routes/auth.js and nowhere else, so a banned
        // user who deleted their account could sign up on a throwaway address
        // (allowed — nothing about it is tombstoned) and then MOVE that fresh row
        // onto their tombstoned address here, which is the address their friends,
        // their invites and their reputation are attached to. Every other gate on
        // this branch waves it through: the address is free (the banned row was
        // deleted), the row has no oauth_provider, and the current-password proof
        // is their own. Consult the tombstone where the address is actually
        // claimed, not only where a row is created.
        //
        // Placed AFTER the uniqueness check on purpose. It adds no oracle that
        // does not already exist — POST /api/auth/signup answers "is this address
        // tombstoned?" with a 403 for free — and putting it last keeps the
        // cheapest answer on this route the one it already gave.
        if (await rejectIfBannedIdentity(res, { email })) return;
      }

      // POST /api/friends/find-by-phone resolves contact-sync lookups against
      // it, so whoever holds a number receives the friend requests meant for
      // it. Nothing here verified ownership (no SMS verification exists yet)
      // and nothing even checked the number was free, so an attacker could type
      // a victim's number into their own profile and start collecting the
      // victim's contact-sync hits. Two guards, in the order they matter:
      const clearPhone = req.body.phone === null && Boolean(user.phone);
      const changingPhone = Boolean(phone) && canonicalPhone(phone) !== canonicalPhone(user.phone);
      if (changingPhone) {
        // HIGH 2 (re-audit): "unverified accounts cannot accumulate" is the
        // whole point of email verification, but the UNVERIFIED_DENY backstop in
        // middleware/auth.js lists the payment, friends and flock routes and NOT
        // PUT /api/users/profile, and nothing mounts requireVerified here (the
        // deny list fails open for unlisted routes). Signup deliberately no
        // longer accepts a phone precisely to stop a squatter claiming a
        // victim's number, but this route reopened that hole: an unverified
        // account could PUT { phone: "<victim's number>" }, the uniqueness check
        // only blocks already-registered numbers, so an unregistered victim
        // number succeeds and contact-sync discovery then resolves it to the
        // attacker. Gate the phone change (only) on verification; the name edits
        // on this route stay open to unverified accounts, which is why this is a
        // branch-level check and not a coarse requireVerified on the route.
        if (user.email_verified === false || req.user.email_verified === false) {
          return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
        }

        if (!user.password && !hasFreshSession(req)) {
          return res.status(401).json({
            error: 'For your security, sign in again before changing your phone number.',
            reauthRequired: 'reauth',
          });
        }

        // The 409 below is an existence oracle for "is this number registered
        // with Flock", and it must not be a cheaper one than contact sync,
        // which POST /api/friends/find-by-phone meters for exactly that reason.
        if (phoneChangeAttempts.lockedFor(req.user.id) > 0) {
          return res.status(429).json({ error: 'You have changed your phone number several times already. Try again later.' });
        }
        phoneChangeAttempts.record(req.user.id);

        // MEDIUM 3 (re-audit): banned_identities.phone_hash is WRITTEN on the
        // deletion of a banned account but was never READ anywhere — every
        // rejectIfBannedIdentity call in routes/auth.js passes only email and
        // oauth identifiers, and the phone-set path never consulted the
        // tombstone. So a banned user could re-attach the same number under a
        // fresh email and regain contact-sync discovery. Consult it here, where
        // a phone is actually set, after the verification and re-auth gates so
        // the check runs against a number this account can genuinely hold, and
        // after metering so it is not a cheaper "is this number banned?" oracle.
        if (await rejectIfBannedIdentity(res, { phone })) return;

        const digits = canonicalPhone(phone);
        if (digits) {
          const phoneCheck = await pool.query(
            `SELECT id FROM users
              WHERE id != $1 AND phone IS NOT NULL
                AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = $2
              LIMIT 1`,
            [req.user.id, digits]
          );
          if (phoneCheck.rows.length > 0) {
            return res.status(409).json({ error: 'That phone number is already linked to another Flock account.' });
          }
        }
      }

      // Hash new password if provided
      let hashedPassword = null;
      if (new_password) {
        hashedPassword = await bcrypt.hash(new_password, SALT_ROUNDS);
      }

      // sign up, verify your own mailbox, then move the row onto victim@gmail
      // and stop. claimDecision() in routes/auth.js compares verified_email
      // against the provider's address, sees a row that proved a DIFFERENT
      // mailbox, and returns 'refuse' — so the victim's Google sign-in 409s,
      // their Apple sign-in 409s and password signup says "already registered",
      // for ever, with no admin route to undo it. Refusing to hand the row over
      // was the right call; leaving it holding the address was not.
      //
      // Un-verified, the same row decides as 'evict': the address's real owner
      // signs in with a provider-verified token, takes the address back, and the
      // squatter keeps their own data under a tombstone. It also stops a
      // moved-onto address being tombstoned on deletion (recordBannedIdentity
      // reads exactly these two columns) and puts the row back inside the
      // round-16 accumulation gate until it proves the NEW address.
      //
      // users.phone_hash is what POST /api/friends/find-by-phone matches on, so
      // leaving it behind on a number change would keep an opted-in user
      // findable by the number they just gave up (which may already belong to a
      // stranger) and unfindable by the one they actually hold. $8 is a marker
      // that is non-null only on a real change, so an untouched form rewrites
      // neither column, and it is a CASE over that marker for the same reason
      // the email pair above is: the columns move with the field and only with
      // the field.
      const nextPhoneHash = changingPhone ? phoneDiscoveryHash(phone) : null;
      // The session version is named too ($13).
      const runProfileUpdate = (db) => db.query(
        `UPDATE users
         SET name = COALESCE($1, name),
             email = COALESCE($2, email),
             email_verified = CASE WHEN $2::text IS NULL THEN email_verified ELSE FALSE END,
             verified_email = CASE WHEN $2::text IS NULL THEN verified_email ELSE NULL END,
             phone = COALESCE($3, phone),
             interests = COALESCE($4, interests),
             password = COALESCE($5, password),
             token_version = token_version + CASE WHEN $5::text IS NULL THEN 0 ELSE 1 END,
             bio = COALESCE($7, bio),
             phone_hash = CASE WHEN $8::text IS NULL THEN phone_hash ELSE $9::text END,
             phone_discoverable = COALESCE($10, phone_discoverable),
             updated_at = NOW()
         WHERE id = $6
           AND oauth_provider IS NOT DISTINCT FROM $11::text
           AND password IS NOT DISTINCT FROM $12::text
           AND token_version IS NOT DISTINCT FROM $13::int
         RETURNING id, email, name, phone, phone_discoverable, interests, role, profile_image_url, bio, email_verified, token_version, created_at, updated_at`,
        // Only write the email column on a real change, so an unchanged form never
        // silently rewrites a stored address into its normalized form.
        [
          name || null, changingEmail ? email : null, phone || null, safeInterests,
          hashedPassword, req.user.id, bio ?? null,
          changingPhone ? 'phone-changed' : null,
          changingPhone ? nextPhoneHash : null,
          changingPhone ? Boolean(user.phone_discoverable) && Boolean(nextPhoneHash) : null,
          user.oauth_provider ?? null,
          user.password ?? null,
          user.token_version ?? null,
        ]
      );

      // THE PROVED ADDRESS IS SPENT WHEN THE ACCOUNT MOVES OFF IT (migration
      // 076). The move above sets email_verified FALSE and verified_email NULL,
      // and recordGraceSpentIdentity, which runs when an account is deleted,
      // digests only the address a row still proves. So: sign up, confirm the
      // address, take the unmetered first week, move the account to any other
      // address, delete it, and sign up on the first address again. Nothing
      // recorded it, and the week came back every time. The digest of the
      // address being given up is written in the same transaction as the move,
      // so the account can never hold an unproved address while the one it
      // proved goes unrecorded. Only a proved address is recorded, for the
      // poison-pill reason recordBannedIdentity gives, so an unverified row
      // moving off an address it only typed leaves no mark on its real owner,
      // and every other edit takes the one-statement path exactly as before.
      const vacated = changingEmail ? provenAddressOf(user) : null;
      const vacatedGraceHash = vacated ? graceDigests({ email: vacated }).emailHash : null;
      let result;
      if (vacatedGraceHash) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          result = await runProfileUpdate(client);
          if (result.rows.length === 0) {
            // The address did not move, so nothing was given up.
            await client.query('ROLLBACK');
          } else {
            await client.query(GRACE_SPENT_INSERT_SQL, [vacatedGraceHash, null, GRACE_IDENTITY_RETENTION_DAYS]);
            await client.query('COMMIT');
          }
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
      } else {
        result = await runProfileUpdate(pool);
      }
      if (result.rows.length === 0) {
        console.warn(`[users] profile save for account ${req.user.id} not written: its sign-in or sessions changed while the save was in flight`);
        return res.status(409).json({ error: 'Your account changed while this was saving. Try again.' });
      }

      // An explicit null clears the number, its digest and the discovery switch together.
      if (clearPhone) {
        await pool.query(
          'UPDATE users SET phone = NULL, phone_hash = NULL, phone_discoverable = FALSE, updated_at = NOW() WHERE id = $1',
          [req.user.id]
        );
        result.rows[0].phone = null;
        result.rows[0].phone_discoverable = false;
      }

      if (hashedPassword) {
        revokeUserSessions(req.app.get('io'), req.user.id);
        // And retire any outstanding reset link.
        pool.query('DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL', [req.user.id])
          .catch((e) => console.error(`[users] reset link retirement failed for user ${req.user.id}:`, e.message));
      }

      // Handing back only the access token signed this device out a day later with
      // nothing able to renew it.
      if (name && !hashedPassword) {
        refreshLiveIdentity(req.app.get('io'), req.user.id, { name: result.rows[0].name });
      }

      const replacement = hashedPassword ? await issueSession(result.rows[0]) : null;
      const { token_version: _tv, ...safeUser } = result.rows[0];
      res.json({
        user: safeUser,
        ...(replacement || {}),
        // The address moved, so the row is unverified again and the round-16
        // gate is back on. Say so, or the next payment/friend/flock call is an
        // unexplained 403. POST /api/auth/resend-verification mails the link for
        // the new address.
        ...(changingEmail ? { emailVerificationRequired: true } : {}),
      });
    } catch (err) {
      console.error('Update profile error:', err);
      if (err.code === '23505') {
        return res.status(400).json({ error: 'Email is already in use' });
      }
      res.status(500).json({ error: 'Failed to update profile' });
    }
  }
);

// The consent switch behind POST /api/friends/find-by-phone. Two reasons this
// is its own route rather than another field on PUT /api/users/profile:
//
//   2. Turning this ON is the moment users.phone_hash is written, and turning
//      it OFF is the moment it is erased. Keeping that in one small statement
//      is what makes "the database holds a phone digest only for people who
//      asked to be findable by phone" a fact you can read rather than a claim.
router.put('/phone-discovery',
  scalarOnly(body('enabled'), 'enabled').isBoolean().withMessage('enabled must be true or false'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      // isBoolean() accepts the strings 'true'/'false' as well as the literals,
      // so normalise rather than trusting the type that arrived.
      const enabled = req.body.enabled === true || req.body.enabled === 'true';

      const current = await pool.query('SELECT phone FROM users WHERE id = $1', [req.user.id]);
      if (current.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const phone = current.rows[0].phone;

      if (!enabled) {
        // OFF erases the digest as well as clearing the flag.
        await pool.query(
          'UPDATE users SET phone_discoverable = FALSE, phone_hash = NULL, phone_discoverable_at = NULL, updated_at = NOW() WHERE id = $1',
          [req.user.id]
        );
        return res.json({ phone_discoverable: false, phone_on_file: Boolean(phone) });
      }

      // ON needs a number that resolves to one whole E.164 string.
      const hash = phoneDiscoveryHash(phone);
      if (!hash) {
        return res.status(400).json({
          error: phone
            ? 'Your number needs its area code, or a + and country code. Fix it in Edit profile, then turn this on.'
            : 'Add your phone number to your profile before turning this on.',
          phone_discoverable: false,
          phone_on_file: Boolean(phone),
        });
      }

      await pool.query(
        `UPDATE users
            SET phone_discoverable = TRUE, phone_hash = $2, phone_discoverable_at = NOW(), updated_at = NOW()
          WHERE id = $1`,
        [req.user.id, hash]
      );
      res.json({ phone_discoverable: true, phone_on_file: true });
    } catch (err) {
      console.error('Phone discovery toggle error:', err);
      res.status(500).json({ error: 'Failed to update phone discovery' });
    }
  }
);

// GET / PUT /api/users/me/analytics - "Share usage analytics" The app asks no analytics
// question on screen.
router.get('/me/analytics', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT analytics_opt_out FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ optOut: result.rows[0].analytics_opt_out === true });
  } catch (err) {
    console.error('Get analytics setting error:', err);
    res.status(500).json({ error: 'Failed to read the analytics setting' });
  }
});

router.put('/me/analytics',
  scalarOnly(body('optOut'), 'optOut')
    .custom((value) => typeof value === 'boolean')
    .withMessage('optOut must be true or false'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const result = await pool.query(
        `UPDATE users
            SET analytics_opt_out = $2::boolean, updated_at = NOW()
          WHERE id = $1
          RETURNING analytics_opt_out`,
        [req.user.id, req.body.optOut]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      res.json({ optOut: result.rows[0].analytics_opt_out === true });
    } catch (err) {
      console.error('Update analytics setting error:', err);
      res.status(500).json({ error: 'Failed to update the analytics setting' });
    }
  }
);

// invitesFrom 'friends': only an accepted friend can add this account to a plan.
router.get('/me/privacy', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT invites_friends_only, show_in_suggestions, date_of_birth FROM users WHERE id = $1',
      [req.user.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json(effectiveSettings(result.rows[0]));
  } catch (err) {
    console.error('Get privacy settings error:', err);
    res.status(500).json({ error: 'Failed to read these settings' });
  }
});

// Strictly typed for the reason /me/analytics gives: only the exact words and a JSON true
// or false are accepted, so what is stored is what the switch showed.
router.put('/me/privacy',
  scalarOnly(body('invitesFrom').optional(), 'invitesFrom')
    .isIn(['everyone', 'friends'])
    .withMessage("invitesFrom must be 'everyone' or 'friends'"),
  scalarOnly(body('showInSuggestions').optional(), 'showInSuggestions')
    .custom((value) => typeof value === 'boolean')
    .withMessage('showInSuggestions must be true or false'),
  body()
    .custom((value) => !!value && typeof value === 'object'
      && (value.invitesFrom !== undefined || value.showInSuggestions !== undefined))
    .withMessage('Nothing to change'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      // NULL keeps the stored value (COALESCE), so a field that was not sent
      // is not written.
      const friendsOnly = req.body.invitesFrom === undefined ? null : req.body.invitesFrom === 'friends';
      const suggested = req.body.showInSuggestions === undefined ? null : req.body.showInSuggestions;
      const result = await pool.query(
        `UPDATE users
            SET invites_friends_only = COALESCE($2::boolean, invites_friends_only),
                show_in_suggestions = COALESCE($3::boolean, show_in_suggestions),
                updated_at = NOW()
          WHERE id = $1
          RETURNING invites_friends_only, show_in_suggestions, date_of_birth`,
        [req.user.id, friendsOnly, suggested]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      res.json(effectiveSettings(result.rows[0]));
    } catch (err) {
      console.error('Update privacy settings error:', err);
      res.status(500).json({ error: 'Failed to update these settings' });
    }
  }
);

// GET /api/users/stats - Get user's real stats (friends, XP, streak)
router.get('/stats', async (req, res) => {
  try {
    const userId = req.user.id;

    const zone = validTimeZone(req.query.tz)
      || validTimeZone(await recipientZone(userId))
      || 'UTC';
    // Node's ICU and Postgres ship separate copies of the zone table, so a name one
    // accepts can in principle be one the other has never heard of.
    const activityDays = (tz) => pool.query(
      `SELECT DISTINCT
              to_char(((ts AT TIME ZONE 'UTC') AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS d,
              to_char((NOW() AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS today
         FROM (
        SELECT created_at AS ts FROM messages WHERE sender_id = $1
        UNION ALL
        SELECT created_at FROM direct_messages WHERE sender_id = $1
        UNION ALL
        SELECT joined_at FROM flock_members WHERE user_id = $1 AND status = 'accepted'
      ) AS activity ORDER BY d DESC LIMIT 60`,
      [userId, tz]
    );

    // Awaiting them one at a time therefore bought nothing and charged the profile screen
    // seven sequential Postgres round trips, stacked end to end.
    const [
      friendResult,
      flockResult,
      flockMsgResult,
      dmMsgResult,
      createdResult,
      activityResult,
      reliabilityResult,
    ] = await Promise.all([
      // Friend count
      pool.query(
        `SELECT COUNT(*) FROM friendships WHERE (requester_id = $1 OR addressee_id = $1) AND status = 'accepted'`,
        [userId]
      ),
      // Flock count
      pool.query(
        `SELECT COUNT(*) FROM flock_members WHERE user_id = $1 AND status = 'accepted'`,
        [userId]
      ),
      // Messages sent (flock + DM)
      pool.query(
        `SELECT COUNT(*) FROM messages WHERE sender_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*) FROM direct_messages WHERE sender_id = $1`,
        [userId]
      ),
      // Flocks created
      pool.query(
        `SELECT COUNT(*) FROM flocks WHERE creator_id = $1`,
        [userId]
      ),
      // The consecutive-day walk over them is below.
      activityDays(zone).catch((err) => {
        if (zone !== 'UTC' && err && err.code === '22023') return activityDays('UTC');
        throw err;
      }),
      // Reliability score
      pool.query(
        'SELECT reliability_score, total_plans_joined, total_plans_attended FROM users WHERE id = $1',
        [userId]
      ),
    ]);

    const friendCount = parseInt(friendResult.rows[0].count);
    const flockCount = parseInt(flockResult.rows[0].count);
    const messageCount = parseInt(flockMsgResult.rows[0].count) + parseInt(dmMsgResult.rows[0].count);
    const flocksCreated = parseInt(createdResult.rows[0].count);

    // Calculate XP: 50 per flock created, 20 per flock joined, 5 per message, 10 per friend
    const xp = (flocksCreated * 50) + (Math.max(0, flockCount - flocksCreated) * 20) + (messageCount * 5) + (friendCount * 10);
    const level = Math.floor(xp / 100) + 1;

    // Streak: count consecutive days with activity (messages or flock joins) going back
    // from today.
    let streak = 0;
    if (activityResult.rows.length > 0) {
      const dayNumber = (ymd) => {
        const [y, m, d] = String(ymd).split('-').map(Number);
        return Date.UTC(y, m - 1, d) / 86400000;
      };
      const days = new Set(activityResult.rows.map(r => dayNumber(r.d)));
      // Check if today or yesterday has activity, then count back
      let checkDay = dayNumber(activityResult.rows[0].today);
      if (!days.has(checkDay)) {
        checkDay -= 1; // allow yesterday as start
      }
      while (days.has(checkDay)) {
        streak++;
        checkDay -= 1;
      }
    }

    // Reliability score, read in the batch above.
    const rel = reliabilityResult.rows[0] || {};

    res.json({
      friendCount, flockCount, flocksCreated, messageCount, xp, level, streak,
      reliabilityScore: rel.reliability_score ? parseFloat(rel.reliability_score) : null,
      totalPlansJoined: rel.total_plans_joined || 0,
      totalPlansAttended: rel.total_plans_attended || 0,
    });
  } catch (err) {
    console.error('Get user stats error:', err);
    res.status(500).json({ error: 'Failed to get stats' });
  }
});

// GET /api/users/search?q= - Search users by name only (no email exposure)
router.get('/search',
  // `?q[]=a&q[]=b` is an array to express and satisfies isLength by coercion.
  scalarOnly(query('q'), 'search query').trim()
    .isLength({ min: 1 }).withMessage('Search query is required')
    .isLength({ max: MAX_SEARCH_QUERY }).withMessage('Search query is too long'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      // Normalise before charging, because a term that cannot match is not a probe and
      // should not cost the caller a unit or the database a scan.
      const term = String(req.query.q).normalize('NFKC').replace(/\s+/g, ' ').trim();
      // Only reachable when normalisation emptied a string the validator had
      // already accepted. Same body as "nobody matched", which is what it is.
      if (!term) return res.json({ users: [] });

      // Charged per request, hit or miss, BEFORE the query — and unlike /card this route
      // returns early rather than querying anyway.
      if (!searchProbeBudget.allow(req.user.id)) {
        return res.json({ users: [] });
      }

      // ILIKE wildcards have to be escaped, not interpolated.
      const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`);
      const searchTerm = `%${escaped}%`;
      const prefixTerm = `${escaped}%`;

      // Banned accounts are withheld for the reason find-by-phone states in its
      // own header: a banned account is not somebody to hand anyone. The ban was
      // enforced at the door, on sign-in, and nowhere on the surfaces that hand
      // one account to another, so a removed account kept being offered by name
      // with a face next to it. A friend request to it is accepted and then
      // waits forever against an account that can never sign in again. On a
      // product whose floor is 13, that is the ban failing to reach the one
      // place a stranger reaches a child.
      //
      // This was `LIMIT 20` with no ORDER BY, so the twenty rows were whatever
      // the sequential scan happened to reach first, which is physical row
      // order and therefore roughly signup order. Typing a friend's EXACT name
      // could return twenty other people and not them: "ann" matched Anna,
      // Joanna, Roseanne and Ann, and Ann is the one the person was looking
      // for. On a search box whose whole job is "find the person I already
      // know", that is the failure that matters.
      const result = await pool.query(
        //   grep -rn "profile_image_url) > 12000" backend
        // It answers in friends.js, flocks.js, messages.js, availability.js
        // and moderation.js, and sockets/handlers.js enforces the same ceiling
        // in JS. An oversized
        // avatar comes back NULL, which the consumers already handle --
        // AddFriends.js and NewDmModal.js both draw the first letter of the name
        // when the url is absent.
        `SELECT id, name, CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS profile_image_url
         FROM users
         WHERE name ILIKE $1 AND id != $2
           AND COALESCE(is_banned, FALSE) = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $2 AND b.blocked_id = users.id)
                OR (b.blocker_id = users.id AND b.blocked_id = $2)
           )
         ORDER BY
           CASE
             WHEN lower(name) = lower($3) THEN 0
             WHEN name ILIKE $4 THEN 1
             ELSE 2
           END,
           length(name),
           name ASC,
           id ASC
         LIMIT 20`,
        [searchTerm, req.user.id, term, prefixTerm]
      );

      res.json({ users: result.rows });
    } catch (err) {
      console.error('Search users error:', err);
      res.status(500).json({ error: 'Failed to search users' });
    }
  }
);

// GET /api/users/suggested - Get suggested users (flock mates, ordered by shared flock
// count)
router.get('/suggested', async (req, res) => {
  try {
    const result = await pool.query(
      // AND THE BLOB IS NO LONGER A GROUPING KEY. This was
      // `GROUP BY u.id, u.name, u.profile_image_url`, which made Postgres hash
      // or sort the whole 600 KB data URL as part of the group key for every
      // candidate row -- work inside the database that trimming the response
      // would not have removed. `users.id` is the primary key, so every other
      // u column is functionally dependent on it and Postgres allows them in
      // the select list and the ORDER BY when the group is the key alone. Same
      // groups, same rows, same order; the image is carried along instead of
      // being sorted on.
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, COUNT(fm2.flock_id) AS shared_flocks
       FROM flock_members fm1
       JOIN flock_members fm2 ON fm2.flock_id = fm1.flock_id AND fm2.user_id != fm1.user_id AND fm2.status = 'accepted'
       JOIN users u ON u.id = fm2.user_id
       WHERE fm1.user_id = $1 AND fm1.status = 'accepted'
         AND COALESCE(u.is_banned, FALSE) = FALSE
         AND ${SUGGESTABLE_SQL}
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = $1)
         )
       GROUP BY u.id
       ORDER BY shared_flocks DESC, u.name ASC
       LIMIT 10`,
      [req.user.id]
    );
    res.json({ users: result.rows });
  } catch (err) {
    console.error('Suggested users error:', err);
    res.status(500).json({ error: 'Failed to get suggested users' });
  }
});

// POST /api/users/upload-image - Upload profile image
router.post('/upload-image', (req, res) => {
  upload.single('image')(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File too large. Maximum size is 5 MB.' });
      }
      console.error('[Upload] Error:', err.message);
      return res.status(400).json({ error: 'Upload failed. Please try a different image.' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    // Verify file content matches an actual image (magic bytes)
    const format = detectImageFormat(req.file.buffer);
    if (!format) {
      return res.status(400).json({ error: 'File is not a valid image' });
    }

    // Strip EXIF/XMP/IPTC before anything else touches these bytes.
    const imageBytes = stripImageMetadata(req.file.buffer);

    try {
      // Convert to base64 data URL and store in DB (survives Railway redeploys).
      const detectedMime = DETECTED_MIME[format];
      if (!detectedMime) {
        console.error(`[Upload] no MIME mapped for detected format "${format}"`);
        return res.status(400).json({ error: 'That image format is not supported.' });
      }
      const dataUrl = `data:${detectedMime};base64,${imageBytes.toString('base64')}`;

      // See MAX_AVATAR_DATA_URL_BYTES above for the ceiling and for how the number this
      // refusal quotes is derived from it.
      if (Buffer.byteLength(dataUrl) > MAX_AVATAR_DATA_URL_BYTES) {
        return res.status(400).json({ error: AVATAR_TOO_LARGE_MESSAGE });
      }

      // Image moderation (A2b) — synchronous + FAIL-CLOSED.
      const verdict = await moderateImage(dataUrl, { userId: req.user.id });
      if (!verdict.allowed) {
        return res.status(400).json({ error: imageRejectionMessage(verdict), moderation: verdict.reason });
      }

      await pool.query(
        'UPDATE users SET profile_image_url = $1, updated_at = NOW() WHERE id = $2',
        [dataUrl, req.user.id]
      );
      refreshLiveIdentity(req.app.get('io'), req.user.id, { profile_image_url: dataUrl });

      res.json({ profile_image_url: dataUrl });
    } catch (dbErr) {
      console.error('Upload image error:', dbErr);
      res.status(500).json({ error: 'Failed to save image' });
    }
  });
});

// PUT /api/users/profile-image - Save a drawn avatar's URL (services/avatarArt.js)
// TAKING A PHOTO DOWN (settings audit, 2026-09-05). The upload above and the
// avatar save below were the only writers of profile_image_url, and both set
// a value, so a person who had uploaded their face could not remove it
// without putting a cartoon in its place. NULL is what a new account has and
// every reader already renders the initial in that case.
router.delete('/profile-image', async (req, res) => {
  try {
    await pool.query(
      'UPDATE users SET profile_image_url = NULL, updated_at = NOW() WHERE id = $1',
      [req.user.id]
    );
    refreshLiveIdentity(req.app.get('io'), req.user.id, { profile_image_url: null });
    res.json({ profile_image_url: null });
  } catch (err) {
    console.error('Remove profile image error:', err);
    res.status(500).json({ error: 'Failed to remove photo' });
  }
});

router.put('/profile-image',
  [
    // A 500 on the one route in this file that writes the avatar every roster, message
    // row and push renders.
    scalarOnly(body('url'), 'URL').trim()
      .isLength({ max: MAX_AVATAR_URL }).withMessage('Avatar URL is too long')
      // http as well as https: a local build names its API over plain http.
      .isURL({ protocols: ['https', 'http'], require_protocol: true, require_tld: false }).withMessage('Valid URL required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      // Only a drawn avatar, stored in its one form: our own link.
      const url = canonicalAvatarUrl(req.body.url, baseApiUrl());
      if (!url) {
        return res.status(400).json({ error: 'Avatar URL must be from a trusted provider' });
      }

      await pool.query(
        'UPDATE users SET profile_image_url = $1, updated_at = NOW() WHERE id = $2',
        [url, req.user.id]
      );
      refreshLiveIdentity(req.app.get('io'), req.user.id, { profile_image_url: url });

      res.json({ profile_image_url: url });
    } catch (err) {
      console.error('Save avatar URL error:', err);
      res.status(500).json({ error: 'Failed to save avatar' });
    }
  }
);

// PUT /api/users/venmo-username — Update Venmo username
router.put('/venmo-username',
  [
    scalarOnly(body('venmo_username').optional({ nullable: true }), 'Venmo username')
      .trim().isLength({ max: 50 }).withMessage('Venmo username too long')
      .matches(/^[a-zA-Z0-9_-]*$/).withMessage('Venmo username can only contain letters, numbers, hyphens, and underscores'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { venmo_username } = req.body;
      // Strip leading @ if provided
      const clean = venmo_username ? venmo_username.replace(/^@/, '') : null;

      await pool.query(
        'UPDATE users SET venmo_username = $1, updated_at = NOW() WHERE id = $2',
        [clean, req.user.id]
      );

      res.json({ venmo_username: clean });
    } catch (err) {
      console.error('Update venmo username error:', err);
      res.status(500).json({ error: 'Failed to update Venmo username' });
    }
  }
);

// PUT /api/users/payment-methods — Update all payment method handles
router.put('/payment-methods',
  [
    // Same guard as PUT /venmo-username above, on all three handles.
    scalarOnly(body('venmo_username').optional({ nullable: true }), 'Venmo username')
      .trim().isLength({ max: 50 })
      .withMessage('Venmo username too long')
      .matches(/^[a-zA-Z0-9_-]*$/).withMessage('Venmo username can only contain letters, numbers, hyphens, and underscores'),
    scalarOnly(body('cashapp_cashtag').optional({ nullable: true }), 'Cash App cashtag')
      .trim().isLength({ max: 50 })
      .withMessage('Cash App cashtag too long')
      .matches(/^[a-zA-Z0-9_]*$/).withMessage('Cashtag can only contain letters, numbers, and underscores'),
    // zelle_identifier is the only one of the three that is FREE TEXT — the other
    // two are constrained to [a-zA-Z0-9_-] by the rules above, so neither can
    // carry markup — and routes/billing.js hands it to OTHER flock members:
    // `Open your banking app and send $X to ${payer.zelle_identifier} via Zelle`
    // is rendered on their bill-split screen. So it is UGC on somebody else's
    // screen, and it went through no strip and no screen. freeText strips the
    // markup; the wordlist runs in the handler, on the stripped string.
    freeText(body('zelle_identifier').optional({ nullable: true }), 'Zelle identifier')
      .isLength({ max: 255 })
      .withMessage('Zelle identifier too long')
      // A real Zelle identifier is an email address or a US phone number, and
      // this string is rendered on OTHER members' bill screens ("send $X to
      // <this> via Zelle" in routes/billing.js) — so a link stored here is a
      // phishing line delivered under the app's own voice. freeText already
      // stripped markup; this refuses the link shapes that survive stripping:
      // a scheme, a www. prefix, or any path separator. Deliberately a
      // NEGATIVE rule rather than an email-or-phone shape check, so no odd but
      // harmless identifier someone already stored becomes unsaveable.
      .custom((v) => {
        if (typeof v === 'string' && /[\/\\]|www\.|https?:/i.test(v)) {
          throw new Error('A Zelle identifier is an email address or phone number, not a link.');
        }
        return true;
      }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { venmo_username, cashapp_cashtag, zelle_identifier } = req.body;

      // See the note on the zelle_identifier rule above: this string is rendered
      // to other flock members by routes/billing.js. Screened AFTER freeText has
      // stripped it, so the wordlist reads the string that will be stored rather
      // than one with tags sitting between its letters. venmo_username and
      // cashapp_cashtag are not screened: their character class already rules out
      // markup, and they are handles a bank or Venmo assigned, which we cannot
      // ask the user to change.
      if (zelle_identifier && rejectIfProfane(res, zelle_identifier)) return;

      // Clean inputs — strip leading @ for venmo, $ for cashapp
      const cleanVenmo = venmo_username !== undefined
        ? (venmo_username ? venmo_username.replace(/^@/, '') : null)
        : undefined;
      const cleanCashapp = cashapp_cashtag !== undefined
        ? (cashapp_cashtag ? cashapp_cashtag.replace(/^\$/, '') : null)
        : undefined;
      const cleanZelle = zelle_identifier !== undefined
        ? (zelle_identifier || null)
        : undefined;

      // Build dynamic SET clause — only update fields that were sent
      const sets = [];
      const values = [];
      let paramIdx = 1;

      if (cleanVenmo !== undefined) {
        sets.push(`venmo_username = $${paramIdx++}`);
        values.push(cleanVenmo);
      }
      if (cleanCashapp !== undefined) {
        sets.push(`cashapp_cashtag = $${paramIdx++}`);
        values.push(cleanCashapp);
      }
      if (cleanZelle !== undefined) {
        sets.push(`zelle_identifier = $${paramIdx++}`);
        values.push(cleanZelle);
      }

      if (sets.length === 0) {
        return res.status(400).json({ error: 'No pay-back handles provided' });
      }

      sets.push('updated_at = NOW()');
      values.push(req.user.id);

      await pool.query(
        `UPDATE users SET ${sets.join(', ')} WHERE id = $${paramIdx}`,
        values
      );

      res.json({
        venmo_username: cleanVenmo !== undefined ? cleanVenmo : undefined,
        cashapp_cashtag: cleanCashapp !== undefined ? cleanCashapp : undefined,
        zelle_identifier: cleanZelle !== undefined ? cleanZelle : undefined,
      });
    } catch (err) {
      console.error('Update payment methods error:', err);
      res.status(500).json({ error: 'Failed to save pay-back handles' });
    }
  }
);

// GET /api/users/settings - Fetch user's synced app settings
router.get('/settings', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT settings FROM user_settings WHERE user_id = $1',
      [req.user.id]
    );
    res.json({ settings: result.rows[0]?.settings || {} });
  } catch (err) {
    console.error('Get user settings error:', err);
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// PATCH /api/users/settings - Merge partial settings into stored JSONB
const MAX_SETTINGS_STORED = 16384;
// That width, measured in SQL (the merge happens in the statement, below).
const settingsWidthSql = (expr) => `(length((${expr})::text) - (
         SELECT COALESCE(SUM(CASE jsonb_typeof(v)
                  WHEN 'object' THEN GREATEST(2 * (SELECT count(*) FROM jsonb_object_keys(v)) - 1, 0)
                  WHEN 'array' THEN GREATEST(jsonb_array_length(v) - 1, 0)
                  ELSE 0 END), 0)
           FROM jsonb_path_query(${expr}, 'strict $.**') AS v))`;
router.patch('/settings', async (req, res) => {
  try {
    const partial = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (JSON.stringify(partial).length > 8192) {
      return res.status(400).json({ error: 'Settings payload too large' });
    }
    // An upsert merges against the row as it stands when the statement takes its lock, so
    // overlapping saves each land.
    const result = await pool.query(
      `INSERT INTO user_settings (user_id, settings, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET settings = user_settings.settings || EXCLUDED.settings,
           updated_at = NOW()
       WHERE ${settingsWidthSql('user_settings.settings || EXCLUDED.settings')} <= $3
       RETURNING settings`,
      [req.user.id, JSON.stringify(partial), MAX_SETTINGS_STORED]
    );
    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Settings storage limit reached' });
    }
    res.json({ settings: result.rows[0].settings });
  } catch (err) {
    console.error('Update user settings error:', err);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// Both laws grant a user a copy of their data in a "structured, commonly used
// and machine-readable format"; JSON is the canonical answer. Scope follows the
// EDPB reading of Art. 20: data the user PROVIDED (profile, interests, calendar,
// messages, budget amounts, trusted contacts, reports, settings) plus data
// OBSERVED about their use (check-ins, availability pulses, membership
// history). DERIVED data — reliability internals beyond what the app already
// shows them, ML predictions, moderation state — is not required and is not
// included.
//
//     The copy kept of a reported message after its plan is deleted
//     (content_report_evidence, migration 110) is left out on purpose, even
//     though the caller wrote it: a copy exists only because a report about
//     that message was open when the plan went, so finding it in the file
//     would tell the author they had been reported before a moderator had
//     judged it, which the report flow keeps from them everywhere else. The
//     privacy policy names it as an exception, and EXPORT_REPORT_COPY_NOTE
//     says so in every file, the same words for every account.
//
//   * budget_submissions: the caller's own row only. The group ceiling and
//     everyone else's amounts stay behind the same >=3-submission privacy
//     threshold routes/budget.js enforces; this route never reads them.
//
// PROOF AND METERING, same shape as deleteAccount: an export is the single most
// valuable read in the API to someone holding a stolen 24h token, so a bearer
// token alone is not enough. Password accounts retype their password (sent in
// the X-Export-Password header — a GET cannot carry a body from a browser, and
// a query parameter would land in access logs); OAuth accounts need a session
// minted in the last REAUTH_WINDOW_MS. Wrong guesses land in the same
// proofFailures budget the deletion and profile proofs share, so this route
// adds no new password-guessing capacity. Proof runs BEFORE metering (a token
// thief must not burn the owner's quota), then exportRequests caps proven
// exports per account — nobody ports their data out five times an hour, and the
// cap bounds both the DB cost and how fast a fresh account-takeover can drain
// data before the owner notices.
//
// `exportMyData` is in services/api.js and sends the proof as an
// `x-export-password` header; the control is "Get a copy of my data" on the
// You tab (screens/ProfileSettings.js), and services/dataExport.js hands the
// file over by share sheet, download or clipboard, saying which happened.
const EXPORT_MESSAGE_ROW_CAP = 5000; // messages, direct_messages
const EXPORT_ROW_CAP = 2000;         // every other per-row section
const exportRequests = attemptLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });
const TOO_MANY_EXPORTS_MESSAGE =
  'You have exported your data several times already. Try again later.';
// exportImage() is the marker, and it is applied to message and story images only.
const EXPORT_IMAGE_OMITTED_NOTE =
  'Images inside messages and stories, and your profile photo, are not included in this file. ' +
  'They are visible in the app.';
// Named in the privacy policy as the four things not in this file.
const EXPORT_OMISSIONS_NOTE =
  'Not in this file: the crowd predictions served to you, the accounts you have blocked, ' +
  "your device's push tokens, and any venue profile. Email social@flockcorp.com for those.";
// The privacy policy names the same exception, and the period is the one the purge runs
// on.
const EXPORT_REPORT_COPY_NOTE =
  'Also left out on purpose: while a report about a message you sent is being handled, ' +
  'Flock may keep a copy of that message, including after its plan is deleted, ' +
  `until the last report about it has been closed for ${EVIDENCE_RETENTION_DAYS} days. ` +
  'That copy is not in this file, because finding it here would tell you somebody had reported you.';

// Fetches cap+1 and slices, so "exactly cap rows exist" and "the cap cut rows
// off" are distinguishable and the payload can say so honestly.
async function exportRows(text, params, cap) {
  const result = await pool.query(text, [...params, cap + 1]);
  const truncated = result.rows.length > cap;
  return { rows: truncated ? result.rows.slice(0, cap) : result.rows, truncated };
}

// External URLs pass through untouched.
function exportImage(url) {
  if (typeof url === 'string' && url.startsWith('data:')) {
    return { image_url: null, image_omitted: true };
  }
  return { image_url: url || null };
}

router.get('/export', async (req, res) => {
  try {
    const userId = req.user.id;

    const u = await pool.query(
      // phone_hash is NOT here and must not be. It is a keyed HMAC of the
      // number under a server secret, so it is not a copy of anything the user
      // gave us; the number itself is already exported as `phone`.
      `SELECT id, email, name, phone, interests, role, profile_image_url, bio,
              venmo_username, cashapp_cashtag, zelle_identifier, is_premium, stripe_customer_id,
              oauth_provider, email_verified, terms_accepted_at, date_of_birth,
              reliability_score, total_plans_joined, total_plans_attended,
              created_at, updated_at, password,
              phone_discoverable, phone_discoverable_at, grace_forfeited, friend_code,
              birdie_ai_consent_at, birdie_ai_consent_copy, roost_ai_consent_at, analytics_opt_out,
              invites_friends_only, show_in_suggestions
         FROM users WHERE id = $1`,
      [userId]
    );
    if (u.rows.length === 0) return res.status(404).json({ error: 'Account not found' });
    const account = u.rows[0];

    // Recent-possession proof — see the header comment and deleteAccount.
    if (account.password) {
      const header = req.headers['x-export-password'];
      const supplied = typeof header === 'string' ? header : '';
      if (supplied.length > MAX_PASSWORD) {
        return res.status(400).json({ error: 'Password is too long', reauthRequired: 'password' });
      }
      const lockedMs = proofFailures.lockedFor(userId);
      if (lockedMs > 0) return tooManyProofs(res, lockedMs, { reauthRequired: 'password' });
      const proven = supplied ? await bcrypt.compare(supplied, account.password) : false;
      if (!proven) {
        // An absent header is a client that has not prompted yet, not a guess.
        if (supplied) proofFailures.record(userId);
        return res.status(401).json({
          error: 'Enter your password to export your data.',
          reauthRequired: 'password',
        });
      }
      proofFailures.clear(userId);
    } else if (!hasFreshSession(req)) {
      return res.status(401).json({
        error: 'For your security, sign in again and then export your data.',
        reauthRequired: 'reauth',
      });
    }

    // Metered AFTER the proof, so an unproven token cannot burn the owner's
    // quota — the same ordering the phone-change branch documents.
    if (exportRequests.lockedFor(userId) > 0) {
      return res.status(429).json({ error: TOO_MANY_EXPORTS_MESSAGE });
    }
    exportRequests.record(userId);
    res.locals.exportMetered = true;

    const flocks = await exportRows(
      `SELECT f.id AS flock_id, f.name, f.status AS flock_status, f.venue_name,
              f.venue_address, f.event_time, f.created_at,
              fm.status AS membership_status, fm.attendance, fm.joined_at,
              (f.creator_id = $1) AS is_creator
         FROM flock_members fm
         JOIN flocks f ON f.id = fm.flock_id
        WHERE fm.user_id = $1
        ORDER BY fm.joined_at ASC, f.id ASC
        LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const flockMessages = await exportRows(
      `SELECT id, flock_id, message_text, message_type, venue_data, image_url, created_at
         FROM messages WHERE sender_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_MESSAGE_ROW_CAP
    );

    const dmsSent = await exportRows(
      `SELECT id, receiver_id, message_text, message_type, venue_data, image_url, created_at
         FROM direct_messages WHERE sender_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_MESSAGE_ROW_CAP
    );

    const budgets = await exportRows(
      `SELECT flock_id, amount, skipped, submitted_at, updated_at
         FROM budget_submissions WHERE user_id = $1
        ORDER BY submitted_at ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const checkins = await exportRows(
      `SELECT venue_place_id, checkin_source, created_at
         FROM venue_checkins WHERE user_id = $1
        ORDER BY created_at ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const reports = await exportRows(
      `SELECT content_type, reason, details, status, created_at, resolved_at
         FROM content_reports WHERE reporter_id = $1
        ORDER BY created_at ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const contacts = await exportRows(
      `SELECT contact_name, contact_phone, contact_email, relationship, created_at
         FROM trusted_contacts WHERE user_id = $1
        ORDER BY created_at ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const calendar = await exportRows(
      `SELECT id, title, venue, event_date, time_label, color, created_at, updated_at
         FROM calendar_events WHERE user_id = $1
        ORDER BY event_date ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // Per-section scope notes are in the header comment.
    const venueVotes = await exportRows(
      `SELECT flock_id, venue_name, venue_id, created_at
         FROM venue_votes WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const dmVenueVotes = await exportRows(
      `SELECT venue_name, venue_id, created_at
         FROM dm_venue_votes WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const reactions = await exportRows(
      `SELECT emoji, created_at
         FROM emoji_reactions WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const dmReactions = await exportRows(
      `SELECT emoji, created_at
         FROM dm_emoji_reactions WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const reviews = await exportRows(
      `SELECT google_place_id, rating, text, created_at
         FROM venue_reviews WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const crowdReports = await exportRows(
      `SELECT flock_id, venue_place_id, venue_name, crowd_level, price_worth,
              rating, day_of_week, hour, created_at
         FROM venue_feedback WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // A QUARANTINED BILL (migration 089, routes/billing.js) is listed, so the
    // file still says the caller was on it, and marked `withheld`, with every
    // figure and flag null. The caller's own share on one can hold somebody
    // else's budget answer, which an early ghost commit copied into it, and a
    // copy of your data is not a place for another person's.
    const billShares = await exportRows(
      `SELECT b.flock_id,
              (b.quarantined IS TRUE) AS withheld,
              CASE WHEN b.quarantined IS TRUE THEN NULL ELSE s.amount END AS your_share,
              CASE WHEN b.quarantined IS TRUE THEN NULL ELSE s.committed END AS committed,
              CASE WHEN b.quarantined IS TRUE THEN NULL ELSE s.settled END AS settled,
              CASE WHEN b.quarantined IS TRUE THEN NULL ELSE s.settled_at END AS settled_at,
              (b.paid_by = $1) AS you_paid,
              CASE WHEN b.paid_by = $1 AND b.quarantined IS NOT TRUE THEN b.total_amount END AS total_amount,
              CASE WHEN b.paid_by = $1 AND b.quarantined IS NOT TRUE THEN b.tip_percent END AS tip_percent,
              b.created_at
         FROM bill_split_shares s
         JOIN bill_splits b ON b.id = s.bill_id
        WHERE s.user_id = $1
        ORDER BY b.created_at ASC, s.id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // withdrawn_at is when the caller stood the alert down (migration 084): their own
    // action, and the privacy policy names it.
    const sosAlerts = await exportRows(
      `SELECT latitude, longitude, contacts_alerted, contact_recipients, created_at, withdrawn_at
         FROM emergency_alerts WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // No UI can create a story (server-only by decision), but the API can, so
    // any row that does exist is this user's content and belongs in their copy.
    const storyRows = await exportRows(
      `SELECT caption, image_url, created_at, expires_at
         FROM stories WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const friends = await exportRows(
      `SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_user_id,
              CASE WHEN requester_id = $1 THEN 'sent' ELSE 'received' END AS request_direction,
              created_at
         FROM friendships
        WHERE (requester_id = $1 OR addressee_id = $1) AND status = 'accepted'
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // The message a friend request of theirs is carrying (migration 142): words
    // they wrote that are in no other section until the request is accepted.
    const requestMessages = await exportRows(
      `SELECT addressee_id AS to_user_id, first_message AS message_text, first_message_at AS created_at
         FROM friendships
        WHERE requester_id = $1 AND first_message IS NOT NULL
        ORDER BY first_message_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    const settingsRow = await pool.query(
      'SELECT settings, updated_at FROM user_settings WHERE user_id = $1',
      [userId]
    );

    const availabilityRow = await pool.query(
      'SELECT status, note, set_at, expires_at FROM availability_pulses WHERE user_id = $1',
      [userId]
    );

    const truncatedSections = [];
    const section = (name, r) => { if (r.truncated) truncatedSections.push(name); return r.rows; };

    const payload = {
      export_format: {
        version: 1,
        product: 'Flock',
        generated_at: new Date().toISOString(),
        // Honest about scope: what is absent and why, in the file itself, so
        // the copy the user keeps explains itself without our help.
        notes: [
          'This export contains the data you provided to Flock and activity recorded about your account.',
          'Messages other people sent (including their half of your DMs), other members\' budget amounts, group budget results, other members\' bill-split shares, and venue owners\' replies to your reviews are their data and are not included.',
          EXPORT_IMAGE_OMITTED_NOTE,
          EXPORT_REPORT_COPY_NOTE,
          EXPORT_OMISSIONS_NOTE,
        ],
      },
      profile: {
        id: account.id,
        email: account.email,
        name: account.name,
        phone: account.phone,
        interests: account.interests || [],
        role: account.role,
        // An uploaded avatar is a data: URL, and the client refuses to deliver a file
        // carrying image data (see services/dataExport.js).
        ...(typeof account.profile_image_url === 'string' && account.profile_image_url.startsWith('data:')
          ? { profile_image_url: null, profile_photo_omitted: true }
          : { profile_image_url: account.profile_image_url || null }),
        // bio is data the user typed about themselves — squarely inside the
        // "data you provided to Flock" promise this export keeps.
        bio: account.bio ?? null,
        venmo_username: account.venmo_username,
        cashapp_cashtag: account.cashapp_cashtag,
        zelle_identifier: account.zelle_identifier,
        is_premium: account.is_premium,
        // Stripe holds the billing records it points at; the customer portal shows them.
        stripe_customer_id: account.stripe_customer_id ?? null,
        sign_in_method: account.oauth_provider || 'password',
        email_verified: account.email_verified,
        terms_accepted_at: account.terms_accepted_at,
        date_of_birth: account.date_of_birth,
        reliability_score: account.reliability_score,
        total_plans_joined: account.total_plans_joined,
        total_plans_attended: account.total_plans_attended,
        // A consent and its timestamp are the user's own record of what they agreed to,
        // which is the first thing an export is for.
        phone_discoverable: account.phone_discoverable ?? false,
        phone_discoverable_at: account.phone_discoverable_at ?? null,
        // Whether this account was made on an address or sign-in that already
        // had a Flock account, which is why it had no free first week
        // (migration 076). A decision about the person, so it is theirs to see.
        grace_forfeited: account.grace_forfeited ?? false,
        // The friend code other people add this account by, once one has been
        // issued (migration 079). The user is shown it in the app already.
        friend_code: account.friend_code ?? null,
        // When the user allowed Birdie to send their data to Google's Gemini, or null
        // while they have not (migration 100).
        birdie_ai_consent_at: account.birdie_ai_consent_at ?? null,
        // Which wording of Birdie's question that yes answered (migration 122): 2 for the
        // first that names the time zone, null for an earlier one or none on record.
        birdie_ai_consent_copy: account.birdie_ai_consent_copy ?? null,
        // When the venue owner allowed Roost to send typed questions to Google's Gemini,
        // or null (migration 127).
        roost_ai_consent_at: account.roost_ai_consent_at ?? null,
        // Whether the account switched off "Share usage analytics" (migration
        // 111). A choice the user made, so it is theirs to see.
        analytics_opt_out: account.analytics_opt_out ?? false,
        // Choices the user made, so theirs to see.
        invites_friends_only: account.invites_friends_only ?? null,
        show_in_suggestions: account.show_in_suggestions ?? null,
        created_at: account.created_at,
        updated_at: account.updated_at,
      },
      settings: settingsRow.rows[0]?.settings || {},
      availability: availabilityRow.rows[0] || null,
      calendar_events: section('calendar_events', calendar),
      flocks: section('flocks', flocks),
      flock_messages: section('flock_messages', flockMessages).map((m) => ({
        id: m.id,
        flock_id: m.flock_id,
        message_text: m.message_text,
        message_type: m.message_type,
        venue_data: m.venue_data,
        created_at: m.created_at,
        ...exportImage(m.image_url),
      })),
      direct_messages_sent: section('direct_messages_sent', dmsSent).map((m) => ({
        id: m.id,
        receiver_id: m.receiver_id,
        message_text: m.message_text,
        message_type: m.message_type,
        venue_data: m.venue_data,
        created_at: m.created_at,
        ...exportImage(m.image_url),
      })),
      budget_submissions: section('budget_submissions', budgets),
      venue_votes: section('venue_votes', venueVotes),
      dm_venue_votes: section('dm_venue_votes', dmVenueVotes),
      emoji_reactions: section('emoji_reactions', reactions),
      dm_emoji_reactions: section('dm_emoji_reactions', dmReactions),
      venue_reviews: section('venue_reviews', reviews),
      crowd_reports: section('crowd_reports', crowdReports),
      bill_splits: section('bill_splits', billShares),
      venue_checkins: section('venue_checkins', checkins),
      sos_alerts: section('sos_alerts', sosAlerts),
      stories: section('stories', storyRows).map((s) => ({
        caption: s.caption,
        created_at: s.created_at,
        expires_at: s.expires_at,
        ...exportImage(s.image_url),
      })),
      friends: section('friends', friends),
      friend_request_messages: section('friend_request_messages', requestMessages),
      reports_filed: section('reports_filed', reports),
      trusted_contacts: section('trusted_contacts', contacts),
      truncated_sections: truncatedSections,
    };

    // A file download, and a sensitive one: name it, and keep it out of every
    // cache on the path.
    res.setHeader('Content-Disposition', 'attachment; filename="flock-data-export.json"');
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  } catch (err) {
    console.error('Export data error:', err);
    // The slot was spent before the queries ran; a failure on our side
    // hands it back so a mid-export 500 does not count against the person.
    if (res.locals.exportMetered) exportRequests.forgive(req.user.id);
    res.status(500).json({ error: 'Failed to export your data' });
  }
});

// Deleting a plan and deleting an account walk the same rows in opposite
// orders. DELETE /api/flocks/:id, and a host's leave, which is the same delete,
// lock the flocks row FOR UPDATE and then cascade through the plan in the order
// Postgres fires its foreign keys: flock_members, then messages, then votes,
// budget answers, bills and pins. deleteAccount below removes the account's
// messages first and then the users row, whose own cascade reaches
// flock_members, votes, reactions and the rest. So a member deleting their
// account while the host deletes the plan could each end up holding a row the
// other needed next. Measured on the embedded Postgres with the member's
// messages already deleted: the plan delete took the plan's flock_members rows
// and waited on those messages, the account delete then waited on the member's
// flock_members row, and Postgres broke the cycle with 40P01. Which side lost
// was down to timing, so either the member got the 503 below or the host got a
// 500, for two actions that never conflicted over anything either could see.
//
// Locking the plans first turns that into a queue. Every route that deletes a
// plan (DELETE /:id and both leaves) takes its row FOR UPDATE before it writes
// anything, and so do the ones that settle who is in it and what they owe (the
// join, the bill, the budget), so whichever side gets the row first finishes
// and the other waits holding nothing the first one needs. A plan deleted
// while this waits is simply not returned, and the deletion carries on without
// it. Id order, so two account deletions that share plans take them in the
// same sequence and cannot end up holding one each. FOR UPDATE and not a share
// lock, because this transaction deletes every plan the account created, and a
// share lock taken here and upgraded by that cascade is a deadlock of its own.
const ACCOUNT_FLOCK_LOCKS_SQL = `SELECT id FROM flocks
   WHERE id IN (SELECT id FROM flocks WHERE creator_id = $1
                UNION SELECT flock_id FROM flock_members WHERE user_id = $1
                UNION SELECT flock_id FROM messages WHERE sender_id = $1
                UNION SELECT flock_id FROM venue_votes WHERE user_id = $1
                UNION SELECT m.flock_id FROM emoji_reactions r JOIN messages m ON m.id = r.message_id WHERE r.user_id = $1
                UNION SELECT flock_id FROM budget_submissions WHERE user_id = $1
                UNION SELECT flock_id FROM bill_splits WHERE paid_by = $1
                UNION SELECT b.flock_id FROM bill_split_shares s JOIN bill_splits b ON b.id = s.bill_id WHERE s.user_id = $1
                UNION SELECT flock_id FROM flock_invite_links WHERE created_by = $1
                UNION SELECT flock_id FROM pinned_messages WHERE pinned_by = $1)
   ORDER BY id
   FOR UPDATE`;

// both of its delete doors refuse while money is owed (routes/flocks.js
// outstandingBillFor). She deleted her account instead, and the cascade did
// what that refusal exists to stop. Alice's sheet 404s, Eve's debt to her is
// gone, and so is the record that Bob and Dave paid. The deletion cannot be
// refused (Apple 5.1.1(v)), so the plan is given to somebody else first and
// survives the DELETE below. Everything that is the account's own still goes:
// its messages above, and its membership, votes, budget answer and bill share
// through their own cascades.
//
// Returns the heir and their name as well, for the host change the members'
// open apps are told about once the deletion has committed.
const HAND_ON_OWED_PLANS_SQL = `UPDATE flocks f
   SET creator_id = heir.user_id, updated_at = NOW()
  FROM (SELECT DISTINCT ON (bs.flock_id) bs.flock_id, fm.user_id, hu.name AS heir_name
          FROM bill_splits bs
          JOIN flocks pf ON pf.id = bs.flock_id AND pf.creator_id = $1
          JOIN flock_members fm ON fm.flock_id = bs.flock_id
           AND fm.status = 'accepted' AND fm.user_id <> $1
          JOIN users hu ON hu.id = fm.user_id
         WHERE bs.paid_by IS NOT NULL
           AND bs.paid_by <> $1
           AND bs.quarantined IS NOT TRUE
           AND EXISTS (SELECT 1 FROM bill_split_shares bss
                        WHERE bss.bill_id = bs.id
                          AND bss.settled IS NOT TRUE
                          AND bss.user_id <> $1
                          AND bss.user_id <> bs.paid_by)
         ORDER BY bs.flock_id, (hu.is_banned IS TRUE), (fm.user_id = bs.paid_by) DESC, fm.id) heir
 WHERE f.id = heir.flock_id
RETURNING f.id, heir.user_id AS heir_id, heir.heir_name`;

// A report names two accounts, whoever filed it and whoever it is about, and
// the deletion cleared them in two statements: the reports this account
// filed, then the reports filed about it. Two people who had reported each
// other and deleted their accounts at the same moment each took the report
// they had filed in the first statement, then waited in the second for the
// one the other had filed, and Postgres broke the cycle with 40P01: one of
// them was told the deletion failed, for nothing either could see. Every
// report naming the account, from either side, is now locked in one pass in
// id order, so the second deletion waits for the first before it holds any
// of them, and they queue instead.
const ACCOUNT_REPORT_LOCKS_SQL = `SELECT id FROM content_reports
   WHERE reporter_id = $1 OR reported_user_id = $1
   ORDER BY id
   FOR UPDATE`;

// Then, once the account row is locked too (deleteAccount says why), one
// statement clears whichever side names the account, and leaves the other
// name on the report as it was.
const DEATTRIBUTE_REPORTS_SQL = `UPDATE content_reports
    SET reporter_id = NULLIF(reporter_id, $1),
        reported_user_id = NULLIF(reported_user_id, $1)
  WHERE reporter_id = $1 OR reported_user_id = $1`;

// A CHECKOUT AND A DELETION OF THE SAME ACCOUNT RUN ONE AFTER THE OTHER.
//
// A checkout makes the account's Stripe customer the first time it is needed
// and saves it on the account (proBilling.ensureCustomer, and the same for a
// venue's Roost customer). The deletion read the customer, cancelled it, and
// only then deleted the row. A checkout built between that read and the
// DELETE saved a customer the deletion had already looked for and not found,
// with a payable session on it, and the account went with nothing left
// pointing at either: a subscription paid after that was billed to a card
// every month for an account that no longer existed, and nobody in Flock
// could cancel it.
async function holdAccountCheckouts(userId) {
  const releasePro = await holdCheckoutLock(userId);
  const releaseRoost = await holdCheckoutLock(venueCheckoutKey(userId));
  return () => {
    releaseRoost();
    releasePro();
  };
}

function alertAppleTokenNotRevoked() {
  console.error('[users] An account was deleted without revoking its Apple refresh token, because Apple signing (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY) is not configured.');
  Promise.resolve(opsAlertModule.opsAlert({
    key: 'apple_revocation_unconfigured',
    subject: 'Flock: an Apple refresh token could not be revoked',
    text: [
      'An account that signs in with Apple was deleted, and its Apple refresh token',
      'could not be revoked because Apple signing is not configured on this',
      'deployment: APPLE_TEAM_ID, APPLE_KEY_ID or APPLE_PRIVATE_KEY is unset.',
      '',
      'The token was deleted with the account, so that revocation cannot be done',
      'now. Flock stays listed under Sign in with Apple on that Apple ID until the',
      'person removes it in their iPhone settings. The privacy policy and the',
      'delete-account page promise the revocation, so restore the three',
      'variables on the Railway service before the next Apple account is deleted.',
      '',
      'This alert repeats at most once a day.',
    ].join('\n'),
    push: {
      title: 'Apple token not revoked',
      body: 'An Apple account was deleted while Apple signing is not configured.',
    },
    tag: '[apple-revocation]',
  })).catch(() => {});
}

// Hard-deletes the user row; ON DELETE CASCADE removes their flocks (all but
// the ones HAND_ON_OWED_PLANS_SQL gives to another member first), memberships,
// messages, DMs, friendships, budgets, trusted contacts, device tokens, settings,
// etc. (a few FKs are ON DELETE SET NULL, which de-attribute content rather than
// delete it). Required for Apple Guideline 5.1.1(v) and Google Play's account-
// deletion policy. Irreversible.
//
// Registered at the TOP of this file against authenticateAllowBanned (function
// declaration, hoisted) so the banned-user exemption is a property of this one
// route rather than a string match every DELETE in the API could trip.
async function deleteAccount(req, res) {
  // Set while this deletion holds the account's checkout queues (see
  // holdAccountCheckouts); the finally below lets them go on every way out.
  let releaseCheckouts = null;
  try {
    const u = await pool.query(
      // email_verified + verified_email are selected so recordBannedIdentity can
      // tell a PROVEN address from an unverified squat (HIGH 1 re-audit). They
      // trail the columns the test harness matches this SELECT on, so the
      // `apple_refresh_token, is_banned, banned_at` substring stays intact.
      // apple_refresh_client_id (migration 128) trails them for the same
      // reason: the Apple revocation below has to be sent as the client that
      // issued the token, the iPhone app or the website.
      `SELECT id, email, phone, password, oauth_provider, oauth_id, apple_refresh_token, is_banned, banned_at, email_verified, verified_email, apple_refresh_client_id
         FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (u.rows.length === 0) return res.status(404).json({ error: 'Account not found' });
    const account = u.rows[0];

    // Deletion stays reachable, which Apple 5.1.1(v) requires.
    if (account.password) {
      // The same ceiling PUT /profile puts on its two password fields, on the one this
      // route reads by hand.
      if (typeof req.body?.password === 'string' && req.body.password.length > MAX_PASSWORD) {
        return res.status(400).json({ error: 'Password is too long', reauthRequired: 'password' });
      }
      const lockedMs = proofFailures.lockedFor(account.id);
      if (lockedMs > 0) return tooManyProofs(res, lockedMs, { reauthRequired: 'password' });
      const supplied = typeof req.body?.password === 'string' ? req.body.password : '';
      const proven = supplied ? await bcrypt.compare(supplied, account.password) : false;
      if (!proven) {
        if (supplied) proofFailures.record(account.id);
        return res.status(401).json({
          error: 'Enter your password to delete your account.',
          reauthRequired: 'password',
        });
      }
      proofFailures.clear(account.id);
    } else if (!hasFreshSession(req)) {
      return res.status(401).json({
        error: 'For your security, sign in again and then delete your account.',
        reauthRequired: 'reauth',
      });
    }

    // when revocation is CONFIGURED and fails, abort — deleting the
    // row destroys the only stored refresh token, so a swallowed failure would
    // make revocation permanently impossible. Unconfigured env does not block
    // the deletion, and is reported once it commits (alertAppleTokenNotRevoked).
    let appleRevoked = false;
    let appleNotRevoked = false;
    if (u.rows[0].oauth_provider === 'apple' && u.rows[0].apple_refresh_token && appleAuthConfigured()) {
      let revoked = false;
      // Sent as the client that issued the token (NULL is the app); Apple
      // refuses a token revoked as any other client, and the 503 below would
      // then hold the deletion for ever.
      try {
        revoked = await revokeAppleToken(u.rows[0].apple_refresh_token, u.rows[0].apple_refresh_client_id || null);
      } catch (_) { revoked = false; }
      if (!revoked) {
        return res.status(503).json({ error: "We couldn't disconnect your Apple sign-in just now. Try again in a minute." });
      }
      appleRevoked = true;
    } else if (u.rows[0].oauth_provider === 'apple' && u.rows[0].apple_refresh_token) {
      appleNotRevoked = true;
    }

    // A WEB SUBSCRIPTION MUST NOT OUTLIVE THE ACCOUNT. Flock Pro bought on
    // flockcorp.com is billed by Stripe, and nothing at Stripe knows this row is
    // going away, so without this the card is charged every month for an
    // account that no longer exists. Deleting the Stripe customer cancels its
    // subscriptions at once. Same rule as the Apple revocation above: if it
    // cannot be done, refuse and let the person try again, rather than delete
    // the only record of which customer to cancel. (An App Store subscription
    // is the person's to stop in their Apple settings; we cannot cancel it.)
    releaseCheckouts = await holdAccountCheckouts(req.user.id);
    const stripeCustomer = await stripeCustomerIdFor(req.user.id);
    let stripeClosed = false;
    if (stripeCustomer) {
      try {
        stripeClosed = await closeStripeCustomer(stripeCustomer);
      } catch (err) {
        console.error('[users] Stripe customer close failed during deletion:', err?.message || err);
        return res.status(503).json({ error: "We couldn't cancel your Flock Pro web subscription just now. Try again in a minute.", code: 'SUBSCRIPTION_NOT_CANCELLED' });
      }
      // Not closed is a refusal too, not only a throw.
      if (!stripeClosed) {
        console.error(`[users] account ${req.user.id} holds Stripe customer ${stripeCustomer} and Stripe did not confirm it was cancelled, so the deletion was refused.`);
        return res.status(503).json({ error: "We couldn't cancel your Flock Pro web subscription just now. Try again in a minute.", code: 'SUBSCRIPTION_NOT_CANCELLED' });
      }
      // Forget the customer at once. If the deletion below then fails, the
      // account must not keep pointing at a Stripe customer that no longer
      // exists, which would turn every later checkout or portal visit into
      // an error.
      try {
        await pool.query('UPDATE users SET stripe_customer_id = NULL WHERE id = $1 AND stripe_customer_id = $2::text', [req.user.id, stripeCustomer]);
      } catch (err) {
        console.error('[users] could not forget a cancelled Stripe customer during deletion:', err?.message || err);
        return res.status(503).json({ error: 'Your Flock Pro web subscription was cancelled, but the account could not be deleted just now. Please try again in a minute.', code: 'SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT' });
      }
    }

    // By now the Pro subscription above may be gone, and closeVenueCustomer may have
    // ended one Roost plan before failing on the next customer.
    let roostCancelled = false;
    try {
      const roost = await closeVenueCustomer(req.user.id);
      roostCancelled = !!(roost && Array.isArray(roost.cancelled) && roost.cancelled.length > 0);
    } catch (err) {
      console.error('[users] Roost Stripe customer close failed during deletion:', err?.message || err);
      const someRoostCancelled = Array.isArray(err && err.cancelledBefore) && err.cancelledBefore.length > 0;
      if (stripeClosed) {
        return res.status(503).json({ error: 'Your Flock Pro web subscription was cancelled, but your Roost subscription could not be cancelled just now, so your account was not deleted. Try again in a minute.', code: 'SUBSCRIPTION_PARTLY_CANCELLED' });
      }
      if (someRoostCancelled) {
        return res.status(503).json({ error: 'Some of your Roost billing was cancelled, but the rest could not be cancelled just now, so your account was not deleted. Try again in a minute.', code: 'SUBSCRIPTION_PARTLY_CANCELLED' });
      }
      return res.status(503).json({ error: "We couldn't cancel your Roost subscription just now. Try again in a minute.", code: 'SUBSCRIPTION_NOT_CANCELLED' });
    }

    // PRESERVATION LIMIT (18 U.S.C. § 2258A(h) — see MODERATION-LEGAL.md).
    // What survives this transaction is the content_reports and
    // moderation_actions ROWS, de-attributed. The CONTENT does not: the DELETE
    // below removes every flock message the user authored, reported or not,
    // and the users CASCADE takes their stories and DMs with the row. So if
    // any of it is evidence behind a CyberTipline report, the one-year
    // preservation duty can NOT be met from these tables — the offender can
    // walk it all through this route with one authenticated request. That is
    // why MODERATION-LEGAL.md step 2 says export the evidence OUT of the
    // database the moment a child-safety report is judged real, before any
    // other action. Blocking deletion for flagged accounts would be the
    // stronger control, but it trades against the 5.1.1(v) deletion
    // requirement this route exists for and needs a product/legal decision,
    // not a drive-by edit here.

    // flocks.creator_id is ON DELETE CASCADE, so deleting this account deletes
    // every flock it created and, with them, the chat, the RSVPs and the votes
    // of everyone else who was going. DELETE /api/flocks/:id has emitted
    // flock_deleted and pushed "Plan cancelled" since the day its own comment
    // was written ("the people who were not in the app when it happened turned
    // up at the bar"). This route cancelled the same plans and said nothing at
    // all, so a member sitting in the flock chat kept a screen for a plan that
    // no longer existed, and a member who was not in the app found out by
    // arriving.
    const deleterName = req.user.name;
    let cancelledFlocks = [];
    let invisibleToDeleter = new Set();
    try {
      const owned = await pool.query(
        `SELECT f.id, f.name,
                (f.status NOT IN ('completed', 'cancelled')
                 AND COALESCE(f.event_time, f.created_at + INTERVAL '14 days')
                     > (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $2::int)) AS upcoming,
                COALESCE(
                  ARRAY_AGG(fm.user_id) FILTER (
                    WHERE fm.user_id IS NOT NULL AND fm.user_id <> $1 AND fm.status = 'accepted'
                  ), '{}'
                ) AS member_ids
           FROM flocks f
           LEFT JOIN flock_members fm ON fm.flock_id = f.id
          WHERE f.creator_id = $1
          GROUP BY f.id, f.name, f.status, f.event_time, f.created_at`,
        [req.user.id, flockGraceHours()]
      );
      cancelledFlocks = owned.rows.filter((r) => r.member_ids.length > 0);
      if (cancelledFlocks.length > 0) {
        invisibleToDeleter = new Set(await getInvisibleUserIds(req.user.id));
      }
    } catch (readErr) {
      // A notification that could not be prepared must never stop a deletion Apple
      // 5.1.1(v) requires to stay reachable.
      console.error('Delete account: could not read the flocks this cancels:', readErr.message);
      cancelledFlocks = [];
    }

    const client = await pool.connect();
    let deleted;
    let tombstoned = false;
    let handedOn = new Map();
    let wasBanned = account.is_banned;
    try {
      await client.query('BEGIN');

      // Before anything else in this transaction: every plan it will touch, locked in id
      // order.
      await client.query(ACCOUNT_FLOCK_LOCKS_SQL, [req.user.id]);

      // Under those locks, and before the DELETE whose cascade would take
      // them: a plan where somebody is still owed goes to another member.
      const kept = await client.query(HAND_ON_OWED_PLANS_SQL, [req.user.id]);
      handedOn = new Map(((kept && kept.rows) || []).map((r) => [r.id, { id: r.heir_id, name: r.heir_name }]));

      // Every report naming this account, locked in id order (see
      // ACCOUNT_REPORT_LOCKS_SQL).
      await client.query(ACCOUNT_REPORT_LOCKS_SQL, [req.user.id]);

      // messages.sender_id is ON DELETE SET NULL (anonymize). Explicitly remove the
      // user's flock messages so no authored content is retained after deletion.
      await client.query('DELETE FROM messages WHERE sender_id = $1', [req.user.id]);

      // The plans this account still hosts go with the users row below (flocks.creator_id
      // is ON DELETE CASCADE), and with them what OTHER people wrote in them.
      await client.query(PRESERVE_REPORTED_HOSTED_CONTENT_SQL, [req.user.id]);

      // decided on a row re-read INSIDE the transaction and
      // locked, not on the copy fetched at the top of this handler. Between the
      // two reads sit a bcrypt compare and, for an Apple account, a network call
      // to Apple's revocation endpoint — hundreds of milliseconds to seconds in
      // which a moderator's ban can commit. On the stale copy that ban is
      // invisible, so the account deletes clean and the tombstone is never
      // written: the ban is lost by losing a race, which is the same one-tap ban
      // reset this block exists to prevent, just harder to hit on purpose. FOR
      // UPDATE makes the ban and this decision serialize instead of interleave.
      const locked = await client.query(
        `SELECT id, email, phone, password, oauth_provider, oauth_id, apple_refresh_token, is_banned, banned_at, email_verified, verified_email, apple_refresh_client_id
           FROM users WHERE id = $1 FOR UPDATE`,
        [req.user.id]
      );
      // A missing row means it went away underneath us; the guarded DELETE below
      // is what turns that into a 404, so nothing is decided here.
      const banState = locked.rows[0] || account;
      wasBanned = Boolean(banState.is_banned);
      if (wasBanned) {
        tombstoned = await recordBannedIdentity(client, banState);
      }

      // THE MODERATION RECORD IS CLEARED UNDER THE ACCOUNT ROW'S LOCK, NOT
      // BEFORE IT. content_reports and moderation_actions name the account
      // through keys that are ON DELETE CASCADE, so a row the clearing does not
      // reach is deleted with the account instead of kept. The clearing used
      // to run before this lock, so a report filed about this account between
      // the two (routes/moderation.js, whose insert needs only a key-share lock
      // on this row) was cascaded away by the DELETE, the opposite of what the
      // an earlier change note above says these tables are for. Under
      // the lock, a report or moderation action that committed first is cleared
      // here with the rest and kept, and one that arrives now waits for this
      // transaction and fails once the account is gone.
      //
      // The reports were locked above, before the account row, and stay that
      // way round on purpose. A moderator's warn, dismiss or hide on a report
      // about this account (routes/admin.js PUT /reports/:id) updates the
      // report's row and then writes a moderation_actions row naming this
      // account, which takes the key-share lock on it: report first, account
      // second, the order this takes them in. Taking the account first would
      // turn a moderator acting on the report during the deletion from a wait
      // into a deadlock.
      await client.query(DEATTRIBUTE_REPORTS_SQL, [req.user.id]);
      await client.query('UPDATE moderation_actions SET target_user_id = NULL WHERE target_user_id = $1', [req.user.id]);

      // Same rule as the messages for a venue owner's replies to reviews, run under the
      // lock above and not before it.
      await client.query(
        `UPDATE venue_reviews
            SET venue_reply = NULL, venue_replied_at = NULL, venue_reply_user_id = NULL
          WHERE venue_reply_user_id = $1`,
        [req.user.id]
      );

      const result = await client.query('DELETE FROM users WHERE id = $1 RETURNING id', [req.user.id]);
      deleted = result.rows.length > 0;

      if (!deleted) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Account not found' });
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Delete account: de-attribution failed, account NOT deleted:', txErr.message);
      return res.status(503).json({
        error: appleRevoked
          ? 'Your Apple sign-in was disconnected, but the account could not be deleted just now. Sign in with Apple again, then try once more.'
          : stripeClosed && roostCancelled
            ? 'Your Flock Pro web and Roost subscriptions were cancelled, but the account could not be deleted just now. Please try again in a minute.'
            : stripeClosed
              ? 'Your Flock Pro web subscription was cancelled, but the account could not be deleted just now. Please try again in a minute.'
              // "Nothing was changed" was said here after a Roost plan had
              // been cancelled above.
              : roostCancelled
                ? 'Your Roost subscription was cancelled, but the account could not be deleted just now. Please try again in a minute.'
                : "We couldn't finish deleting your account just now. Nothing was changed. Please try again in a minute.",
        // The Apple sentence names no plan and is the one shown when both ran.
        ...(!appleRevoked && (stripeClosed || roostCancelled) ? { code: 'SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT' } : {}),
      });
    } finally {
      client.release();
      // The transaction has ended one way or the other, so a checkout queued
      // behind this deletion may run: it finds the account, or finds it gone.
      releaseCheckouts();
      releaseCheckouts = null;
    }

    // the row is gone, so every REST call 401s on the next
    // request — but a Socket.io connection authenticates ONCE at the handshake
    // and then lives on the TCP connection. Without this, a deleted account's
    // live socket stays subscribed to `user:{id}` and keeps emitting on the
    // rooms it already joined until the SESSION_RECHECK_MS sweep in
    // sockets/handlers.js gets to it, which is up to a minute of a deleted
    // account still being present in the product. Every other path in the app
    // that ends a session calls this (the OAuth claims, the squat eviction, the
    // password reset, /logout-all, the password change above); the one that ends
    // the ACCOUNT did not. A missing io is a documented no-op, so this can never
    // turn a completed deletion into an error — and it deliberately runs AFTER
    // the COMMIT, so a rolled-back deletion never disconnects anyone.
    const io = req.app.get('io');
    revokeUserSessions(io, req.user.id);

    // The token went with the row just committed, unrevoked. Not awaited: an
    // alert that is slow or fails must not hold or fail a finished deletion.
    if (appleNotRevoked) alertAppleTokenNotRevoked();

    // The first week without free-tier limits is once per identity (migration
    // 076). After the COMMIT and never able to fail the deletion: see
    // recordGraceSpentIdentity.
    await recordGraceSpentIdentity(account);

    if (handedOn.size > 0) cancelledFlocks = cancelledFlocks.filter((f) => !handedOn.has(f.id));

    // The socket half of the cancellation fan-out read above.
    if (io && cancelledFlocks.length > 0) {
      for (const f of cancelledFlocks) {
        const recipients = f.member_ids.filter((id) => !invisibleToDeleter.has(id));
        if (recipients.length === 0) continue;
        await emitToFlockMembers(io, f.id, 'flock_deleted', {
          flockId: f.id, flockName: f.name, deletedBy: deleterName,
        }, recipients).catch((e) => console.error('flock_deleted fan-out failed:', e.message));
      }
    }

    // Membership is read after the COMMIT, so the deleted account is not in it.
    if (io && handedOn.size > 0) {
      for (const [flockId, heir] of handedOn) {
        try {
          const members = await pool.query(
            "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
            [flockId]
          );
          const ids = members.rows.map((r) => r.user_id);
          if (ids.length === 0) continue;
          const hidden = new Set(await getInvisibleUserIds(heir.id));
          const notice = (named) => ({ flockId, creator_id: heir.id, creator_name: named ? heir.name : null });
          await emitToFlockMembers(io, flockId, 'flock_updated', notice(true), ids.filter((id) => !hidden.has(id)));
          await emitToFlockMembers(io, flockId, 'flock_updated', notice(false), ids.filter((id) => hidden.has(id)));
        } catch (e) {
          console.error('host change fan-out failed:', e.message);
        }
      }
    }

    // Says what actually happened: recordBannedIdentity can decline to write
    // (no usable identifier), and an audit line that claims a tombstone exists
    // when none does is worse than no line at all.
    console.log(`Account deleted: user ${req.user.id}${wasBanned ? (tombstoned ? ' (banned, tombstoned)' : ' (banned, NOT tombstoned)') : ''} at ${new Date().toISOString()}`);

    if (wasBanned) maybePurgeExpired();

    res.json({ message: 'Account deleted' });

    // The push half. Post-response and in its own try/catch, like every push in
    // routes/flocks.js, and only for plans that have not already happened.
    if (isPushConfigured()) {
      const upcoming = cancelledFlocks.filter((f) => f.upcoming);
      if (upcoming.length > 0) {
        try {
          await Promise.allSettled(upcoming.flatMap((f) =>
            f.member_ids.map((userId) => pushIfOffline(io, userId,
              'Plan cancelled',
              `${f.name || 'A plan'} is off.`,
              { type: 'flock_cancelled' }
            ))
          ));
        } catch (pushErr) {
          console.error('Delete account cancellation push error:', pushErr.message);
        }
      }
    }
  } catch (err) {
    console.error('Delete account error:', err);
    // headersSent, because work now continues AFTER the 200: the cancellation
    // push below res.json. Without the guard a throw out there would try to
    // send a 500 on a response that already said "Account deleted", which
    // Express answers with ERR_HTTP_HEADERS_SENT and an unhandled error, not
    // with a second body. Same guard, same reason, as routes/flocks.js.
    if (!res.headersSent) res.status(500).json({ error: 'Failed to delete account' });
  } finally {
    // Every refusal between taking the checkout queues and the transaction
    // returns from inside the try, and none of them may leave a checkout
    // waiting on this account for ever.
    if (releaseCheckouts) releaseCheckouts();
  }
}

module.exports = router;

// HANDOFF (routes/auth.js owner): every account-creation path needs the
// tombstone lookup. One line per path, after validation and after the existing
// duplicate-email check:
//
// There is no require cycle: routes/users.js does not require routes/auth.js.
module.exports.isIdentityBanned = isIdentityBanned;
module.exports.rejectIfBannedIdentity = rejectIfBannedIdentity;
module.exports.purgeExpiredBannedIdentities = purgeExpiredBannedIdentities;
// The first-week-once rule (migration 076). routes/auth.js calls
// forfeitGraceIfReturning after each of its three account-creation INSERTs.
module.exports.forfeitGraceIfReturning = forfeitGraceIfReturning;
module.exports.recordGraceSpentIdentity = recordGraceSpentIdentity;
module.exports.purgeExpiredGraceIdentities = purgeExpiredGraceIdentities;
module.exports.__testing = {
  cardProbeBudget,
  // The budget above is process-wide in-memory state, so a suite needs a way to start
  // each case from a clean allowance.
  resetCardProbeBudget: () => cardProbeBudget.reset(),
  // R4-I1. Same seam, same reason: the search budget is process-wide in-memory
  // state, so a suite needs a clean allowance per case.
  searchProbeBudget,
  resetSearchProbeBudget: () => searchProbeBudget.reset(),
  detectImageFormat,
  upload,
  DETECTED_MIME,
  MAX_AVATAR_DATA_URL_BYTES,
  ADVERTISED_AVATAR_KB,
  AVATAR_TOO_LARGE_MESSAGE,
  advertisedPhotoKb,
  identityDigests,
  canonicalPhone,
  normalizedAddress,
  hasFreshSession,
  recordBannedIdentity,
  maybePurgeExpired,
  resetPurgeClock: () => { lastPurgeAt = 0; },
  proofFailures,
  phoneChangeAttempts,
  emailChangeAttempts,
  attemptLimiter,
  ATTEMPT_MAX_KEYS,
  ATTEMPT_LOW_WATER,
  SALT_ROUNDS,
  exportRequests,
  EXPORT_ROW_CAP,
  EXPORT_MESSAGE_ROW_CAP,
  REAUTH_WINDOW_MS,
  BAN_TOMBSTONE_RETENTION_DAYS,
  BANNED_IDENTITY_MESSAGE,
  ACCOUNT_FLOCK_LOCKS_SQL,
  // So the same file can tell where a second deletion waits: on the reports,
  // in id order, before it has touched any of them.
  ACCOUNT_REPORT_LOCKS_SQL,
  DEATTRIBUTE_REPORTS_SQL,
  // So a scripted harness can answer it by identity rather than by pattern.
  HAND_ON_OWED_PLANS_SQL,
};
