'use strict';
// A push needs a device token, and an account gets one only after its owner says yes to
// notifications.
const pool = require('../config/database');
const emailService = require('./emailService');
const { createUserBudget } = require('../utils/probeBudget');
const { inviteBase } = require('../utils/inviteBase');
const { acceptsInvitesFromSql } = require('../utils/invitesAndSuggestions');
const { GUEST_ID_PREFIX } = require('../utils/guestRsvp');
const template = require('../templates/noDeviceEmail');

const ANSWER_KINDS = new Set(['flock_rsvp', 'guest_rsvp']);
const KINDS = new Set(['friend_request', 'flock_invite', ...ANSWER_KINDS]);
const RECIPIENT_WINDOW_HOURS = 24;
const EMAILED = 'emailed';
const SENDER_HOURLY = 10;
const SENDER_DAILY = 20;
const senderBudget = createUserBudget({ name: 'no-device-email-sender', hourly: SENDER_HOURLY, daily: SENDER_DAILY });

function enabled() {
  return String(process.env.NO_DEVICE_EMAIL_ENABLED || '').toLowerCase() === 'true';
}

// The recipient (alias r) is an account in good standing with no device and an address it
// proved.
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

// The two already have a link (aliases r and s, as above).
const FRIENDS_SQL = `EXISTS (SELECT 1 FROM friendships lf
                  WHERE lf.status = 'accepted'
                    AND ((lf.requester_id = s.id AND lf.addressee_id = r.id)
                      OR (lf.requester_id = r.id AND lf.addressee_id = s.id)))`;

// A friend in common: somebody (x) with an accepted row to each of them.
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

// Whoever made a plan is in it as accepted (routes/flocks.js writes that row with the
// plan).
const SHARED_PLAN_SQL = `EXISTS (SELECT 1
                   FROM flock_members ps
                   JOIN flock_members pr ON pr.flock_id = ps.flock_id
                  WHERE ps.user_id = s.id AND ps.status = 'accepted'
                    AND pr.user_id = r.id AND pr.status = 'accepted')`;

// Returned, not filtered on, so "this address asked us to stop" is told apart from
// "nothing is waiting" in the log.
const canonicalSql = (column) => `(CASE
            WHEN split_part(LOWER(${column}), '@', 2) IN ('gmail.com', 'googlemail.com')
              THEN regexp_replace(split_part(split_part(LOWER(${column}), '@', 1), '+', 1), '\\.', '', 'g') || '@gmail.com'
            ELSE LOWER(${column})
          END)`;
const SUPPRESSED_SQL = `EXISTS (SELECT 1 FROM email_suppressions es
                  WHERE es.email = lower(btrim(r.email))
                     OR ${canonicalSql('btrim(es.email)')} = ${canonicalSql('btrim(r.email)')}) AS suppressed`;

// A request that is still waiting, from somebody who is not a stranger.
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

// The invite row itself is 'invited', so it is never the plan SHARED_PLAN_SQL finds.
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

// Somebody other than the host has said yes to a plan the host still runs. $3 is the account that
// answered and $4 the guest; the digest of several answers names neither.
const PLAN_ANSWER_SQL = `SELECT r.name AS to_name, r.email AS to_email, fl.name AS plan_name,
         ${SUPPRESSED_SQL}
    FROM flocks fl
    JOIN users r ON r.id = fl.creator_id
    JOIN flock_members hm ON hm.flock_id = fl.id AND hm.user_id = r.id AND hm.status = 'accepted'
   WHERE r.id = $1::int
     AND fl.id = $2::int
     AND fl.status IN ('planning', 'confirmed')
     AND (fl.event_time IS NULL OR fl.event_time > (NOW() AT TIME ZONE 'UTC'))
     AND (($4::int IS NULL AND EXISTS (
            SELECT 1 FROM flock_members am JOIN users s ON s.id = am.user_id
             WHERE am.flock_id = fl.id AND am.status = 'accepted' AND s.id <> r.id
               AND ($3::int IS NULL OR s.id = $3::int)
               AND ${PAIR_SQL}))
       OR ($3::int IS NULL AND EXISTS (
            SELECT 1 FROM guest_rsvps g
             WHERE g.flock_id = fl.id AND g.status = 'in' AND g.is_host IS NOT TRUE
               AND g.is_hidden IS NOT TRUE AND g.retired_at IS NULL
               AND ($4::int IS NULL OR g.id = $4::int))))
     AND ${RECIPIENT_SQL}
   LIMIT 1`;

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('no-device-email:' || $1::text))";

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
const PLAN_ANSWER_CLAIM_SQL = claimSql(PLAN_ANSWER_SQL, '$5', '$6');

const RELEASE_SQL = "DELETE FROM push_sends WHERE id = $1::bigint AND outcome = 'emailed'";

function asId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^\d{1,10}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 2147483647 ? n : null;
}

// The read a kind is decided on, the same read with the claim in it, and what both bind.
function statements(want) {
  if (ANSWER_KINDS.has(want.kind)) return { read: PLAN_ANSWER_SQL, claim: PLAN_ANSWER_CLAIM_SQL, binds: [want.to, want.flockId, want.from, want.guest] };
  if (want.kind === 'flock_invite') return { read: FLOCK_INVITE_SQL, claim: FLOCK_INVITE_CLAIM_SQL, binds: [want.to, want.from, want.flockId] };
  return { read: FRIEND_REQUEST_SQL, claim: FRIEND_REQUEST_CLAIM_SQL, binds: [want.to, want.from] };
}

// The one read every decision is made from. `db` is the pool, or the client
// that holds the recipient's lock.
async function readWaiting(db, want) {
  const { read, binds } = statements(want);
  const found = await db.query(read, binds);
  return found && Array.isArray(found.rows) && found.rows[0] ? found.rows[0] : null;
}

// Why this row is not mailed, or null when it is.
function refusal(row) {
  if (!row) return 'not_eligible';
  if (!emailService.isMailableAddress(row.to_email)) return 'unmailable';
  if (row.suppressed !== false) return 'suppressed';
  return null;
}

// Today's one email for this person: { claimId, row }, or { skipped }.
async function claimToday(want) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(LOCK_SQL, [String(want.to)]);
    const { claim, binds } = statements(want);
    const res = await client.query(claim, [...binds, want.kind, RECIPIENT_WINDOW_HOURS]);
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

// Everything else opens the web app on the screen the push would have opened
// (services/pushNavigation.js reads both parameters).
function linkFor(kind, row, flockId) {
  const web = inviteBase().replace(/\/+$/, '');
  if (kind === 'flock_invite') return `${web}/app?invite=${flockId}`;
  if (ANSWER_KINDS.has(kind)) return `${web}/app?flock=${flockId}`;
  const code = typeof row.from_code === 'string' ? row.from_code.trim() : '';
  if (/^FLOCK-[A-Z0-9]{4,32}$/.test(code)) return `${web}/add/${code}`;
  return `${web}/app?tab=requests`;
}

// What the caller asked for, as ids, or null.
function wanted(userId, data) {
  const kind = data && data.type ? String(data.type) : '';
  if (!KINDS.has(kind)) return { skipped: 'kind' };
  const to = asId(userId);
  if (ANSWER_KINDS.has(kind)) {
    const flockId = asId(data.flockId);
    const who = data.fromUserId == null ? '' : String(data.fromUserId);
    const isGuest = who.startsWith(GUEST_ID_PREFIX);
    const guest = isGuest ? asId(who.slice(GUEST_ID_PREFIX.length)) : null;
    const from = who && !isGuest ? asId(who) : null;
    if (!to || !flockId || to === from || (who && !guest && !from)) return { skipped: 'ids' };
    return { kind, to, from, guest, flockId };
  }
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

    // A first look without the lock, so the common "nothing to send" costs one statement
    // and no transaction.
    const early = refusal(await readWaiting(pool, want));
    if (early) return { skipped: early };

    const claim = await claimToday(want);
    if (claim.skipped) return { skipped: claim.skipped };
    const { claimId, row } = claim;

    let keep = false;
    try {
      // Read again on the row the claim was made from.
      if (!emailService.isMailableAddress(row.to_email)) return { skipped: 'unmailable' };
      // A guest has no account to count against; the host's one a day is the limit there.
      if (from && !senderBudget.allow(from)) return { skipped: 'sender_budget' };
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
        // A literal on purpose: __tests__/emailDeliverability.test.js lets a send site
        // name its category only as a string it can read.
        category: 'activity',
        purpose: ANSWER_KINDS.has(kind) ? 'a plan answer that found no phone'
          : kind === 'flock_invite' ? 'a plan invite that found no phone' : 'a friend request that found no phone',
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
      // Anything else is a request whose fate nobody knows, and the claim stays so the
      // same person cannot be mailed twice.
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
  __test: { canonicalSql, FRIEND_REQUEST_SQL, FLOCK_INVITE_SQL, PLAN_ANSWER_SQL, FRIEND_REQUEST_CLAIM_SQL, FLOCK_INVITE_CLAIM_SQL, LOCK_SQL, RELEASE_SQL, senderBudget, linkFor, asId, refusal },
};
