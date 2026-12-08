'use strict';
// ---------------------------------------------------------------------------
// A FRIEND REQUEST OR A PLAN INVITE THAT FOUND NO PHONE GOES BY EMAIL.
//
// WHY. A push needs a device token, and an account gets one only after its
// owner says yes to notifications. For everybody else a "wants to be friends"
// or an "invited you" ended as `no-device` in the push ledger and reached
// nobody (read from the ledger, 2026-12-08). A person who is not looking at
// Flock cannot learn that somebody is waiting on them, and those two messages
// are the ones that bring a person back.
//
// WHEN IT RUNS. services/pushHelper.js calls emailInsteadOfPush from the one
// place every push ends, and only for the outcome "this account has no device
// at all". By then the push pipeline has already refused a blocked pair, a
// banned sender and a finished plan, and has not rung anybody who has the app
// open. Nothing here leans on that: every rule below is read again from the
// database, so the catch-up script and a push released hours after it was
// written get the same answer.
//
// THE RULES, each one a refusal:
//   * OFF unless NO_DEVICE_EMAIL_ENABLED=true. Nothing is read or written
//     while it is off.
//   * Two kinds only: friend_request and flock_invite.
//   * STILL TRUE. The request is still pending, or the invite is still an
//     unanswered invite to a plan that has not been called off, finished or
//     started, from somebody who is in it and whom the recipient's own
//     "friends only" choice still lets invite them. Neither account is banned
//     and neither has blocked the other.
//   * NO DEVICE, READ HERE. The push path can also report "nothing sent,
//     nothing failed" for a retry aimed at one device that has since gone, or
//     when the push provider is not running. The email says the account has no
//     phone with notifications on, so that is checked against the device table
//     itself and not taken from the caller.
//   * AN ADDRESS ITS OWNER PROVED. email_verified alone is not that: a profile
//     edit before an earlier change left the flag on for an address nobody confirmed,
//     and accounts older than migration 011 were waved through without a
//     link. So the address the row holds must be the address it proved
//     (verified_email), and the proof must be one that can be pointed at: a
//     confirmation link that was clicked for this address, or a provider
//     sign-up made after confirmation existed. An address that fails this may
//     be a stranger's, and this would be mail about somebody's social life.
//   * NOT ON THE DO-NOT-MAIL LIST, read fresh from the table in the same
//     statement. The shared lookup (services/emailSuppression.js) caches for
//     five minutes and mails anyway when the database cannot answer, which is
//     right for a password reset and wrong for optional mail. Here a failed
//     read is a failed statement, and nothing is sent.
//   * ONE A DAY PER PERSON, whoever is asking and whatever kind. The claim is
//     a row in the push ledger (push_sends, outcome 'emailed'). It is taken
//     under a per-recipient advisory lock, and every rule above is read AGAIN
//     inside that lock, so a device registered, an address changed or a
//     request withdrawn while this call waited its turn is seen. The claim is
//     deleted again if nothing left the building. The ledger is the record the
//     privacy policy already describes: that a notification was sent, no text,
//     thirty days.
//   * A SENDER CANNOT USE IT AS A MAILER. Ten an hour and twenty a day per
//     account, counted in this process like every other allowance here (a
//     restart clears it; the doors that create a request or an invite have
//     their own limits in front of this one). The names in the message are
//     cleaned by the template (templates/noDeviceEmail.js).
//   * OPTIONAL MAIL. Category 'activity', and every message carries the stop
//     link (routes/unsubscribe.js, /activity) as a header and in its last
//     lines.
//
// Never throws. The caller is the push path, and an email that cannot be sent
// must not become an error on a friend request.
// ---------------------------------------------------------------------------
const pool = require('../config/database');
const emailService = require('./emailService');
const { createUserBudget } = require('../utils/probeBudget');
const { inviteBase } = require('../utils/inviteBase');
const { acceptsInvitesFromSql } = require('../utils/invitesAndSuggestions');
const template = require('../templates/noDeviceEmail');

const KINDS = new Set(['friend_request', 'flock_invite']);
const RECIPIENT_WINDOW_HOURS = 24;
const EMAILED = 'emailed';
const SENDER_HOURLY = 10;
const SENDER_DAILY = 20;
const senderBudget = createUserBudget({ name: 'no-device-email-sender', hourly: SENDER_HOURLY, daily: SENDER_DAILY });

function enabled() {
  return String(process.env.NO_DEVICE_EMAIL_ENABLED || '').toLowerCase() === 'true';
}

// The recipient (alias r) is an account in good standing with no device and
// an address it proved. The date is the day after address confirmation went
// live (migration 011): a provider sign-up made from then on recorded the
// address the provider vouched for, and one made before it was grandfathered
// with whatever the row held.
const RECIPIENT_SQL = `r.is_banned IS NOT TRUE
     AND r.email IS NOT NULL
     AND r.email_verified = true
     AND r.verified_email IS NOT NULL
     AND lower(btrim(r.verified_email)) = lower(btrim(r.email))
     AND (EXISTS (SELECT 1 FROM email_verifications ev
                   WHERE ev.user_id = r.id
                     AND ev.used_at IS NOT NULL
                     AND lower(btrim(ev.email)) = lower(btrim(r.email)))
          OR (r.oauth_provider IS NOT NULL AND r.created_at >= TIMESTAMPTZ '2026-08-15 00:00:00+00'))
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = r.id)`;

// The sender (alias s) is in good standing, and neither has blocked the other.
const PAIR_SQL = `s.is_banned IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM user_blocks b
                      WHERE (b.blocker_id = r.id AND b.blocked_id = s.id)
                         OR (b.blocker_id = s.id AND b.blocked_id = r.id))`;

// Returned, not filtered on, so "this address asked us to stop" is told apart
// from "nothing is waiting" in the log and in the catch-up's counts.
const SUPPRESSED_SQL = `EXISTS (SELECT 1 FROM email_suppressions es
                  WHERE es.email = lower(btrim(r.email))) AS suppressed`;

// A request that is still waiting. requester and addressee are read in the
// direction the push was sent: a revived request is rewritten in its new
// asker's direction (routes/friends.js reRequestDeclined), so this holds for
// every door that sends one.
const FRIEND_REQUEST_SQL = `SELECT r.name AS to_name, r.email AS to_email,
         s.name AS from_name, s.friend_code AS from_code,
         ${SUPPRESSED_SQL}
    FROM friendships f
    JOIN users r ON r.id = f.addressee_id
    JOIN users s ON s.id = f.requester_id
   WHERE f.addressee_id = $1::int
     AND f.requester_id = $2::int
     AND f.status = 'pending'
     AND ${RECIPIENT_SQL}
     AND ${PAIR_SQL}
   LIMIT 1`;

// An invite nobody has answered, to a plan that is still on and has not
// started, from somebody who is in it and may still invite this person.
// event_time is a naive UTC column, read the way every other naive window here
// is.
const FLOCK_INVITE_SQL = `SELECT r.name AS to_name, r.email AS to_email,
         s.name AS from_name, fl.name AS plan_name,
         ${SUPPRESSED_SQL}
    FROM flock_members m
    JOIN flocks fl ON fl.id = m.flock_id
    JOIN users r ON r.id = m.user_id
    JOIN users s ON s.id = $2::int
   WHERE m.user_id = $1::int
     AND m.flock_id = $3::int
     AND m.status = 'invited'
     AND fl.status IN ('planning', 'confirmed')
     AND (fl.event_time IS NULL OR fl.event_time > (NOW() AT TIME ZONE 'UTC'))
     AND (fl.creator_id = s.id OR EXISTS (
           SELECT 1 FROM flock_members sm
            WHERE sm.flock_id = fl.id AND sm.user_id = s.id AND sm.status = 'accepted'))
     AND ${acceptsInvitesFromSql('r', '$2')}
     AND ${RECIPIENT_SQL}
     AND ${PAIR_SQL}
   LIMIT 1`;

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('no-device-email:' || $1::text))";

const SEEN_SQL = `SELECT 1 FROM push_sends
   WHERE user_id = $1::int
     AND outcome = 'emailed'
     AND created_at > NOW() - make_interval(hours => $2::int)
   LIMIT 1`;

const CLAIM_SQL = `INSERT INTO push_sends (user_id, push_type, outcome)
  VALUES ($1::int, $2::varchar, 'emailed')
  RETURNING id`;

const RELEASE_SQL = "DELETE FROM push_sends WHERE id = $1::bigint AND outcome = 'emailed'";

function asId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^\d{1,10}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 2147483647 ? n : null;
}

// The one read every decision is made from. `db` is the pool, or the client
// that holds the recipient's lock.
async function readWaiting(db, want) {
  const found = want.kind === 'flock_invite'
    ? await db.query(FLOCK_INVITE_SQL, [want.to, want.from, want.flockId])
    : await db.query(FRIEND_REQUEST_SQL, [want.to, want.from]);
  return found && Array.isArray(found.rows) && found.rows[0] ? found.rows[0] : null;
}

// Why this row is not mailed, or null when it is.
function refusal(row) {
  if (!row) return 'not_waiting';
  if (!emailService.isMailableAddress(row.to_email)) return 'unmailable';
  if (row.suppressed !== false) return 'suppressed';
  return null;
}

// Today's one email for this person: { claimId, row }, or { skipped }. The
// lock is per recipient and lives for this transaction only. Everything is
// read after it is granted, so the row that comes back is the one that was
// true when the claim was written, and a second caller sees the first one's
// claim.
async function claimToday(want) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(LOCK_SQL, [String(want.to)]);
    const row = await readWaiting(client, want);
    const why = refusal(row);
    if (why) {
      await client.query('ROLLBACK');
      return { skipped: why };
    }
    const seen = await client.query(SEEN_SQL, [want.to, RECIPIENT_WINDOW_HOURS]);
    if (seen.rows.length > 0) {
      await client.query('ROLLBACK');
      return { skipped: 'already_today' };
    }
    const claim = await client.query(CLAIM_SQL, [want.to, want.kind]);
    await client.query('COMMIT');
    return { claimId: claim.rows[0].id, row };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function release(claimId) {
  return pool.query(RELEASE_SQL, [claimId])
    .catch((err) => console.warn('[no-device-email] could not release a claim, so this person gets no email for a day:', err.message));
}

// Where the button goes. A friend request opens the asker's own friend link
// when they have one: the iPhone app claims /add/* and opens on their card
// with the button that accepts, and a phone without Flock gets the page that
// gets it there. Everything else opens the web app on the screen the push
// would have opened (services/pushNavigation.js reads both parameters).
// Minted on the host every shared link uses (utils/inviteBase.js), which in
// production is always the public https site.
function linkFor(kind, row, flockId) {
  const web = inviteBase().replace(/\/+$/, '');
  if (kind === 'flock_invite') return `${web}/app?invite=${flockId}`;
  const code = typeof row.from_code === 'string' ? row.from_code.trim() : '';
  if (/^FLOCK-[A-Z0-9]{4,32}$/.test(code)) return `${web}/add/${code}`;
  return `${web}/app?tab=requests`;
}

// What the caller asked for, as ids, or null.
function wanted(userId, data) {
  const kind = data && data.type ? String(data.type) : '';
  if (!KINDS.has(kind)) return { skipped: 'kind' };
  const to = asId(userId);
  const from = asId(data.fromUserId);
  const flockId = kind === 'flock_invite' ? asId(data.flockId) : null;
  if (!to || !from || to === from || (kind === 'flock_invite' && !flockId)) return { skipped: 'ids' };
  return { kind, to, from, flockId };
}

async function emailInsteadOfPush(userId, data = {}) {
  try {
    if (!enabled()) return { skipped: 'off' };
    const want = wanted(userId, data);
    if (want.skipped) return want;
    const { kind, to, from, flockId } = want;

    // A first look without the lock, so the common "nothing to send" costs one
    // statement and no transaction. The answer that counts is the one read
    // under the lock below.
    const early = refusal(await readWaiting(pool, want));
    if (early) return { skipped: early };

    const claim = await claimToday(want);
    if (claim.skipped) return { skipped: claim.skipped };
    const { claimId, row } = claim;

    let keep = false;
    try {
      if (!senderBudget.allow(from)) return { skipped: 'sender_budget' };
      const address = row.to_email.trim();
      const stopUrl = emailService.activityStopUrl(address);
      const input = {
        kind,
        toName: row.to_name,
        fromName: row.from_name,
        planName: row.plan_name,
        link: linkFor(kind, row, flockId),
        stopUrl,
      };
      const result = await emailService.sendEmail({
        to: address,
        // A literal on purpose: __tests__/emailDeliverability.test.js lets a send
        // site name its category only as a string it can read. It is
        // emailSuppression.ACTIVITY_CATEGORY, and a test holds the two equal.
        category: 'activity',
        purpose: kind === 'flock_invite' ? 'a plan invite that found no phone' : 'a friend request that found no phone',
        subject: template.noDeviceEmailSubject(input),
        html: template.renderNoDeviceEmailHtml(input),
        text: template.renderNoDeviceEmailText(input),
        ...(stopUrl ? {
          headers: {
            'List-Unsubscribe': `<${stopUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        } : {}),
      });
      if (result && result.sent === true) {
        keep = true;
        console.log(`[no-device-email] sent type=${kind} user=${to}`);
        return { sent: true };
      }
      // Suppressed, skipped or refused: nothing left the building, so the day
      // is handed back. Anything else is a request whose fate nobody knows,
      // and the claim stays so the same person cannot be mailed twice.
      const nothingLeft = !!(result && (result.suppressed || result.skipped || result.refused));
      keep = !nothingLeft;
      const why = result && result.suppressed ? 'suppressed' : result && result.skipped ? 'no_mailer' : nothingLeft ? 'refused' : 'unknown';
      console.warn(`[no-device-email] not sent type=${kind} user=${to} (${why})`);
      return { skipped: why };
    } finally {
      if (!keep) await release(claimId);
    }
  } catch (err) {
    console.error('[no-device-email] failed:', err && err.message);
    return { skipped: 'error' };
  }
}

// What emailInsteadOfPush would decide for this person right now, without a
// lock, a claim or a send (scripts/announceWaiting.js counts with it). Throws
// when the database cannot answer, so a count is never a guess.
async function wouldEmail(userId, data = {}) {
  const want = wanted(userId, data);
  if (want.skipped) return want.skipped;
  const why = refusal(await readWaiting(pool, want));
  if (why) return why;
  const seen = await pool.query(SEEN_SQL, [want.to, RECIPIENT_WINDOW_HOURS]);
  return seen.rows.length > 0 ? 'already_today' : 'would_mail';
}

module.exports = {
  emailInsteadOfPush,
  wouldEmail,
  enabled,
  KINDS,
  EMAILED,
  RECIPIENT_WINDOW_HOURS,
  SENDER_HOURLY,
  SENDER_DAILY,
  __test: { FRIEND_REQUEST_SQL, FLOCK_INVITE_SQL, LOCK_SQL, SEEN_SQL, CLAIM_SQL, RELEASE_SQL, senderBudget, linkFor, asId, refusal },
};
