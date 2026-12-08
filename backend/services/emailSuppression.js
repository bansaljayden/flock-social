// ---------------------------------------------------------------------------
// The do-not-mail list, and the one place that reads it.
// ---------------------------------------------------------------------------
// This has to sit on the SEND PATH, not on a screen. A suppression list that
// only the dashboard consults is a suppression list that the Monday digest
// sweep, the waitlist confirmation and every future sender walk straight past,
// and each of them is a separate place to forget. So the check lives inside
// services/emailService.js sendEmail(), which every outbound message in the
// codebase already goes through, and this module is what that check calls.
//
// FAIL OPEN, DELIBERATELY. If the database is unreachable, this answers "not
// suppressed" and mails. The alternative is a Postgres blip silently swallowing
// a password reset and an SOS alert to a minor's parent, which is a far worse
// failure than one message to an address that had bounced. The read is logged
// when it fails so the blip is visible.
//
// The cache exists because the digest sweep asks once per venue in a loop and
// the SOS path asks while somebody is in trouble. Entries are small, the TTL is
// short, and a suppression that arrives mid-TTL costs at most one more send.
// ---------------------------------------------------------------------------
const pool = require('../config/database');

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5000;

// Reasons that stop everything, versus the one that stops optional mail only
// (OPTIONAL_CATEGORIES below). An address that does not exist cannot receive a
// password reset either; an address whose owner unsubscribed from the waitlist
// still needs to be able to reset their password.
const HARD_REASONS = new Set(['bounce', 'complaint']);
const VALID_REASONS = new Set(['bounce', 'complaint', 'unsubscribe']);

// THE ONE CATEGORY NO SUPPRESSION STOPS, AND WHY.
//
// A trusted contact is a third party who never signed up. Their address is on
// file because a teenager typed it into a safety screen and named them as the
// person to reach if something goes wrong. Two things could otherwise put that
// address on this list and silently disarm the SOS button:
//
//   * a hard bounce, which is a DELIVERABILITY signal and not a consent
//     signal. It says the last attempt failed. It does not say the person
//     refuses to hear from us, and a mailbox that was full or a server that
//     was misconfigured in March is not evidence about tonight.
//   * a complaint, which arrives from a marketing message. A parent hitting
//     "spam" on a Monday venue digest has refused the digest. They have not
//     refused an ambulance.
//
// So the emergency path is allowed through both. The cost of being wrong in
// this direction is one message to a dead address, which costs a fraction of a
// deliverability point. The cost of being wrong in the other direction is an
// emergency alert that is never sent and never seen to fail, on the one route
// in this codebase where nobody gets a second attempt. Those are not
// comparable, so this is not a close call.
//
// THE BOUNDARY IS DELIBERATELY NARROW. 'emergency' is the SOS route in
// routes/safety.js and nothing else. Not the safety test email, not the
// share-my-location email, not password reset, not verification. Everything
// else keeps obeying a hard bounce, because the argument above is an argument
// about an emergency and generalises to nothing.
// If a second caller ever wants this category, it needs the same argument made
// about it in writing, here, first.
//
// THE SECOND CALLER, and the argument for it. POST /api/safety/alert/cancel,
// the stand-down, mails an all-clear to exactly the contacts who were sent the
// alert. It belongs here for a reason narrower than the first one rather than
// broader: an address that bypassed this list to receive "your child needs
// help" must not then obey it and be left holding that message with no way to
// learn it is over. Sending the alarm and swallowing the all-clear is the worst
// of the three possible behaviours, worse than swallowing both, because it
// leaves a parent acting on an emergency that has already ended. The bypass is
// what created that obligation, so the bypass has to cover both halves of it.
//
// It generalises no further than the first one did. The stand-down carries no
// location, writes no row, and can only be sent by the account that sent a real
// alert inside the last six hours, so it cannot be used to reach a suppressed
// address with anything a suppressed address did not already receive.
//
// THAT LAST CLAUSE IS A CLAIM ABOUT ANOTHER FILE, so it is worth saying which
// line holds it up. It is not the six-hour window and it is not the
// delivered-alert requirement, both of which only establish that SOME alarm
// went out. It is the recipient filter: the stand-down mails the addresses that
// were on the list when the alert went out, and it reads
// trusted_contacts.email_set_at to decide that. The obvious column, created_at,
// is a fact about the ROW, and PUT /api/safety/contacts/:id rewrites an
// address in place without moving it. Reading created_at there made the
// sentence above false in one move: add a contact, raise a real SOS, edit that
// contact to a suppressed address, stand down. Migration 052 is the column and
// the reasoning. If that filter is ever loosened, this exception is what gets
// loosened with it.
//
// WHAT PAYS FOR THIS. Bypassing the list means the user is the only person who
// can notice a broken contact address, so the Safety screen has to tell them.
// GET /api/safety/contacts marks a contact whose address is on this list and
// App.js renders that beside the contact, which is the actionable form of the
// problem: the fix is a working address, not a swallowed alert.
//
// The privacy policy states this exception in the same words
// (website/PrivacyPolicy.js, "Email, and how to stop it"). If this constant
// changes, that page changes in the same commit.
const EMERGENCY_CATEGORY = 'emergency';

// OPTIONAL MAIL, WHICH AN UNSUBSCRIBE STOPS.
//
// The privacy policy defines it by what it is not: "Transactional email keeps
// your account working: the verification link at sign-up, a password reset you
// asked for, and SOS alerts to your trusted contacts." Everything else is
// optional, and "every message carries an unsubscribe link that works without
// signing in" (website/PrivacyPolicy.js, "Email, and how to stop it").
//
// 'marketing' is the waitlist mail and the Monday digest. 'location_share' is
// the share-my-location email in routes/safety.js, which went out as
// 'transactional': an address somebody typed into their Safety screen got mail
// about that person's whereabouts with no way to stop it, and an unsubscribe
// could not reach it because an unsubscribe only ever stopped marketing. That
// email now carries a stop link (routes/unsubscribe.js, /location-share), and
// this list is what makes the link mean something on the next send.
//
// ONE ROW STOPS BOTH, DELIBERATELY. The stop link writes the same 'unsubscribe'
// row the waitlist link writes, so the waitlist link now stops location emails
// too and the location link stops announcements, and both pages say so. That is
// the policy's own model: unsubscribing writes the address to the do-not-mail
// list, and the only things it does not stop are "a password reset or an SOS
// alert, because those are not lists you are on". A second record per kind of
// email would be a second table holding a third party's address, one the
// delete-account page and the policy do not name, to keep a distinction the
// policy never promised.
//
// An SOS is never optional. checkSendAllowed answers 'emergency' before it
// reads this list at all.
const LOCATION_SHARE_CATEGORY = 'location_share';
// 'activity' is the email sent in place of a notification that found no phone
// to ring: a friend request, or an invite to a plan (services/noDeviceEmail.js).
// Neither keeps an account working, so the policy's own definition makes it
// optional, and its stop link (routes/unsubscribe.js, /activity) writes the
// same row the other two links write.
const ACTIVITY_CATEGORY = 'activity';
const OPTIONAL_CATEGORIES = new Set(['marketing', LOCATION_SHARE_CATEGORY, ACTIVITY_CATEGORY]);

// One normalisation for the read and the write, so "Jay@Example.com " and
// "jay@example.com" cannot end up as two rows, one of which is never matched.
// Case folding stops at the domain boundary for nobody: RFC 5321 says the local
// part is the receiving server's business, but every provider Flock actually
// mails treats it case-insensitively, and the alternative here is a suppression
// row that the next send misses because the person capitalised their name.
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

// The question the send path actually asks. `category` is 'marketing' for the
// Monday digest and the waitlist mail, 'location_share' for the
// share-my-location email, 'emergency' for the SOS alert and its stand-down and
// nothing else, and 'transactional' for everything in between (verification,
// password reset, moderation alerts). A hard bounce or a complaint blocks every
// category but 'emergency'; an unsubscribe blocks the optional ones.
//
// Returns { blocked: false } or { blocked: true, reason }.
async function checkSendAllowed(addr, category = 'transactional') {
  // Asked BEFORE the lookup, so an emergency does not wait on a database read
  // it is going to ignore. See EMERGENCY_CATEGORY above for the whole
  // argument; the short version is that a bounce is a deliverability fact and
  // an SOS is not a subscription.
  if (category === EMERGENCY_CATEGORY) return { blocked: false, bypassed: true };
  const reason = await suppressionReason(addr);
  if (!reason) return { blocked: false };
  if (HARD_REASONS.has(reason)) return { blocked: true, reason };
  if (OPTIONAL_CATEGORIES.has(category)) return { blocked: true, reason };
  return { blocked: false };
}

// Record a suppression. Upserts, and the reason only ever gets STRONGER: an
// address that stopped existing does not start existing again because somebody
// later clicked an unsubscribe link from an old message. Order is bounce,
// then complaint, then unsubscribe.
// Returns true when the row is in place. Never throws.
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

// ---------------------------------------------------------------------------
// THE WAY BACK OFF THE LIST, which did not exist.
// ---------------------------------------------------------------------------
// An earlier change audited this whole channel as one system and found that nothing in
// the codebase could DELETE a row from email_suppressions. Not an admin route,
// not a script, not a self-service page. Every path into the table is one-way,
// and the reason stronger only ever wins.
//
// That is not a theoretical corner. The two ways an ordinary person lands on
// this list with a HARD reason are common:
//
//   * a bounce that was classified permanent when it was not. A mailbox over
//     quota, a receiving server misconfigured for an afternoon, a corporate
//     filter answering 550 for a message it disliked. Resend reports the class
//     and routes/emailWebhook.js believes it, correctly, because believing it
//     is the whole point of a suppression list.
//   * a spam complaint on a message the person asked for. People press the
//     spam button on verification emails constantly; it is how a lot of
//     mailboxes are tidied. That single press blocks every future
//     transactional message to the address.
//
// After either one, that person cannot verify their email and cannot reset
// their password. Their address is their only account identifier, there is no
// route in this codebase that changes an account's email address, and changing
// it would require signing in, which is the thing they cannot do. They are
// locked out permanently, and the only signal anyone gets is a log line, which
// is why services/emailService.js now raises a named alarm on exactly this.
//
// This function is the operator's undo. It is deliberately NOT reachable from
// any public surface: taking an address off a do-not-mail list is a promise
// somebody has to make on purpose, and a self-service button would let anybody
// clear a complaint that a real person filed. The admin route that calls it is
// the handoff written up alongside this change.
//
// Returns true when the address is no longer suppressed, including when it
// never was. Never throws.
async function unsuppress(addr) {
  const key = normalizeAddress(addr);
  if (!key) return false;
  try {
    const r = await pool.query('DELETE FROM email_suppressions WHERE email = $1', [key]);
    // The cache is what the send path actually reads, and its TTL is five
    // minutes. Clearing the entry here is what makes the undo take effect on
    // the next send rather than on the next cache expiry.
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

// ---------------------------------------------------------------------------
// ONE PUSH PER LOCKED-OUT ADDRESS (migration 139).
// ---------------------------------------------------------------------------
// services/emailService.js pages the admins when this list refuses a
// transactional email. The page is once a day per condition, so one bounced
// address that something mails daily produced the same push every day. These
// two record and read that the admins were already told about THIS address.
//
// Both fail toward another push: a failed read answers "not told", and a
// failed write leaves the column NULL. A repeated push costs a glance; a
// lockout nobody hears about costs a person their account.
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
