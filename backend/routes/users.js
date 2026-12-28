const express = require('express');
const { canonicalAvatarUrl } = require('../services/avatarArt');
const { baseApiUrl } = require('../services/emailService');
// Native bcrypt, as in routes/auth.js: a password check must not hold the only thread.
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { body, param, query } = require('express-validator');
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
const { sanitizeArray } = require('../utils/sanitize');
const { rejectIfProfane, rejectIfProfaneName, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { revokeAppleToken, isConfigured: appleAuthConfigured } = require('../services/appleAuth');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText, EMAIL_FORM, rejectInvalid, INT4_MAX } = require('../validators/shape');
const { isBlockedBetween, getInvisibleUserIds } = require('../utils/blocks');
// Deleting an account deletes the plans it created, so their members are told (deleteAccount).
const { emitToFlockMembers, refreshLiveIdentity } = require('../sockets/handlers');
const { pushIfOffline, isPushConfigured, recipientZone } = require('../services/pushHelper');
// The profile streak counts the person's own calendar days.
const { validTimeZone } = require('../utils/venueZone');
const { graceHours: flockGraceHours } = require('../services/flockSweep');
// Keeps what other people's open reports name in those plans.
const { PRESERVE_REPORTED_HOSTED_CONTENT_SQL, EVIDENCE_RETENTION_DAYS } = require('../utils/reportEvidence');
// The card is looked up by a bare sequential id. See cardProbeBudget.
const { createUserBudget } = require('../utils/probeBudget');
// The only thing written to users.phone_hash: an HMAC under its own namespace, so it can never be
// compared with the ban digests.
const { phoneDiscoveryHash } = require('../utils/phone');
const { effectiveSettings, suggestableToSql } = require('../utils/invitesAndSuggestions');
const SUGGESTABLE_SQL = suggestableToSql('u', '$1');
const { customerIdFor: stripeCustomerIdFor, closeCustomer: closeStripeCustomer, holdCheckoutLock } = require('../services/proBilling');
const { closeVenueCustomer, venueCheckoutKey } = require('../services/venueBilling');
// Held as a module object so a test can replace opsAlert after this loads.
const opsAlertModule = require('../services/opsAlert');

const router = express.Router();
const SALT_ROUNDS = 10;

// First, with its own auth: the only route that runs without the ban check, so a banned person can
// still delete.
router.delete('/me', authenticateAllowBanned, deleteAccount);

router.use(authenticate);

// Magic bytes for image validation.
const IMAGE_SIGNATURES = {
  jpeg: [Buffer.from([0xFF, 0xD8, 0xFF])],
  png:  [Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])],
  gif:  [
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]),  // GIF, version 87a
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),  // GIF, version 89a
  ],
  // 'RIFF' alone also opens WAV and AVI; 'WEBP' at offset 8 makes it an image.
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

// multer has no limit on fields, parts or files unless they are named, so text fields could fill
// the heap.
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

// The ceiling on the stored data URL, not only on the raw upload.
const MAX_AVATAR_DATA_URL_BYTES = 600 * 1024;

// Base64 is 4 bytes for every 3; rounded down to 50 KB.
const DATA_URL_PREFIX_BYTES = 'data:image/jpeg;base64,'.length; // the longest of the four
const advertisedPhotoKb = (ceilingBytes) =>
  Math.floor(Math.floor((ceilingBytes - DATA_URL_PREFIX_BYTES) / 4) * 3 / 1024 / 50) * 50;

const ADVERTISED_AVATAR_KB = advertisedPhotoKb(MAX_AVATAR_DATA_URL_BYTES);
const AVATAR_TOO_LARGE_MESSAGE =
  `That photo is too large to use as a profile picture. Please pick a smaller photo (under about ${ADVERTISED_AVATAR_KB} KB).`;

router.get('/profile', async (req, res) => {
  try {
    const result = await pool.query(
      // phone_hash is not here and must never be: it is a matching key.
      `SELECT id, email, name, phone, phone_discoverable, interests, role, profile_image_url, bio, venmo_username, cashapp_cashtag, zelle_identifier, is_premium, created_at, updated_at
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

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

// The card says whether an id is a user and their name, so it has a per-person budget.
const cardProbeBudget = createUserBudget({ name: 'card-probe', hourly: 120, daily: 400 });

// Two-letter searches could list the whole user table, 20 at a time.
const searchProbeBudget = createUserBudget({ name: 'search-probe', hourly: 90, daily: 300 });

// GET /api/users/:id/card - Mini profile card for any user: id, name, avatar, bio.
router.get('/:id/card',
  param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const targetId = parseInt(req.params.id, 10);

      // Charged on a miss too: a free miss is how ids are enumerated.
      const withinBudget = targetId === req.user.id || cardProbeBudget.allow(req.user.id);

      // Queried even with the budget spent, so the timing matches a real miss.
      const result = await pool.query(
        'SELECT id, name, profile_image_url, bio, is_banned FROM users WHERE id = $1',
        [targetId]
      );
      // A banned account reads as deleted everywhere.
      if (!withinBudget || result.rows.length === 0 || result.rows[0].is_banned) {
        return res.status(404).json({ error: 'User not found' });
      }

      // Blocked either way, neither can pull the other's card.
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

// WHETHER PUT /profile is moving the account, asked in the sanitizer's own alphabet.
const validator = require('validator');

function sanitizedAddress(addr) {
  if (typeof addr !== 'string') return '';
  const trimmed = addr.trim();
  const out = trimmed ? validator.normalizeEmail(trimmed, EMAIL_FORM) : false;
  return typeof out === 'string' ? out : trimmed.toLowerCase();
}

// Banned accounts can still sign in, so they can get this proof and finish deleting.
const REAUTH_WINDOW_MS = 5 * 60 * 1000;

function tokenIssuedAtMs(req) {
  const header = req?.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  // Split exactly the way middleware/auth.js does.
  const token = header.split(' ')[1];
  if (!token) return null;
  try {
    // Verified, not just decoded, so a tampered `iat` is refused.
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
  // A token from the future is clock skew, so it counts as fresh.
  return now - issuedAt <= REAUTH_WINDOW_MS;
}

// Without this a stolen token could guess the account's password here. The same as /login.
const ATTEMPT_MAX_KEYS = 20000;
// Down to 90%: a map held at its ceiling would sort itself on every record().
const ATTEMPT_LOW_WATER = Math.floor(ATTEMPT_MAX_KEYS * 0.9);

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
      // Bounded, and never emptied by a caller cycling keys.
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
// Says the real time left, as /login does.
function tooManyProofs(res, lockedMs, extra = {}) {
  return res.status(429).json({
    ...refusalBody(res, lockedMs, `Too many incorrect passwords. You can try again ${waitPhrase(lockedMs)}.`),
    ...extra,
  });
}

// Successful changes count too: "already in use" says a number is registered, which contact sync
// meters.
const phoneChangeAttempts = attemptLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });

// "Already in use" says an account exists there, so this is limited as signup is.
const emailChangeAttempts = attemptLimiter({ limit: 10, windowMs: 60 * 60 * 1000 });
const TOO_MANY_EMAIL_CHANGES_MESSAGE =
  'You have changed your email address several times already. Try again later.';

// A banned person may delete their account (Apple 5.1.1(v)); this stops the ban going with it.
const BAN_TOMBSTONE_RETENTION_DAYS = 365;

function identityPepper() {
  return process.env.BAN_TOMBSTONE_SECRET || process.env.JWT_SECRET || '';
}

// `kind` is inside the HMAC, so an email digest never matches a phone digest.
function identityDigest(kind, value) {
  const key = identityPepper();
  if (!key || !value) return null;
  return crypto.createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
}

// Loose on purpose: somebody banned may write the same number another way.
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

// For routes/auth.js, which owns every creation path.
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

// The address the app sends from, and the only way back for somebody refused by mistake, such as a
// recycled number.
const BANNED_IDENTITY_MESSAGE =
  'This account cannot be created. If you believe this is a mistake, contact social@flockcorp.com.';

// True when it has already answered.
async function rejectIfBannedIdentity(res, identity) {
  if (!(await isIdentityBanned(identity))) return false;
  console.warn(`[ban-tombstone] blocked signup for a tombstoned identity at ${new Date().toISOString()}`);
  res.status(403).json({ error: BANNED_IDENTITY_MESSAGE });
  return true;
}

// Inside the deletion's transaction, so the tombstone and the row go together.
async function recordBannedIdentity(client, user) {
  // Rows verified before migration 011 have none recorded, so it is the address they hold.
  const provenAddress = user.verified_email
    || (user.email_verified === true ? user.email : null);
  const { emailHash, phoneHash, oauthHash } = identityDigests({
    email: provenAddress || undefined,
    phone: user.phone,
    oauthProvider: user.oauth_provider,
    oauthId: user.oauth_id,
  });
  if (!emailHash && !phoneHash && !oauthHash) {
    // No pepper set, or only a placeholder address.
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

// Outside any transaction, so it cannot fail a deletion.
async function purgeExpiredBannedIdentities() {
  try {
    const result = await pool.query('DELETE FROM banned_identities WHERE expires_at <= NOW()');
    return result.rowCount || 0;
  } catch (err) {
    console.error('[ban-tombstone] purge failed:', err.message);
    return 0;
  }
}

// Nothing schedules this, so signups trigger it, at most once an hour, not awaited.
const PURGE_INTERVAL_MS = 60 * 60 * 1000;
let lastPurgeAt = 0;

function maybePurgeExpired(now = Date.now()) {
  if (now - lastPurgeAt < PURGE_INTERVAL_MS) return false;
  lastPurgeAt = now;
  purgeExpiredBannedIdentities().catch(() => {});
  return true;
}

// The free first week is once per identity (migration 076).
const GRACE_IDENTITY_RETENTION_DAYS = 365;

function graceDigests({ email, oauthProvider, oauthId } = {}) {
  const canonicalMail = typeof email === 'string' ? normalizedAddress(email.trim()) : '';
  // Apple's placeholder comes from the Apple subject, which the oauth digest covers.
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

// The address a row proved, never one it merely holds.
function provenAddressOf(user) {
  if (!user) return null;
  return user.verified_email || (user.email_verified === true ? user.email : null);
}

// After the commit and best-effort: it must never stop a deletion. Uses the proved address, or a
// squatter could mark a stranger's mailbox.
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

// Triggered by signups, like the ban purge.
let lastGracePurgeAt = 0;
function maybePurgeExpiredGrace(now = Date.now()) {
  if (now - lastGracePurgeAt < PURGE_INTERVAL_MS) return false;
  lastGracePurgeAt = now;
  purgeExpiredGraceIdentities().catch(() => {});
  return true;
}

// Column widths, except the password (longer ones may exist) and interests (double what the picker
// can reach).
const MAX_NAME = 255;
const MAX_EMAIL = 255;
const MAX_PHONE = 20;
const MAX_SEARCH_QUERY = 255;
const MAX_AVATAR_URL = 255;
const MAX_PASSWORD = 1024;
const MAX_INTERESTS = 30;
const MAX_INTEREST_LEN = 40;
// The column is TEXT, so this is the only bound.
const MAX_BIO = 200;

// sanitizeArray strips markup and bounds nothing.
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

router.put('/profile',
  [
    // Shape first: trim() turns {"name": {}} into the stored text "[object Object]".
    freeText(body('name').optional({ nullable: true }), 'name')
      .isLength({ min: 1, max: MAX_NAME }).withMessage(`Name must be 1-${MAX_NAME} characters`),
    // Same treatment as name: shape -> trim -> stripHtml -> trim, then the ceiling.
    freeText(body('bio').optional({ nullable: true }), 'bio')
      .isLength({ max: MAX_BIO }).withMessage(`Bio must be ${MAX_BIO} characters or fewer`),
    // As in signup and login, or v.ictim@gmail.com could shadow victim@gmail.com.
    body('email').optional({ nullable: true })
      .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long')
      .isEmail().withMessage('Valid email required')
      .normalizeEmail(EMAIL_FORM)
      .isLength({ max: MAX_EMAIL }).withMessage('Email address is too long'),
      // The disposable-domain rule is in the handler, because it only applies to a change.
    body('phone').optional({ nullable: true, checkFalsy: true }).trim()
      .isMobilePhone().withMessage('Invalid phone number')
      .isLength({ max: MAX_PHONE }).withMessage('Phone number is too long'),
    interestsRule,
    // Optional: Google and Apple accounts have no password.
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
      if (rejectInvalid(req, res)) return;

      const { name, email, phone, interests, bio, current_password, new_password } = req.body;

      // A chain runs per element and leaves an array an array, which bcrypt throws on.
      for (const [field, value] of Object.entries({ name, email, phone, bio, current_password, new_password })) {
        if (value !== undefined && value !== null && typeof value !== 'string') {
          return res.status(400).json({ error: `Invalid ${field.replace('_', ' ')}` });
        }
      }

      // UGC text filter on display name (Apple 1.2).
      if (name && rejectIfProfaneName(res, name)) return;

      // Another person reads it, so it is screened too, on the whole list (Apple 1.2).
      if (bio && rejectIfProfane(res, bio)) return;

      // Moderators read these.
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

      const userResult = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = userResult.rows[0];

      // The account may have changed since middleware/auth.js read it.
      if (currentTokenVersion(user) !== currentTokenVersion(req.user)) {
        return res.status(401).json({ error: 'Session expired, please sign in again' });
      }

      // The password is asked for when the address, number or password changes, and checked
      // whenever one is sent.
      const movesAddress = Boolean(email) && String(email).trim() !== sanitizedAddress(user.email);
      const movesPhone = (req.body.phone === null && Boolean(user.phone))
        || (Boolean(phone) && canonicalPhone(phone) !== canonicalPhone(user.phone));
      const passwordSent = typeof current_password === 'string' && current_password.length > 0;
      if (user.password && (movesAddress || movesPhone || new_password || passwordSent)) {
        // Anyone holding a token could guess the password here.
        const lockedMs = proofFailures.lockedFor(user.id);
        if (lockedMs > 0) return tooManyProofs(res, lockedMs);
        const validPassword = await bcrypt.compare(
          typeof current_password === 'string' ? current_password : '',
          user.password
        );
        if (!validPassword) {
          proofFailures.record(user.id);
          // Without reauthRequired the client treats a 401 as a dead session.
          return res.status(401).json({ error: 'Current password is incorrect', reauthRequired: 'password' });
        }
        proofFailures.clear(user.id);
      } else if (new_password) {
        return res.status(400).json({ error: 'This account signs in with Google or Apple and has no password.' });
      }

      const changingEmail = Boolean(email) && String(email).trim() !== sanitizedAddress(user.email);
      if (changingEmail) {
        // Only on a change: the form sends the current address on every save.
        if (isDisposableEmail(email)) {
          return res.status(400).json({ error: 'Temporary email addresses cannot be used. Use an address you keep.' });
        }
        // Nothing proves the caller owns the new address, and sign-up never takes a row back once
        // it has an oauth_provider.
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

        // As in routes/auth.js: a plain LOWER() match would let two accounts own one Gmail mailbox.
        const { canonicalEmail, EMAIL_CANONICAL_SQL } = require('./auth');
        const emailCheck = await pool.query(
          `SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id != $2
              OR ${EMAIL_CANONICAL_SQL} = $3 AND id != $2`,
          [email, req.user.id, canonicalEmail(email)]
        );
        if (emailCheck.rows.length > 0) {
          return res.status(400).json({ error: 'Email is already in use' });
        }

        // Without this a banned person could sign up with a new address and move the account onto the old one.
        if (await rejectIfBannedIdentity(res, { email })) return;
      }

      // Contact sync finds people by this number, and nothing verifies it, so somebody could type a
      // stranger's and collect their friend requests.
      const clearPhone = req.body.phone === null && Boolean(user.phone);
      const changingPhone = Boolean(phone) && canonicalPhone(phone) !== canonicalPhone(user.phone);
      if (changingPhone) {
        // Contact search would otherwise lead to whoever typed the number first.
        if (user.email_verified === false || req.user.email_verified === false) {
          return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
        }

        if (!user.password && !hasFreshSession(req)) {
          return res.status(401).json({
            error: 'For your security, sign in again before changing your phone number.',
            reauthRequired: 'reauth',
          });
        }

        // The 409 below says a number is registered, so it is metered like contact sync.
        if (phoneChangeAttempts.lockedFor(req.user.id) > 0) {
          return res.status(429).json({ error: 'You have changed your phone number several times already. Try again later.' });
        }
        phoneChangeAttempts.record(req.user.id);

        // A banned account's number stays banned. After the metering, so this cannot be used to ask
        // which are.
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

      let hashedPassword = null;
      if (new_password) {
        hashedPassword = await bcrypt.hash(new_password, SALT_ROUNDS);
      }

      // A new address is unverified until confirmed. phone_hash moves with the number.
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
        // Only on a real change, so an unchanged save never rewrites a stored address.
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

      // The old address is recorded as having used its free week, in the same transaction.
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

      // The refresh token too, or this device is signed out a day later.
      if (name && !hashedPassword) {
        refreshLiveIdentity(req.app.get('io'), req.user.id, { name: result.rows[0].name });
      }

      const replacement = hashedPassword ? await issueSession(result.rows[0]) : null;
      const { token_version: _tv, ...safeUser } = result.rows[0];
      res.json({
        user: safeUser,
        ...(replacement || {}),
        // Unverified again, so say so before the next call is an unexplained 403.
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

// Turning this on writes users.phone_hash and turning it off erases it, so only people who asked to
// be found have one.
router.put('/phone-discovery',
  scalarOnly(body('enabled'), 'enabled').isBoolean().withMessage('enabled must be true or false'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      // isBoolean() accepts the strings too.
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

// The app asks no analytics question on screen.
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
      if (rejectInvalid(req, res)) return;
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

// Only the exact words and a JSON true or false, so what is stored is what the switch showed.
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
      if (rejectInvalid(req, res)) return;
      // NULL keeps the stored value, so a field not sent is not written.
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

router.get('/stats', async (req, res) => {
  try {
    const userId = req.user.id;

    const zone = validTimeZone(req.query.tz)
      || validTimeZone(await recipientZone(userId))
      || 'UTC';
    // Node and Postgres carry separate zone tables, so one may not know the other's name.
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

    // Together, not one after another.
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

    // Days in a row with a message or a plan joined, back from today.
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
      if (rejectInvalid(req, res)) return;

      // Before charging: a term that cannot match is not a probe.
      const term = String(req.query.q).normalize('NFKC').replace(/\s+/g, ' ').trim();
      if (!term) return res.json({ users: [] });

      // Charged per request, hit or miss, before the query.
      if (!searchProbeBudget.allow(req.user.id)) {
        return res.json({ users: [] });
      }

      // ILIKE wildcards have to be escaped, not interpolated.
      const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`);
      const searchTerm = `%${escaped}%`;
      const prefixTerm = `${escaped}%`;

      // No banned accounts. Exact names first, or twenty rows could miss the person.
      const result = await pool.query(
        // An oversized avatar comes back NULL and the app draws the first letter.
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

// Flock mates, by plans shared.
router.get('/suggested', async (req, res) => {
  try {
    const result = await pool.query(
      // Grouped by id alone, so Postgres does not sort the 600 KB images.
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

// NULL is what a new account has, and every reader draws the initial.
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
    scalarOnly(body('url'), 'URL').trim()
      .isLength({ max: MAX_AVATAR_URL }).withMessage('Avatar URL is too long')
      // http as well as https: a local build names its API over plain http.
      .isURL({ protocols: ['https', 'http'], require_protocol: true, require_tld: false }).withMessage('Valid URL required'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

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

router.put('/payment-methods',
  [
    scalarOnly(body('venmo_username').optional({ nullable: true }), 'Venmo username')
      .trim().isLength({ max: 50 })
      .withMessage('Venmo username too long')
      .matches(/^[a-zA-Z0-9_-]*$/).withMessage('Venmo username can only contain letters, numbers, hyphens, and underscores'),
    scalarOnly(body('cashapp_cashtag').optional({ nullable: true }), 'Cash App cashtag')
      .trim().isLength({ max: 50 })
      .withMessage('Cash App cashtag too long')
      .matches(/^[a-zA-Z0-9_]*$/).withMessage('Cashtag can only contain letters, numbers, and underscores'),
    // The only free-text handle, and routes/billing.js shows it on other people's screens.
    freeText(body('zelle_identifier').optional({ nullable: true }), 'Zelle identifier')
      .isLength({ max: 255 })
      .withMessage('Zelle identifier too long')
      // Shown to others, so a link here would be phishing in the app's own voice.
      .custom((v) => {
        if (typeof v === 'string' && /[\/\\]|www\.|https?:/i.test(v)) {
          throw new Error('A Zelle identifier is an email address or phone number, not a link.');
        }
        return true;
      }),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { venmo_username, cashapp_cashtag, zelle_identifier } = req.body;

      // After freeText, so the wordlist reads what is stored. The other two are assigned handles
      // with a fixed character set.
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
    // An upsert merges against the row under its lock, so overlapping saves each land.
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

// The person's own data, with no moderation state or predictions. A password account sends it
// again, in a header so it stays out of logs; others need a recent sign-in. Checked before the
// hourly count, so a thief cannot use up the exports.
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
// The privacy policy names this exception and its period.
const EXPORT_REPORT_COPY_NOTE =
  'Also left out on purpose: while a report about a message you sent is being handled, ' +
  'Flock may keep a copy of that message, including after its plan is deleted, ' +
  `until the last report about it has been closed for ${EVIDENCE_RETENTION_DAYS} days. ` +
  'That copy is not in this file, because finding it here would tell you somebody had reported you.';

// One over the cap, so a cut-off list can say so.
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
      // phone_hash must not be here: it is a keyed digest, not something the user gave us.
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

    // After the proof, so an unproven token cannot use up the owner's quota.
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

    const venueOptions = await exportRows(
      `SELECT flock_id, venue_name, venue_id, created_at
         FROM flock_venue_options WHERE added_by = $1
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

    // A withheld bill (migration 089) is listed with its figures null: the share may hold somebody
    // else's budget answer.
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

    // When the caller stood the alert down (migration 084). The privacy policy names it.
    const sosAlerts = await exportRows(
      `SELECT latitude, longitude, contacts_alerted, contact_recipients, created_at, withdrawn_at
         FROM emergency_alerts WHERE user_id = $1
        ORDER BY created_at ASC, id ASC LIMIT $2`,
      [userId], EXPORT_ROW_CAP
    );

    // No screen creates a story, but the API can.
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

    // The message on a pending friend request (migration 142) is in no other section.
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

    const surveyRow = await pool.query(
      `SELECT before_count, last_month_count, answered_at
         FROM outing_survey WHERE user_id = $1 AND answered_at IS NOT NULL`,
      [userId]
    );

    const venueClaimRow = await pool.query(
      `SELECT business_name, location, google_place_id, created_at, expires_at
         FROM venue_link_claims WHERE user_id = $1`,
      [userId]
    );

    const truncatedSections = [];
    const section = (name, r) => { if (r.truncated) truncatedSections.push(name); return r.rows; };

    const payload = {
      export_format: {
        version: 1,
        product: 'Flock',
        generated_at: new Date().toISOString(),
        // What is absent and why.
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
        // The client refuses to deliver a file carrying image data (services/dataExport.js).
        ...(typeof account.profile_image_url === 'string' && account.profile_image_url.startsWith('data:')
          ? { profile_image_url: null, profile_photo_omitted: true }
          : { profile_image_url: account.profile_image_url || null }),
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
        phone_discoverable: account.phone_discoverable ?? false,
        phone_discoverable_at: account.phone_discoverable_at ?? null,
        // Why this account had no free first week (migration 076).
        grace_forfeited: account.grace_forfeited ?? false,
        friend_code: account.friend_code ?? null,
        birdie_ai_consent_at: account.birdie_ai_consent_at ?? null,
        birdie_ai_consent_copy: account.birdie_ai_consent_copy ?? null,
        roost_ai_consent_at: account.roost_ai_consent_at ?? null,
        analytics_opt_out: account.analytics_opt_out ?? false,
        // Choices the user made, so theirs to see.
        invites_friends_only: account.invites_friends_only ?? null,
        show_in_suggestions: account.show_in_suggestions ?? null,
        created_at: account.created_at,
        updated_at: account.updated_at,
      },
      settings: settingsRow.rows[0]?.settings || {},
      availability: availabilityRow.rows[0] || null,
      survey_answer: surveyRow.rows[0] || null,
      venue_claim_waiting: venueClaimRow.rows[0] || null,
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
      venue_suggestions: section('venue_suggestions', venueOptions),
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

    // Kept out of every cache.
    res.setHeader('Content-Disposition', 'attachment; filename="flock-data-export.json"');
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  } catch (err) {
    console.error('Export data error:', err);
    // A failure on our side hands the slot back.
    if (res.locals.exportMetered) exportRequests.forgive(req.user.id);
    res.status(500).json({ error: 'Failed to export your data' });
  }
});

// Locked in id order, because deleting a plan touches the same rows the other way round.
const ACCOUNT_FLOCK_LOCKS_SQL = `SELECT id FROM flocks
   WHERE id IN (SELECT id FROM flocks WHERE creator_id = $1
        UNION SELECT flock_id FROM flock_members WHERE user_id = $1
        UNION SELECT flock_id FROM messages WHERE sender_id = $1
        UNION SELECT flock_id FROM venue_votes WHERE user_id = $1
        UNION SELECT flock_id FROM flock_venue_options WHERE added_by = $1
        UNION SELECT m.flock_id FROM emoji_reactions r JOIN messages m ON m.id = r.message_id WHERE r.user_id = $1
        UNION SELECT flock_id FROM budget_submissions WHERE user_id = $1
        UNION SELECT flock_id FROM bill_splits WHERE paid_by = $1
        UNION SELECT b.flock_id FROM bill_split_shares s JOIN bill_splits b ON b.id = s.bill_id WHERE s.user_id = $1
        UNION SELECT flock_id FROM flock_invite_links WHERE created_by = $1
        UNION SELECT flock_id FROM pinned_messages WHERE pinned_by = $1
        UNION SELECT flock_id FROM guest_rsvps WHERE retired_user_id = $1)
   ORDER BY id
   FOR UPDATE`;

// Deleting a plan with money owed is refused, but deleting an account cannot be (Apple 5.1.1(v)),
// so the plan goes to somebody else first. Returns the heir.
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

// Locked in id order, so two people who reported each other can delete at once without a deadlock.
const ACCOUNT_REPORT_LOCKS_SQL = `SELECT id FROM content_reports
   WHERE reporter_id = $1 OR reported_user_id = $1
   ORDER BY id
   FOR UPDATE`;

// Clears whichever side names the account and leaves the other name.
const DEATTRIBUTE_REPORTS_SQL = `UPDATE content_reports
    SET reporter_id = NULLIF(reporter_id, $1),
        reported_user_id = NULLIF(reported_user_id, $1)
  WHERE reporter_id = $1 OR reported_user_id = $1`;

// Otherwise a checkout could save a Stripe customer after the deletion looked for one, and bill a
// card for an account that is gone.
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

// Irreversible; required by Apple 5.1.1(v) and Google Play. Cascades delete the person's content,
// except plans HAND_ON_OWED_PLANS_SQL hands on.
async function deleteAccount(req, res) {
  // The finally below releases these on every way out.
  let releaseCheckouts = null;
  try {
    const u = await pool.query(
      // verified_email tells a proved address from a squat. apple_refresh_client_id is who the
      // Apple revocation must be sent as.
      `SELECT id, email, phone, password, oauth_provider, oauth_id, apple_refresh_token, is_banned, banned_at, email_verified, verified_email, apple_refresh_client_id
         FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (u.rows.length === 0) return res.status(404).json({ error: 'Account not found' });
    const account = u.rows[0];

    // Deletion stays reachable, which Apple 5.1.1(v) requires.
    if (account.password) {
      // The same ceiling as PUT /profile.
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

    // Abort if a configured revocation fails: the row holds the only refresh token. Unconfigured is
    // reported after the commit.
    let appleRevoked = false;
    let appleNotRevoked = false;
    if (u.rows[0].oauth_provider === 'apple' && u.rows[0].apple_refresh_token && appleAuthConfigured()) {
      let revoked = false;
      // Apple refuses a token revoked as any client but the one it was issued to. NULL is the app.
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

    // Deleting the Stripe customer cancels a web subscription. If that fails, refuse: the row is
    // the only record of which customer. App Store ones are theirs to stop.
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
      // Saved at once, or a failure below leaves the account pointing at a deleted Stripe customer.
      try {
        await pool.query('UPDATE users SET stripe_customer_id = NULL WHERE id = $1 AND stripe_customer_id = $2::text', [req.user.id, stripeCustomer]);
      } catch (err) {
        console.error('[users] could not forget a cancelled Stripe customer during deletion:', err?.message || err);
        return res.status(503).json({ error: 'Your Flock Pro web subscription was cancelled, but the account could not be deleted just now. Please try again in a minute.', code: 'SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT' });
      }
    }

    // One Roost plan may have ended before the next customer failed.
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

    // Evidence behind a CyberTipline report must be kept for a year (18 U.S.C. § 2258A(h)), so it
    // is exported first: MODERATION-LEGAL.md, step 2.

    // Members are told, as DELETE /api/flocks/:id tells them.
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
      // A failed notification must never stop a deletion.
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

      // First in the transaction, in id order.
      await client.query(ACCOUNT_FLOCK_LOCKS_SQL, [req.user.id]);

      // Before the DELETE whose cascade would take them.
      const kept = await client.query(HAND_ON_OWED_PLANS_SQL, [req.user.id]);
      handedOn = new Map(((kept && kept.rows) || []).map((r) => [r.id, { id: r.heir_id, name: r.heir_name }]));

      // In id order (ACCOUNT_REPORT_LOCKS_SQL).
      await client.query(ACCOUNT_REPORT_LOCKS_SQL, [req.user.id]);

      // messages.sender_id is ON DELETE SET NULL, so they are deleted here.
      await client.query('DELETE FROM messages WHERE sender_id = $1', [req.user.id]);

      // What other people wrote in these plans goes with them.
      await client.query(PRESERVE_REPORTED_HOSTED_CONTENT_SQL, [req.user.id]);

      // Read again under the lock: a ban may have landed since, and must still leave its tombstone.
      const locked = await client.query(
        `SELECT id, email, phone, password, oauth_provider, oauth_id, apple_refresh_token, is_banned, banned_at, email_verified, verified_email, apple_refresh_client_id
           FROM users WHERE id = $1 FOR UPDATE`,
        [req.user.id]
      );
      // If the row is gone, the DELETE below answers 404.
      const banState = locked.rows[0] || account;
      wasBanned = Boolean(banState.is_banned);
      if (wasBanned) {
        tombstoned = await recordBannedIdentity(client, banState);
      }

      // Under the account's lock, so a report filed meanwhile is kept. Reports first, then the
      // account, as a moderator's action does.
      await client.query(DEATTRIBUTE_REPORTS_SQL, [req.user.id]);
      await client.query('UPDATE moderation_actions SET target_user_id = NULL WHERE target_user_id = $1', [req.user.id]);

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
              // Not "nothing was changed" once a Roost plan has been cancelled.
              : roostCancelled
                ? 'Your Roost subscription was cancelled, but the account could not be deleted just now. Please try again in a minute.'
                : "We couldn't finish deleting your account just now. Nothing was changed. Please try again in a minute.",
        // The Apple sentence names no plan and is the one shown when both ran.
        ...(!appleRevoked && (stripeClosed || roostCancelled) ? { code: 'SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT' } : {}),
      });
    } finally {
      client.release();
      // A checkout waiting on this may run now.
      releaseCheckouts();
      releaseCheckouts = null;
    }

    // A socket signs in once and would stay subscribed. After the commit, so a rollback disconnects
    // nobody.
    const io = req.app.get('io');
    revokeUserSessions(io, req.user.id);

    // Not awaited: an alert must not hold or fail a finished deletion.
    if (appleNotRevoked) alertAppleTokenNotRevoked();

    // After the commit, and it can never fail the deletion.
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

    // recordBannedIdentity can decline to write, so say what happened.
    console.log(`Account deleted: user ${req.user.id}${wasBanned ? (tombstoned ? ' (banned, tombstoned)' : ' (banned, NOT tombstoned)') : ''} at ${new Date().toISOString()}`);

    if (wasBanned) maybePurgeExpired();

    res.json({ message: 'Account deleted' });

    // Only for plans that have not happened yet, and it cannot fail the deletion.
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
    // Work continues after the 200, and a throw there must not answer twice.
    if (!res.headersSent) res.status(500).json({ error: 'Failed to delete account' });
  } finally {
    // Every way out releases the checkout queues.
    if (releaseCheckouts) releaseCheckouts();
  }
}

module.exports = router;

// For routes/guest.js, which stores the digest of the address a web plan was started from.
module.exports.identityDigest = identityDigest;
module.exports.isIdentityBanned = isIdentityBanned;
module.exports.rejectIfBannedIdentity = rejectIfBannedIdentity;
// routes/auth.js calls this after each account it creates.
module.exports.forfeitGraceIfReturning = forfeitGraceIfReturning;
module.exports.recordGraceSpentIdentity = recordGraceSpentIdentity;
module.exports.purgeExpiredGraceIdentities = purgeExpiredGraceIdentities;
module.exports.__testing = {
  cardProbeBudget,
  // Tests reset these.
  resetCardProbeBudget: () => cardProbeBudget.reset(),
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
  ACCOUNT_REPORT_LOCKS_SQL,
  DEATTRIBUTE_REPORTS_SQL,
  // So a scripted harness can answer it by identity rather than by pattern.
  HAND_ON_OWED_PLANS_SQL,
};
