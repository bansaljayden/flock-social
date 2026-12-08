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
// database, so a push released hours after it was written gets the answer
// that is true when it is released.
//
// ONLY FROM HERE ON. Nothing goes back over requests and invites that were
// already waiting when this was added. An old row does not say whether it was
// ever announced, who invited, or whether it is a request put back to pending
// after a decline (which is not announced on purpose), and the push ledger
// names the person rung and not who asked. An email that cannot be shown to
// be owed is not sent.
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
//   * NOT FROM A STRANGER. Anybody can find an account by name and ask to be
//     friends, and that request is shown in the app like any other. Mail
//     leaves the app, for an address the asker was never given, so it is sent
//     only when the two already have a link the asker could not make alone:
//       - the request came through the recipient's own code or link
//         (friendships.via_code, written by the code door, migration 140);
//       - they have a friend in common, somebody who accepted both of them
//         and is not banned;
//       - both are in some plan as people who said yes to it. Being invited
//         does not count, or inviting somebody would be the way in.
//     A plan invite is mailed on the same terms, with "the two are friends"
//     in the place of the code. Everything else about a stranger's request
//     is unchanged: it waits in the app, and the push path treats it as it
//     always did. One case is left as it was on purpose: somebody whose
//     request is already waiting through the id door, and who then uses the
//     recipient's code, is answered "already sent". Nothing is written and
//     nobody is rung a second time, so nothing is mailed for it either.
//   * NO DEVICE, READ HERE. The push path can also report "nothing sent,
//     nothing failed" for a retry aimed at one device that has since gone, or
//     when the push provider is not running. The email says the account has no
//     phone with notifications on, so that is checked against the device table
//     itself and not taken from the caller.
//   * AN ADDRESS ITS OWNER PROVED. email_verified alone is not that: a profile
//     edit before an earlier change left the flag on for an address nobody confirmed,
//     and accounts older than migration 011 were waved through without a
//     link. Three things must all hold.
//       1. The address the row holds is the address it proved
//          (verified_email). That column is written only when a confirmation
//          succeeds, and it records which address.
//       2. The account was made after address confirmation existed, so that
//          column was never filled in by the migration that waved older
//          accounts through.
//       3. There is a trace of HOW it was proved: a confirmation link issued
//          for this address and since used up, or a sign-up through a
//          provider that vouched for it. The seed scripts write the first two
//          for demo and review accounts with neither trace, and those
//          addresses were never confirmed by anybody.
//     A used-up link is not proof on its own (a link is also used up when a
//     newer one replaces it), and neither is any one of the three. Links are
//     issued only to an account that is not yet confirmed, so on an account
//     that holds all three the address was confirmed by the click or by the
//     provider. An address that fails this may be a stranger's, and this
//     would be mail about somebody's social life.
//   * NOT ON THE DO-NOT-MAIL LIST, read fresh from the table in the same
//     statement. The shared lookup (services/emailSuppression.js) caches for
//     five minutes and mails anyway when the database cannot answer, which is
//     right for a password reset and wrong for optional mail. Here a failed
//     read is a failed statement, and nothing is sent.
//   * ONE A DAY PER PERSON, whoever is asking and whatever kind. The claim is
//     a row in the push ledger (push_sends, outcome 'emailed'). It is taken
//     under a per-recipient advisory lock, by ONE statement that reads every
//     rule above, reads today's claims and writes the new one from the same
//     snapshot. So a device registered, an address changed or a request
//     withdrawn while this call waited its turn is seen, and nothing can
//     change between the read and the claim. The claim is deleted again if
//     nothing left the building. The ledger is the record the privacy policy
//     already describes: that a notification was sent, no text, thirty days.
//   * A SENDER CANNOT USE IT AS A MAILER. Ten an hour and twenty a day per
//     account, counted in this process like every other allowance here (a
//     restart clears it; the doors that create a request or an invite have
//     their own limits in front of this one). The names in the message are
//     cleaned by the template (templates/noDeviceEmail.js).
//   * OPTIONAL MAIL. Category 'activity', and every message carries the stop
//     link (routes/unsubscribe.js, /activity) as a header and in its last
//     lines.
//
// ONE THING THIS CANNOT SEE. Who invited somebody is not stored on the invite,
// so the sender is the one the push names. A push written for an invite can be
// held overnight; if the recipient declines in that time and a second member
// of the same plan invites them again, the email at release names the first
// member. Both are in the plan, the first did invite this person, and a block
// against the first is still read here. Closing it needs the inviter stored
// on the row, which is a schema change of its own.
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
// live (migration 011, 2026-08-14): an account made from then on starts
// unconfirmed, and one made before it was waved through with whatever address
// the row held. The last clause before the device check is the trace of how
// the address was proved, which a seeded account does not have.
//
// The date-of-birth line is for an account whose owner gave an under-13 date
// at a sign-in. That freezes the account and ends its sessions without
// banning it (routes/auth.js enforceDobOnLogin), and nothing is sent to it.
// No date on file is not an under-13 date: an account made in the iPhone app
// has none.
const RECIPIENT_SQL = `r.is_banned IS NOT TRUE
     AND r.email IS NOT NULL
     AND r.email_verified = true
     AND r.verified_email IS NOT NULL
     AND lower(btrim(r.verified_email)) = lower(btrim(r.email))
     AND r.created_at >= TIMESTAMPTZ '2026-08-15 00:00:00+00'
     AND (r.date_of_birth IS NULL
          OR r.date_of_birth <= ((NOW() AT TIME ZONE 'UTC')::date - INTERVAL '13 years'))
     AND (r.oauth_provider IS NOT NULL
          OR EXISTS (SELECT 1 FROM email_verifications ev
                      WHERE ev.user_id = r.id
                        AND ev.used_at IS NOT NULL
                        AND lower(btrim(ev.email)) = lower(btrim(r.email))))
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = r.id)`;

// The sender (alias s) is in good standing, and neither has blocked the other.
const PAIR_SQL = `s.is_banned IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM user_blocks b
                      WHERE (b.blocker_id = r.id AND b.blocked_id = s.id)
                         OR (b.blocker_id = s.id AND b.blocked_id = r.id))`;

// THE TWO ALREADY HAVE A LINK (aliases r and s, as above). Three ways, each
// one something the sender cannot arrange alone.
//
// Friends: an accepted row between them, in either direction.
const FRIENDS_SQL = `EXISTS (SELECT 1 FROM friendships lf
                  WHERE lf.status = 'accepted'
                    AND ((lf.requester_id = s.id AND lf.addressee_id = r.id)
                      OR (lf.requester_id = r.id AND lf.addressee_id = s.id)))`;

// A friend in common: somebody (x) with an accepted row to each of them. A
// row is read from either end, as GET /api/friends/suggestions reads it. A
// banned account vouches for nobody. A block needs no line here: placing one
// deletes the accepted row between the two (routes/moderation.js).
const friendOf = (row, who) => `(CASE WHEN ${row}.requester_id = ${who}.id THEN ${row}.addressee_id ELSE ${row}.requester_id END)`;
const COMMON_FRIEND_SQL = `EXISTS (SELECT 1
                   FROM friendships cs
                   JOIN friendships cr
                     ON cr.status = 'accepted'
                    AND (cr.requester_id = r.id OR cr.addressee_id = r.id)
                    AND ${friendOf('cr', 'r')} = ${friendOf('cs', 's')}
                   JOIN users x ON x.id = ${friendOf('cs', 's')}
                  WHERE cs.status = 'accepted'
                    AND (cs.requester_id = s.id OR cs.addressee_id = s.id)
                    AND x.is_banned IS NOT TRUE)`;

// A plan both said yes to. 'invited' is left out on purpose: a stranger can
// invite anybody whose invites are open, and that must not be what makes them
// no longer a stranger. Whoever made a plan is in it as accepted
// (routes/flocks.js writes that row with the plan).
const SHARED_PLAN_SQL = `EXISTS (SELECT 1
                   FROM flock_members ps
                   JOIN flock_members pr ON pr.flock_id = ps.flock_id
                  WHERE ps.user_id = s.id AND ps.status = 'accepted'
                    AND pr.user_id = r.id AND pr.status = 'accepted')`;

// Returned, not filtered on, so "this address asked us to stop" is told apart
// from "nothing is waiting" in the log.
//
// Matched on the mailbox as well as the spelling. Gmail delivers j.doe@ and
// jdoe@ to one person, and the doors do not agree on which they store: the
// waitlist keeps the form without dots, a Google sign-in keeps the provider's.
// Somebody who stopped Flock email under one spelling has stopped it.
// canonicalSql is routes/auth.js EMAIL_CANONICAL_SQL with the column named;
// that file is not required here because it loads the whole sign-in router,
// and a test holds the two expressions equal.
const canonicalSql = (column) => `(CASE
            WHEN split_part(LOWER(${column}), '@', 2) IN ('gmail.com', 'googlemail.com')
              THEN regexp_replace(split_part(split_part(LOWER(${column}), '@', 1), '+', 1), '\\.', '', 'g') || '@gmail.com'
            ELSE LOWER(${column})
          END)`;
const SUPPRESSED_SQL = `EXISTS (SELECT 1 FROM email_suppressions es
                  WHERE es.email = lower(btrim(r.email))
                     OR ${canonicalSql('btrim(es.email)')} = ${canonicalSql('btrim(r.email)')}) AS suppressed`;

// A request that is still waiting, from somebody who is not a stranger.
// requester and addressee are read in the direction the push was sent: a
// revived request is rewritten in its new asker's direction, door included
// (routes/friends.js reRequestDeclined), so this holds for every door that
// sends one.
const FRIEND_REQUEST_SQL = `SELECT r.name AS to_name, r.email AS to_email,
         s.name AS from_name, s.friend_code AS from_code,
         ${SUPPRESSED_SQL}
    FROM friendships f
    JOIN users r ON r.id = f.addressee_id
    JOIN users s ON s.id = f.requester_id
   WHERE f.addressee_id = $1::int
     AND f.requester_id = $2::int
     AND f.status = 'pending'
     AND (f.via_code IS TRUE OR ${COMMON_FRIEND_SQL} OR ${SHARED_PLAN_SQL})
     AND ${RECIPIENT_SQL}
     AND ${PAIR_SQL}
   LIMIT 1`;

// An invite nobody has answered, to a plan that is still on and has not
// started, from somebody who is in it, may still invite this person and is
// not a stranger to them. The invite row itself is 'invited', so it is never
// the plan SHARED_PLAN_SQL finds.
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
     AND (${FRIENDS_SQL} OR ${COMMON_FRIEND_SQL} OR ${SHARED_PLAN_SQL})
     AND ${RECIPIENT_SQL}
     AND ${PAIR_SQL}
   LIMIT 1`;

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('no-device-email:' || $1::text))";

// The read and the claim in one statement, so both come from one snapshot:
// the row that says "mail this person" (w), whether they were mailed in the
// last day (seen), and the claim, written only when w has a row that is not on
// the do-not-mail list and seen says no. Run inside the recipient's lock.
// `kind` and `hours` are the bind markers after the ones the read itself uses.
function claimSql(waiting, kind, hours) {
  return `WITH w AS (${waiting}),
     seen AS (SELECT EXISTS (SELECT 1 FROM push_sends p
                              WHERE p.user_id = $1::int
                                AND p.outcome = 'emailed'
                                AND p.created_at > NOW() - make_interval(hours => ${hours}::int)) AS today),
     c AS (INSERT INTO push_sends (user_id, push_type, outcome)
           SELECT $1::int, ${kind}::varchar, 'emailed'
             FROM w, seen
            WHERE w.suppressed IS FALSE AND seen.today IS FALSE
           RETURNING id)
   SELECT w.*, seen.today AS seen_today, (SELECT id FROM c) AS claim_id
     FROM w, seen`;
}
const FRIEND_REQUEST_CLAIM_SQL = claimSql(FRIEND_REQUEST_SQL, '$3', '$4');
const FLOCK_INVITE_CLAIM_SQL = claimSql(FLOCK_INVITE_SQL, '$4', '$5');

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

// Why this row is not mailed, or null when it is. No row means one of the
// rules in the statement said no; which one is deliberately not told apart,
// here or in a log, beyond the two below.
function refusal(row) {
  if (!row) return 'not_eligible';
  if (!emailService.isMailableAddress(row.to_email)) return 'unmailable';
  if (row.suppressed !== false) return 'suppressed';
  return null;
}

// Today's one email for this person: { claimId, row }, or { skipped }. The
// lock is per recipient and lives for this transaction only. The statement
// runs after it is granted, so a second caller's statement starts after the
// first one's claim has committed, and sees it.
async function claimToday(want) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(LOCK_SQL, [String(want.to)]);
    const res = want.kind === 'flock_invite'
      ? await client.query(FLOCK_INVITE_CLAIM_SQL, [want.to, want.from, want.flockId, want.kind, RECIPIENT_WINDOW_HOURS])
      : await client.query(FRIEND_REQUEST_CLAIM_SQL, [want.to, want.from, want.kind, RECIPIENT_WINDOW_HOURS]);
    await client.query('COMMIT');
    const row = res && Array.isArray(res.rows) && res.rows[0] ? res.rows[0] : null;
    if (!row) return { skipped: 'not_eligible' };
    if (row.suppressed !== false) return { skipped: 'suppressed' };
    if (row.seen_today !== false) return { skipped: 'already_today' };
    if (!row.claim_id) throw new Error('an eligible row came back with no claim');
    return { claimId: row.claim_id, row };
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
      // Read again on the row the claim was made from.
      if (!emailService.isMailableAddress(row.to_email)) return { skipped: 'unmailable' };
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

module.exports = {
  emailInsteadOfPush,
  enabled,
  KINDS,
  EMAILED,
  RECIPIENT_WINDOW_HOURS,
  SENDER_HOURLY,
  SENDER_DAILY,
  __test: { canonicalSql, FRIEND_REQUEST_SQL, FLOCK_INVITE_SQL, FRIEND_REQUEST_CLAIM_SQL, FLOCK_INVITE_CLAIM_SQL, LOCK_SQL, RELEASE_SQL, senderBudget, linkFor, asId, refusal },
};
