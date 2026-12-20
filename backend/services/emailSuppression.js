// The do-not-mail list, and the one place that reads it.
const pool = require('../config/database');

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5000;

// Reasons that stop everything, versus the one that stops optional mail only
// (OPTIONAL_CATEGORIES below).
const HARD_REASONS = new Set(['bounce', 'complaint']);
const VALID_REASONS = new Set(['bounce', 'complaint', 'unsubscribe']);

// The second caller, and the argument for it. POST /api/safety/alert/cancel,
// the stand-down, mails an all-clear to exactly the contacts who were sent the
// alert. It belongs here for a reason narrower than the first one rather than
// broader: an address that bypassed this list to receive "your child needs
// help" must not then obey it and be left holding that message with no way to
// learn it is over. Sending the alarm and swallowing the all-clear is the worst
// of the three possible behaviours, worse than swallowing both, because it
// leaves a parent acting on an emergency that has already ended. The bypass is
// what created that obligation, so the bypass has to cover both halves of it.
const EMERGENCY_CATEGORY = 'emergency';

// Everything else is optional, and "every message carries an unsubscribe link that works
// without signing in" (website/PrivacyPolicy.js, "Email, and how to stop it").
const LOCATION_SHARE_CATEGORY = 'location_share';
// 'activity' is the email sent in place of a notification that found no phone to ring: a
// friend request, or an invite to a plan (services/noDeviceEmail.js).
const ACTIVITY_CATEGORY = 'activity';
const OPTIONAL_CATEGORIES = new Set(['marketing', LOCATION_SHARE_CATEGORY, ACTIVITY_CATEGORY]);

// One normalisation for the read and the write, so "Jay@Example.com " and
// "jay@example.com" cannot end up as two rows, one of which is never matched.
function normalizeAddress(addr) {
  if (typeof addr !== 'string') return '';
  return addr.trim().toLowerCase();
}

const cache = new Map(); // normalised address -> { reason, expiresAt }

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return hit.reason; // null means "checked, not suppressed"
}

function cacheSet(key, reason) {
  if (cache.size > CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) if (now > v.expiresAt) cache.delete(k);
    if (cache.size > CACHE_MAX_ENTRIES) cache.clear();
  }
  cache.set(key, { reason, expiresAt: Date.now() + CACHE_TTL_MS });
}

function resetCache() {
  cache.clear();
}

// Returns the suppression reason string, or null when the address may be
// mailed. Never throws.
async function suppressionReason(addr) {
  const key = normalizeAddress(addr);
  if (!key) return null;
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  try {
    const r = await pool.query('SELECT reason FROM email_suppressions WHERE email = $1', [key]);
    const reason = r.rowCount ? r.rows[0].reason : null;
    cacheSet(key, reason);
    return reason;
  } catch (err) {
    // Fail open. See the header: a blocked SOS is worse than a wasted send.
    console.error('[emailSuppression] lookup failed, mailing anyway:', err.message);
    return null;
  }
}

// The question the send path actually asks.
async function checkSendAllowed(addr, category = 'transactional') {
  // Asked BEFORE the lookup, so an emergency does not wait on a database read it is going
  // to ignore.
  if (category === EMERGENCY_CATEGORY) return { blocked: false, bypassed: true };
  const reason = await suppressionReason(addr);
  if (!reason) return { blocked: false };
  if (HARD_REASONS.has(reason)) return { blocked: true, reason };
  if (OPTIONAL_CATEGORIES.has(category)) return { blocked: true, reason };
  return { blocked: false };
}

// Order is bounce, then complaint, then unsubscribe.
async function suppress(addr, reason, detail) {
  const key = normalizeAddress(addr);
  if (!key || !VALID_REASONS.has(reason)) return false;
  const text = typeof detail === 'string' && detail.trim() ? detail.trim().slice(0, 500) : null;
  try {
    await pool.query(
      `INSERT INTO email_suppressions (email, reason, detail)
            VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE
            SET reason = CASE
                  WHEN email_suppressions.reason = 'bounce' OR EXCLUDED.reason = 'bounce' THEN 'bounce'
                  WHEN email_suppressions.reason = 'complaint' OR EXCLUDED.reason = 'complaint' THEN 'complaint'
                  ELSE EXCLUDED.reason END,
                detail = COALESCE(EXCLUDED.detail, email_suppressions.detail),
                updated_at = NOW()`,
      [key, reason, text]
    );
    cache.delete(key);
    return true;
  } catch (err) {
    console.error('[emailSuppression] could not record suppression:', err.message);
    return false;
  }
}

// Every path into the table is one-way, and the reason stronger only ever wins.
async function unsuppress(addr) {
  const key = normalizeAddress(addr);
  if (!key) return false;
  try {
    const r = await pool.query('DELETE FROM email_suppressions WHERE email = $1', [key]);
    // The cache is what the send path actually reads, and its TTL is five minutes.
    cache.delete(key);
    if (r.rowCount > 0) {
      console.warn(`[emailSuppression] ${key.replace(/^(.).*(@.*)$/, '$1*****$2')} was taken OFF the do-not-mail list. Mail to it resumes now.`);
    }
    return true;
  } catch (err) {
    console.error('[emailSuppression] could not clear suppression:', err.message);
    return false;
  }
}

// services/emailService.js pages the admins when this list refuses a transactional email.
async function lockoutAlarmSent(addr) {
  const key = normalizeAddress(addr);
  if (!key) return false;
  try {
    const r = await pool.query('SELECT alarmed_at FROM email_suppressions WHERE email = $1', [key]);
    return Boolean(r && r.rows && r.rows[0] && r.rows[0].alarmed_at);
  } catch (err) {
    console.error('[emailSuppression] could not read the lockout alarm mark, paging anyway:', err.message);
    return false;
  }
}

async function markLockoutAlarmSent(addr) {
  const key = normalizeAddress(addr);
  if (!key) return false;
  try {
    await pool.query('UPDATE email_suppressions SET alarmed_at = NOW() WHERE email = $1 AND alarmed_at IS NULL', [key]);
    return true;
  } catch (err) {
    console.error('[emailSuppression] could not record the lockout alarm mark:', err.message);
    return false;
  }
}

module.exports = {
  checkSendAllowed,
  suppressionReason,
  suppress,
  unsuppress,
  lockoutAlarmSent,
  markLockoutAlarmSent,
  normalizeAddress,
  resetCache,
  HARD_REASONS,
  VALID_REASONS,
  EMERGENCY_CATEGORY,
  LOCATION_SHARE_CATEGORY,
  ACTIVITY_CATEGORY,
  OPTIONAL_CATEGORIES,
  CACHE_TTL_MS,
};
