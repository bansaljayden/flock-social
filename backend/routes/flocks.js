const express = require('express');
// The crowd the budget settled over: withholding the number when a sharer leaves would say that
// person had shared one.
const { settledSharersOf, settledCrowdHolds } = require('./budget');
const { body, param, validationResult } = require('express-validator');
const { INT4_MAX, rejectInvalid } = require('../validators/shape');
const pool = require('../config/database');
const { prepared } = require('../db/prepared');
const { authenticate, requireVerified, UNVERIFIED_MESSAGE } = require('../middleware/auth');
const { stripHtml } = require('../utils/sanitize');
const { rejectIfProfane, rejectIfProfaneVenue } = require('../utils/moderation');
const { safeVenuePhotoUrl } = require('../utils/venuePayload');
const { getInvisibleUserIds, ROSTER_BLOCK_SQL, ROSTER_BLOCK_REFUSAL } = require('../utils/blocks');
// An account can choose to take plan invites from friends only.
const { acceptsInvitesFromSql } = require('../utils/invitesAndSuggestions');
const OPEN_TO_INVITER_SQL = acceptsInvitesFromSql('users', '$2');
const {
  GUEST_RSVP_SELECT, toGuestEntry, combineRsvpCounts, carryGuestVote, carryGuestAnswers, lockVoteSlot, RETIRE_ON_INVITE_ACCEPT_SQL,
  goingCount,
} = require('../utils/guestRsvp');
// For the vote an accepted invite carries over from a guest row (POST /:id/join).
const { broadcastGuestVote } = require('./venues');
const { notOpenMessage, reconfirmState, RECONFIRM_MEMBER_WRITE_SQL } = require('../utils/reconfirm');
const { createUserBudget } = require('../utils/probeBudget');
const { isPlaceIdShaped } = require('../utils/places');
const { allowPlacesSearch } = require('../utils/placesBudget');
const { willCostUpstreamCall, fetchPlaceDetails } = require('../services/placeDetailsCache');
// What a report names is copied out before a plan delete cascades it away.
const { PRESERVE_REPORTED_PLAN_CONTENT_SQL, reportedPlanContentInsert } = require('../utils/reportEvidence');
const {
  emitToFlockExcludingBlocked,
  emitToFlockMembers,
  // For a member leaving and for a deleted plan.
  announceFlockShareEnded,
  announceFlockSharesEnded,
  markShareEnded,
  // Read under the plan's lock before the write, announced after the commit.
  readFlockAudience,
} = require('../sockets/handlers');
// The cached column is only as banded as whatever wrote it, so it is banded again on the way out.
const { settledCeiling, settleAfterPopulationChange } = require('./budget');

// The base an invite link is minted on.
const { inviteBase } = require('../utils/inviteBase');
const { pushIfOffline, pushIfOfflineDebounced, isPushConfigured } = require('../services/pushHelper');
const { ownAvatar } = require('../utils/ownAvatar');

const router = express.Router();

async function askAboutPlace(placeId) {
  const out = await fetchPlaceDetails(placeId).catch(() => null);
  const place = out && out.ok ? out.place : null;
  if (!place || !place.location) return null;
  const photo = place.photos && place.photos[0] && place.photos[0].name;
  return {
    latitude: place.location.latitude,
    longitude: place.location.longitude,
    address: (place.formattedAddress || '').slice(0, VENUE_ADDRESS_MAX) || null,
    rating: place.rating || null,
    photo: photo ? `/api/venues/photo?ref=${encodeURIComponent(photo)}&maxwidth=400` : null,
  };
}

// For a plan given only a name and id. Null when Google is slow or the lookups are spent; `onLate`
// gets the answer still on its way.
const PLACE_WAIT_MS = 2000;
async function placeFacts(userId, placeId, onLate) {
  if (willCostUpstreamCall(placeId) && !allowPlacesSearch(userId)) return null;
  const answer = askAboutPlace(placeId);
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(resolve, PLACE_WAIT_MS); });
  const facts = await Promise.race([answer, waited]);
  clearTimeout(timer);
  if (facts === undefined) onLate(answer);
  return facts || null;
}

// Only onto a plan still at that place.
function savePlaceFacts(flockId, placeId, facts) {
  if (!facts) return Promise.resolve();
  return pool.query(
    `UPDATE flocks
        SET venue_latitude = $3, venue_longitude = $4,
            venue_address = COALESCE(NULLIF(venue_address, ''), $5),
            venue_rating = COALESCE(venue_rating, $6),
            venue_photo_url = COALESCE(venue_photo_url, $7)
      WHERE id = $1 AND venue_id = $2`,
    [flockId, placeId, facts.latitude, facts.longitude, facts.address, facts.rating, facts.photo]
  ).catch((err) => console.error('Place details not saved:', err.message));
}

// Read again whatever the lookup did: a later pick may have been saved meanwhile. A failure here is
// not the request's.
async function withPlaceFacts(userId, flock) {
  if (!flock.venue_id || (flock.venue_latitude != null && flock.venue_longitude != null)) return flock;
  const save = (facts) => savePlaceFacts(flock.id, flock.venue_id, facts);
  await save(await placeFacts(userId, flock.venue_id, (answer) => { answer.then(save); }));
  const now = await pool.query('SELECT * FROM flocks WHERE id = $1', [flock.id]).catch(() => null);
  return (now && now.rows[0]) || flock;
}

const RSVP_DIGEST_MS = 60 * 1000;
const RSVP_WINDOWS_MAX = 5000;
const rsvpWindows = new Map(); // flockId -> { io, hostId, flockName, count, firstName, timer }

function closeRsvpWindow(key) {
  const win = rsvpWindows.get(key);
  if (!win) return null;
  rsvpWindows.delete(key);
  if (win.timer) clearTimeout(win.timer);
  return win;
}

function openRsvpWindow(key, seed) {
  // Each entry is a live timer. The oldest are closest to firing anyway.
  while (rsvpWindows.size >= RSVP_WINDOWS_MAX) {
    const oldest = rsvpWindows.keys().next().value;
    if (oldest === undefined) break;
    closeRsvpWindow(oldest);
  }
  const win = { ...seed, count: 0, firstName: null, firstUserId: null, timer: null };
  win.timer = setTimeout(() => { flushRsvpWindow(key).catch(() => {}); }, RSVP_DIGEST_MS);
  // A pending notification must never be the reason a process stays alive.
  if (typeof win.timer.unref === 'function') win.timer.unref();
  rsvpWindows.set(key, win);
}

async function flushRsvpWindow(key) {
  const win = closeRsvpWindow(String(key));
  if (!win) return;
  if (win.count === 0) return; // nobody joined during the window, so nothing to say
  // Re-armed, so a steady stream of joins stays at one notification a minute.
  openRsvpWindow(String(key), { io: win.io, hostId: win.hostId, flockName: win.flockName });
  // Who this push names, and why the id has to travel with the name.
  const data = { type: 'flock_rsvp', flockId: String(key) };
  if (win.count === 1 && win.firstUserId) data.fromUserId = String(win.firstUserId);
  try {
    await pushIfOffline(win.io, win.hostId,
      win.count === 1 ? `${win.firstName} is going!` : `${win.count} more people are going`,
      win.flockName,
      data
    );
  } catch (err) {
    console.error('RSVP digest push error:', err.message);
  }
}

// Accepting an invite and joining by link share one window per plan, so a group arriving together
// is one notification.
function claimRsvpPush({ io, flockId, hostId, flockName, joinerName, joinerId }) {
  const key = String(flockId);
  const open = rsvpWindows.get(key);
  if (open) {
    open.count += 1;
    if (open.firstName == null) {
      open.firstName = joinerName;
      open.firstUserId = joinerId == null ? null : joinerId;
    }
    return false;
  }
  openRsvpWindow(key, { io, hostId, flockName });
  return true;
}

// Otherwise one account could ring thousands of strangers' phones a day.
const inviteBudget = createUserBudget({ name: 'flock-invite', hourly: 25, daily: 60 });

// Reliability accrues at the speed of the calendar (game-rule abuse round)
const RELIABILITY_SLOT_SECONDS = 4 * 60 * 60;

// A flock is a plan, not a mailing list.
const MAX_FLOCK_MEMBERSHIPS = 50;

// A flock's ROWS are bounded separately, and by a different number.
const MAX_FLOCK_ROWS = 200;

// Newest first, because the list also holds invites, and somebody could flood them.
const FLOCK_LIST_LIMIT = 300;

// The columns' widths. venue_address is TEXT, so 512 is the only ceiling it has.
const NAME_MAX = 255;
const VENUE_NAME_MAX = 255;
const VENUE_ADDRESS_MAX = 512;
const BUDGET_CONTEXT_MAX = 100;

// validator.js reads a one-element array as its value, so one would skip stripHtml and 500 in
// Postgres.
const isScalar = (v) => v === undefined || v === null || typeof v !== 'object';
const scalarOnly = (chain, label) => chain.custom(isScalar).withMessage(`Invalid ${label}`);

// `shape → trim → strip markup → trim again`, as a reusable chain fragment.
const freeText = (chain, label) => scalarOnly(chain, label).trim().customSanitizer(stripHtml).trim();

// The column is a naive UTC timestamp, so an impossible date would be a 500 and an offset silently
// dropped.
const EVENT_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
function toEventInstant(value) {
  if (typeof value !== 'string') return null;
  const m = EVENT_TIME_RE.exec(value);
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00', frac = '', zone = 'Z'] = m;
  const [year, month, day] = [Number(y), Number(mo), Number(d)];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  const digits = zone.slice(1).replace(':', '');
  const offset = /^z$/i.test(zone) ? 'Z' : `${zone[0]}${digits.slice(0, 2)}:${digits.slice(2) || '00'}`;
  const at = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${frac.slice(0, 4)}${offset}`);
  if (Number.isNaN(at.getTime())) return null;
  if (at.getUTCFullYear() < 1000 || at.getUTCFullYear() > 9999) return null;
  return at.toISOString();
}
const eventTimeField = (chain) => scalarOnly(chain, 'event time')
  .custom((v) => toEventInstant(v) !== null).withMessage('Invalid event time')
  .customSanitizer(toEventInstant);

// From the plan's own time, not from when somebody pressed share.
const LINK_EXPIRES_AT_SQL = `GREATEST(
                  NOW() + INTERVAL '14 days',
                  COALESCE(f.event_time AT TIME ZONE 'UTC', NOW()) + INTERVAL '7 days'
                )`;

// The deny list in middleware/auth.js matches paths, so a renamed route would fail open.
// requireVerified travels with the route.

router.use(authenticate);

async function hasMembershipRow(flockId, userId) {
  const r = await pool.query(
    'SELECT 1 FROM flock_members WHERE flock_id = $1 AND user_id = $2',
    [flockId, userId]
  );
  return r.rows.length > 0;
}

// A quarantined bill (migration 089) can never be settled, so it does not count. A banned account's
// share does: deleting the plan would erase money owed.
async function outstandingBillFor(flockId, db = pool) {
  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1
         FROM bill_split_shares bss
         JOIN bill_splits bs ON bs.id = bss.bill_id
        WHERE bs.flock_id = $1
          AND bs.paid_by IS NOT NULL
          AND bs.quarantined IS NOT TRUE
          AND bss.settled IS NOT TRUE
     ) AS owed`,
    [flockId]
  );
  return !!rows[0]?.owed;
}

const OUTSTANDING_BILL_MESSAGE =
  'Someone still owes money on this plan. Settle the bill first, then you can delete it.';

// Null when free to go, or the refusal to send. Runs under the lock bill creation takes. A
// quarantined bill, or a share only a banned account holds, binds nobody.
const SHARE_HOLDER_CAN_SETTLE =
  'NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = bss.user_id AND bu.is_banned IS TRUE)';

async function memberBoundToBill(flockId, userId, db = pool) {
  const { rows } = await db.query(
    `SELECT
       EXISTS (
         SELECT 1
           FROM bill_split_shares bss
           JOIN bill_splits bs ON bs.id = bss.bill_id
          WHERE bs.flock_id = $1
            AND bss.user_id = $2
            AND bs.paid_by IS NOT NULL
            AND bs.paid_by <> $2
            AND bs.quarantined IS NOT TRUE
            AND bss.settled IS NOT TRUE
       ) AS owes,
       EXISTS (
         SELECT 1
           FROM bill_split_shares bss
           JOIN bill_splits bs ON bs.id = bss.bill_id
          WHERE bs.flock_id = $1
            AND bs.paid_by = $2
            AND bss.user_id <> $2
            AND bs.quarantined IS NOT TRUE
            AND bss.settled IS NOT TRUE
            AND ${SHARE_HOLDER_CAN_SETTLE}
       ) AS owed`,
    [flockId, userId]
  );
  const row = rows[0] || {};
  if (row.owes) return { error: OWN_SHARE_UNSETTLED_MESSAGE, code: 'SHARE_UNSETTLED' };
  if (row.owed) return { error: OWED_TO_YOU_MESSAGE, code: 'BILL_OWED_TO_YOU' };
  return null;
}

const OWN_SHARE_UNSETTLED_MESSAGE =
  'You still owe money on this plan. Settle your share first, then you can leave.';
const OWED_TO_YOU_MESSAGE =
  'People still owe you on this plan\'s bill. Settle it first, then you can leave.';

// Who a bill would be split across: as POST /api/billing/:flockId/create, banned accounts are left
// out though member_count counts them. `flockIdCol` is never a request value.
const billableCountOf = (flockIdCol) => `(SELECT COUNT(*) FROM flock_members bfm
                   JOIN users bu ON bu.id = bfm.user_id AND bu.is_banned IS NOT TRUE
                  WHERE bfm.flock_id = ${flockIdCol} AND bfm.status = 'accepted')::int`;

// Named, so it is parsed once per connection.
let listStatementUsable = true;
async function queryFlockList(text, values) {
  if (!listStatementUsable) return pool.query(text, values);
  try {
    return await pool.query({ name: 'flocks-list', text, values });
  } catch (err) {
    if (!err || err.code !== '0A000') throw err;
    listStatementUsable = false;
    return pool.query(text, values);
  }
}

router.get('/', async (req, res) => {
  try {
    const result = await queryFlockList(
      `SELECT f.*,
              -- PRIVACY: below three answers budget_ceiling IS somebody's exact budget, and before
              -- the lock it is a running minimum. Both gates are here and again in JS
              -- (settledCeiling). The alias overrides f.*'s column, since node-postgres keeps the
              -- last duplicate. The count is the crowd the budget settled over, so a later
              -- departure does not take the number back (routes/budget.js).
              CASE WHEN f.budget_locked = true
                    AND ${settledSharersOf('f.id')} >= 3
                   THEN f.budget_ceiling ELSE NULL END AS budget_ceiling,
              -- A blocked host's name is withheld here; the client shows "Unknown". The flock
              -- itself stays visible, since the reader is still in it.
              CASE WHEN EXISTS (
                SELECT 1 FROM user_blocks b
                WHERE (b.blocker_id = $1 AND b.blocked_id = f.creator_id)
                   OR (b.blocker_id = f.creator_id AND b.blocked_id = $1)
              ) THEN NULL ELSE u.name END AS creator_name,
              -- Unread for the row badge: messages after this member's cursor (migration 056),
              -- under exactly the history read's filters in routes/messages.js, because a badge
              -- that counts a row the chat will not show can never be cleared. The LIMIT sits
              -- inside the subquery so the scan stops at 100; the client prints 99+.
              (SELECT COUNT(*) FROM (
                 SELECT 1 FROM messages m
                  WHERE m.flock_id = f.id
                    AND m.id > COALESCE(fm.last_read_message_id, 0)
                    AND m.sender_id IS NOT NULL
                    AND m.sender_id != $1
                    AND m.is_hidden IS NOT TRUE
                    AND m.sender_deleted_at IS NULL
                    AND NOT EXISTS (
                      SELECT 1 FROM user_blocks b
                      WHERE (b.blocker_id = $1 AND b.blocked_id = m.sender_id)
                         OR (b.blocker_id = m.sender_id AND b.blocked_id = $1)
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM users su WHERE su.id = m.sender_id AND su.is_banned IS TRUE
                    )
                  LIMIT 100
               ) capped)::int AS unread_count,
              fm.status AS member_status,
              -- Read from the "c" lateral below, so each count runs once per flock. Both are plain,
              -- unfiltered COUNTs: only member_previews, which carries names and faces, is filtered
              -- for blocks (__tests__/rosterBlocks.test.js and __tests__/queryReliability.test.js
              -- match their text). member_count stays an uncast bigint, which reaches the client as
              -- a string.
              c.member_count,
              -- Guests answer from the share link and have no membership row. member_count is
              -- accounts; going_count is the number to put next to "going".
              c.guest_count,
              (c.member_count + c.guest_count)::int AS going_count,
              -- What a new bill divides by, which is not the headcount: see
              -- billableCountOf above.
              c.billable_count,
              -- For a plan with nobody else on it: whether an invitation is still unanswered, so
              -- the Nest stops asking for people once some were asked. The CASE keeps the probe
              -- to those plans.
              CASE WHEN c.member_count + c.guest_count <= 1 THEN EXISTS (
                SELECT 1 FROM flock_members ifm
                 WHERE ifm.flock_id = f.id AND ifm.status = 'invited'
              ) ELSE FALSE END AS invites_out,
              -- Blocked people are filtered here and not afterwards, because of the LIMIT 4:
              -- filtering later would return three faces where four visible members exist.
              (SELECT json_agg(row_to_json(m) ORDER BY m.is_creator DESC, m.id)
                 FROM (
                   SELECT mu.id, mu.name,
                          -- Up to 4 per flock across the whole list, on the request the first
                          -- screen waits for, so oversized avatars are dropped as in
                          -- routes/messages.js.
                          CASE WHEN LENGTH(mu.profile_image_url) > 12000 THEN NULL ELSE mu.profile_image_url END AS profile_image_url,
                          (mu.id = f.creator_id) AS is_creator
                   FROM flock_members mfm
                   JOIN users mu ON mu.id = mfm.user_id AND mu.is_banned IS NOT TRUE
                   WHERE mfm.flock_id = f.id AND mfm.status = 'accepted'
                     AND NOT EXISTS (
                       SELECT 1 FROM user_blocks b
                       WHERE (b.blocker_id = $1 AND b.blocked_id = mu.id)
                          OR (b.blocker_id = mu.id AND b.blocked_id = $1)
                     )
                   ORDER BY (mu.id = f.creator_id) DESC, mfm.id
                   LIMIT 4
                 ) m
              ) AS member_previews,
              -- Whether the reader has voted in this one, for the Nest's "needs your vote" card.
              -- The per-flock tally is only read when a chat opens.
              EXISTS (
                SELECT 1 FROM venue_votes vv
                 WHERE vv.flock_id = f.id AND vv.user_id = $1
              ) AS i_voted,
              -- The other two things a plan can be waiting on the reader for. Both are about the
              -- caller alone and carry no amount, so the budget privacy rule is untouched.
              -- i_budget_open uses the same four conditions POST /api/budget/:id/submit refuses on,
              -- so the Nest never asks for an answer the server would not take.
              (f.budget_enabled IS TRUE AND f.budget_locked IS NOT TRUE
                AND f.status IN ('planning', 'confirmed')
                AND NOT EXISTS (
                  SELECT 1 FROM budget_submissions bsub
                   WHERE bsub.flock_id = f.id AND bsub.user_id = $1
                )) AS i_budget_open,
              -- i_owe: the same rows POST /api/billing/:id/settle would mark paid, so the Nest says
              -- "you owe" exactly when Settle Up can do something.
              EXISTS (
                SELECT 1 FROM bill_split_shares oss
                  JOIN bill_splits obs ON obs.id = oss.bill_id
                 WHERE obs.flock_id = f.id AND oss.user_id = $1
                   AND oss.settled IS NOT TRUE
                   AND obs.paid_by IS NOT NULL AND obs.paid_by <> $1
                   AND obs.quarantined IS NOT TRUE
              ) AS i_owe
       FROM flocks f
       JOIN flock_members fm ON fm.flock_id = f.id AND fm.user_id = $1
       JOIN users u ON u.id = f.creator_id
       -- The two counts, computed once per flock row, and the divisor of a new bill, which leaves
       -- out a banned account. An aggregate with no GROUP BY always gives one row, so the LEFT JOIN
       -- never drops a flock.
       LEFT JOIN LATERAL (
         SELECT (SELECT COUNT(*) FROM flock_members WHERE flock_id = f.id AND status = 'accepted') AS member_count,
                (SELECT COUNT(*) FROM guest_rsvps gr
                  WHERE gr.flock_id = f.id AND gr.status = 'in'
                    AND COALESCE(gr.is_hidden, false) = false)::int AS guest_count,
                ${billableCountOf('f.id')} AS billable_count
       ) c ON TRUE
       ORDER BY f.updated_at DESC
       LIMIT $2`,
      [req.user.id, FLOCK_LIST_LIMIT]
    );

    const flocks = result.rows.map((f) => {
      // Three independent gates, all applied.
      if (f.member_status === 'accepted') return { ...f, budget_ceiling: settledCeiling(f.budget_locked, f.budget_ceiling) };
      return {
        id: f.id,
        name: f.name,
        venue_name: f.venue_name,
        event_time: f.event_time,
        creator_name: f.creator_name,
        member_count: f.member_count,
        guest_count: f.guest_count,
        going_count: f.going_count,
        member_status: f.member_status,
        finished: f.status === 'completed' || f.status === 'cancelled',
        invitePreview: true,
      };
    });
    res.json({ flocks });
  } catch (err) {
    console.error('Get flocks error:', err);
    res.status(500).json({ error: 'Failed to get flocks' });
  }
});

// The plan an identical create made minutes ago, when its answer never arrived. The app puts a link
// or a message on a plan as soon as it has the answer, so a plan with either is not a lost one, and
// the same form sent again makes a second. The lock makes two taps at once take turns.
async function planJustMade(client, asked) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('flock_create:' || $1::text))", [String(asked.userId)]);
  const { rows } = await client.query(
    `SELECT f.*, ARRAY(SELECT fm.user_id FROM flock_members fm
                        WHERE fm.flock_id = f.id AND fm.user_id <> f.creator_id ORDER BY fm.id) AS asked_ids
       FROM flocks f
      WHERE f.creator_id = $1 AND f.name = $2::text
        AND f.venue_name IS NOT DISTINCT FROM $3::text AND f.venue_id IS NOT DISTINCT FROM $4::text
        AND ($5::text IS NULL OR f.venue_address = $5::text)
        AND f.event_time IS NOT DISTINCT FROM $6::timestamp
        AND f.budget_enabled IS NOT DISTINCT FROM $7::boolean
        AND f.budget_context IS NOT DISTINCT FROM $8::text
        AND f.ghost_mode_enabled IS NOT DISTINCT FROM $9::boolean
        AND f.status = 'planning' AND f.updated_at = f.created_at
        AND f.created_at > NOW() - INTERVAL '10 minutes'
        AND NOT EXISTS (SELECT 1 FROM flock_invite_links il WHERE il.flock_id = f.id)
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.flock_id = f.id)
      ORDER BY f.id DESC LIMIT 1`,
    [asked.userId, asked.name, asked.venue_name || null, asked.venue_id || null, asked.venue_address || null,
      asked.event_time || null, asked.budget, asked.budgetContext, asked.ghost]
  );
  if (!rows[0]) return null;
  const { asked_ids: askedIds, ...flock } = rows[0];
  if (askedIds.some((uid) => !asked.wantedIds.includes(uid))) return null;
  // Somebody the first create could not invite is still the same request. Anybody it could have is new,
  // except on a rerun: it asks for the same people every time, and invites whoever its plan lacks.
  const missing = asked.wantedIds.filter((uid) => !askedIds.includes(uid));
  if (missing.length > 0 && !asked.rerun) {
    const fresh = await client.query(
      `SELECT 1 FROM users
        WHERE id = ANY($1::int[]) AND ${OPEN_TO_INVITER_SQL}
          AND NOT EXISTS (SELECT 1 FROM user_blocks b
                           WHERE (b.blocker_id = $2 AND b.blocked_id = users.id)
                              OR (b.blocked_id = $2 AND b.blocker_id = users.id))
        LIMIT 1`,
      [missing, asked.userId]
    );
    if (fresh.rows.length > 0) return null;
  }
  return { flock, invited_user_ids: askedIds };
}

router.post('/',
  // Creating a flock makes you an accepted member, which is what an unverified account may not
  // become.
  requireVerified,
  [
    // Two sentences for two mistakes.
    freeText(body('name'), 'flock name').isLength({ min: 1 }).withMessage('Flock name is required')
      .isLength({ max: NAME_MAX }).withMessage(`Flock name is too long (${NAME_MAX} characters max)`),
    freeText(body('venue_name').optional(), 'venue name').isLength({ max: VENUE_NAME_MAX }).withMessage('Venue name is too long'),
    freeText(body('venue_address').optional(), 'venue address').isLength({ max: VENUE_ADDRESS_MAX }).withMessage('Venue address is too long'),
    // Google place id shape (utils/places.js).
    scalarOnly(body('venue_id').optional({ checkFalsy: true }), 'venue id').trim().custom(isPlaceIdShaped).withMessage('Invalid venue id'),
    scalarOnly(body('venue_latitude').optional(), 'latitude').isFloat(),
    scalarOnly(body('venue_longitude').optional(), 'longitude').isFloat(),
    // The column is NUMERIC(2,1), so 10 or more would be a 500.
    scalarOnly(body('venue_rating').optional(), 'rating').isFloat({ min: 0, max: 5 }),
    scalarOnly(body('venue_photo_url').optional(), 'photo url').trim(),
    eventTimeField(body('event_time').optional()),
    body('invited_user_ids').optional().isArray({ max: 25 }).withMessage('invited_user_ids must be an array'),
    // isBoolean accepts the string "false", and `!!` would read that as true.
    scalarOnly(body('budget_enabled').optional(), 'budget flag').isBoolean().toBoolean(true),
    freeText(body('budget_context').optional(), 'budget note').isLength({ max: BUDGET_CONTEXT_MAX }).withMessage('Budget note is too long'),
    scalarOnly(body('ghost_mode_enabled').optional(), 'ghost mode flag').isBoolean().toBoolean(true),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        console.error('[Flock Create] Validation error:', errors.array());
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { name, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, invited_user_ids, budget_enabled, budget_context, ghost_mode_enabled } = req.body;

      // UGC text filter on user-writable flock fields (Apple 1.2).
      if (rejectIfProfane(res, name)) return;
      if (budget_context && rejectIfProfane(res, budget_context)) return;
      // Google's text is screened as Google's text; see moderateVenueText.
      if (venue_name && rejectIfProfaneVenue(res, venue_name, venue_id)) return;
      if (venue_address && rejectIfProfaneVenue(res, venue_address, venue_id)) return;
      // Photo URLs render as <img> for every member — proxy path only.
      const safePhotoUrl = safeVenuePhotoUrl(venue_photo_url);

      let lateFacts = null;
      const facts = venue_name && venue_id && (venue_latitude === undefined || venue_longitude === undefined)
        ? await placeFacts(req.user.id, venue_id, (answer) => { lateFacts = answer; }) : null;

      console.log('[Flock Create] User:', req.user.id, '| Name:', name, '| Venue:', venue_name || '(none)');

      // Who to push to once the transaction is done with, and about which flock.
      let pushTargets = [];
      let pushFlock = null;

      const wantedIds = [...new Set((invited_user_ids || []).map((v) => parseInt(v, 10)))]
        .filter((uid) => Number.isInteger(uid) && uid >= 1 && uid <= INT4_MAX && uid !== req.user.id);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const made = await planJustMade(client, {
          userId: req.user.id, name, venue_name, venue_id, venue_address, event_time, wantedIds,
          budget: !!budget_enabled, budgetContext: budget_context || null, ghost: budget_enabled ? !!ghost_mode_enabled : false,
        });
        if (made) {
          await client.query('COMMIT');
          console.log('[Flock Create] Same request again, answered with flock id:', made.flock.id);
          return res.status(201).json(made);
        }

        const flockResult = await client.query(
          `INSERT INTO flocks (name, creator_id, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, budget_enabled, budget_context, ghost_mode_enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING *`,
          [name, req.user.id, venue_name || null, venue_address || facts?.address || null, venue_id || null, venue_latitude || facts?.latitude || null, venue_longitude || facts?.longitude || null, venue_rating || facts?.rating || null, safePhotoUrl || facts?.photo || null, event_time || null, !!budget_enabled, budget_context || null, budget_enabled ? !!ghost_mode_enabled : false]
        );

        const flock = flockResult.rows[0];
        console.log('[Flock Create] Flock created with id:', flock.id);

        await client.query(
          `INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')`,
          [flock.id, req.user.id]
        );

        const invitedUids = [];
        if (wantedIds.length > 0) {
          // Candidate pass — pure bookkeeping, no I/O.
          const candidates = [];
          for (const uid of wantedIds) {
            if (!inviteBudget.allow(req.user.id)) break;
            candidates.push(uid);
          }

          if (candidates.length > 0) {
            const realUsers = await client.query(
              `SELECT id FROM users WHERE id = ANY($1::int[])
                  AND ${OPEN_TO_INVITER_SQL}`,
              [candidates, req.user.id]
            );
            const exists = new Set(realUsers.rows.map((r) => r.id));

            // Same bidirectional rule as utils/blocks.js, asked once.
            const blockRows = await client.query(
              `SELECT blocker_id, blocked_id FROM user_blocks
               WHERE (blocker_id = $1 AND blocked_id = ANY($2::int[]))
                  OR (blocked_id = $1 AND blocker_id = ANY($2::int[]))`,
              [req.user.id, candidates]
            );
            const blocked = new Set(
              blockRows.rows.map((r) => (r.blocker_id === req.user.id ? r.blocked_id : r.blocker_id))
            );

            for (const uid of candidates) {
              if (!exists.has(uid) || blocked.has(uid)) continue;
              invitedUids.push(uid);
            }

            if (invitedUids.length > 0) {
              await client.query(
                // $1::int is explicit on purpose: in INSERT ...
                `INSERT INTO flock_members (flock_id, user_id, status)
                 SELECT $1::int, t.uid, 'invited' FROM UNNEST($2::int[]) AS t(uid)
                 ON CONFLICT (flock_id, user_id) DO NOTHING`,
                [flock.id, invitedUids]
              );
            }
          }
          console.log('[Flock Create] Invited', invitedUids.length, 'users');
        }

        await client.query('COMMIT');
        console.log('[Flock Create] Success - flock id:', flock.id);
        if (lateFacts) lateFacts.then((late) => savePlaceFacts(flock.id, venue_id, late));

        // Only the ones actually inserted.
        if (invitedUids.length > 0) {
          const io = req.app.get('io');
          if (io) {
            for (const uid of invitedUids) {
              io.to(`user:${uid}`).emit('flock_invite_received', {
                flockId: flock.id,
                flockName: flock.name,
                invitedBy: { userId: req.user.id, name: req.user.name },
                // Just made, inside this transaction: open by construction.
                finished: false,
                // What the invite card needs to ask for a decision.
                eventTime: flock.event_time || null,
                venueName: flock.venue_name || null,
                goingCount: 1,
              });
            }
          }
        }

        res.status(201).json({ flock, invited_user_ids: invitedUids });
        // So the push runs after the connection is released.
        pushTargets = invitedUids.map((uid) => ({ user_id: uid }));
        pushFlock = { id: flock.id, name: flock.name };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // This is the door most invites come through.
      if (pushTargets.length > 0 && pushFlock) {
        await pushInvitesToOffline({
          io: req.app.get('io'),
          inviter: req.user,
          flockId: pushFlock.id,
          flockName: pushFlock.name,
          invited: pushTargets,
        });
      }
    } catch (err) {
      console.error('[Flock Create] Error:', err.message);
      console.error('[Flock Create] Detail:', err.detail || 'none');
      // The push runs after the response, so a failure there must not answer twice.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to create flock' });
    }
  }
);

// Completed or cancelled plans the caller was accepted in, newest first, at most 50.
router.get('/history', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT f.id, f.name, f.status, f.event_time, f.venue_name, f.venue_address,
              f.venue_id AS venue_place_id,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', hu.id,
                        'name', hu.name,
                        -- The >12000 guard every other avatar read carries. It matters most here:
                        -- the roster is nested per flock, so one uploaded photo would ship once for
                        -- every finished plan its owner is in.
                        'profile_image_url', CASE WHEN LENGTH(hu.profile_image_url) > 12000
                                                  THEN NULL ELSE hu.profile_image_url END)
                        ORDER BY hm.joined_at, hu.id), '[]'::json)
                 FROM flock_members hm
                 JOIN users hu ON hu.id = hm.user_id
                WHERE hm.flock_id = f.id AND hm.status = 'accepted') AS members
         FROM flocks f
         JOIN flock_members fm ON fm.flock_id = f.id AND fm.user_id = $1 AND fm.status = 'accepted'
        WHERE f.status IN ('completed', 'cancelled')
        ORDER BY f.event_time DESC NULLS LAST, f.id DESC
        LIMIT 50`,
      [req.user.id]
    );

    // Same block rule as GET /:id: blocked people's names and faces are withheld.
    const invisible = new Set(await getInvisibleUserIds(req.user.id));
    const flocks = result.rows.map((f) => ({
      ...f,
      members: (f.members || []).filter((m) => !invisible.has(m.id)),
    }));

    res.json({ flocks });
  } catch (err) {
    console.error('Get flock history error:', err);
    res.status(500).json({ error: 'Failed to get flock history' });
  }
});

router.get('/:id', param('id').isInt({ min: 1, max: INT4_MAX }), async (req, res) => {
  try {
    if (rejectInvalid(req, res, 'Invalid flock ID')) return;

    const flockId = req.params.id;

    const membership = await pool.query(
      prepared('flock-membership-status', 'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2'),
      [flockId, req.user.id]
    );
    if (membership.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }

    // Named (db/prepared.js), and `f.*` is why the 0A000 fallback there exists.
    const flockResult = await pool.query(prepared('flock-detail',
      `SELECT f.*,
              CASE WHEN f.budget_locked = true
                    AND ${settledSharersOf('f.id')} >= 3
                   THEN f.budget_ceiling ELSE NULL END AS budget_ceiling,
              -- Same host rule as the list route, here so the invite preview below, which returns
              -- before any roster filtering, has it too.
              CASE WHEN EXISTS (
                SELECT 1 FROM user_blocks b
                WHERE (b.blocker_id = $2 AND b.blocked_id = f.creator_id)
                   OR (b.blocker_id = f.creator_id AND b.blocked_id = $2)
              ) THEN NULL ELSE u.name END AS creator_name,
              -- The divisor of a new bill, as on the list (billableCountOf).
              -- The invite card below picks its own fields and never sends it.
              ${billableCountOf('f.id')} AS billable_count
       FROM flocks f
       JOIN users u ON u.id = f.creator_id
       WHERE f.id = $1`),
      [flockId, req.user.id]
    );

    if (flockResult.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }

    if (membership.rows[0].status !== 'accepted') {
      const inv = flockResult.rows[0];
      const cnt = await pool.query(
        `SELECT
           (SELECT COUNT(*) FROM flock_members WHERE flock_id = $1 AND status = 'accepted')::int AS n,
           (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status = 'in'
              AND COALESCE(is_hidden, false) = false)::int AS guests`,
        [flockId]
      );
      return res.json({
        flock: {
          id: inv.id,
          name: inv.name,
          venue_name: inv.venue_name,
          event_time: inv.event_time,
          creator_name: inv.creator_name,
          member_count: cnt.rows[0].n,
          // Counts only — an invitee still gets no names, guests included.
          guest_count: cnt.rows[0].guests,
          going_count: cnt.rows[0].n + cnt.rows[0].guests,
          member_status: membership.rows[0].status,
          // Same derived boolean the list card carries (one shape, pinned).
          finished: inv.status === 'completed' || inv.status === 'cancelled',
        },
        members: [],
        guests: [],
        invitePreview: true,
      });
    }

    // Together: none reads another's result.
    const [membersResult, guestsResult, votesResult, guestVotesResult, invisibleIds] = await Promise.all([
      pool.query(prepared('flock-detail-roster',
        `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, u.reliability_score, fm.status, fm.attendance, fm.joined_at, fm.reconfirmed_at,
                (fm.reconfirmed_at IS NOT NULL AND fm.reconfirmed_at >= (SELECT reconfirm_opened_at FROM flocks WHERE id = fm.flock_id)) AS reconfirmed
         FROM flock_members fm
         JOIN users u ON u.id = fm.user_id
         WHERE fm.flock_id = $1
         ORDER BY fm.joined_at ASC`),
        [flockId]
      ),
      pool.query(prepared('flock-guest-rsvps', GUEST_RSVP_SELECT), [flockId]),
      // Counted as routes/venues.js collectVoteRows does: accepted members not banned, and guests
      // who are a visible 'in'.
      pool.query(prepared('flock-member-voters',
        `SELECT COUNT(DISTINCT vv.user_id) AS voters
         FROM venue_votes vv
         JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id AND fm.status = 'accepted'
         JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
         WHERE vv.flock_id = $1`),
        [flockId]
      ),
      pool.query(prepared('flock-guest-voters',
        `SELECT COUNT(DISTINCT gv.guest_rsvp_id) AS voters
         FROM guest_votes gv
         JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id
         WHERE gv.flock_id = $1 AND COALESCE(gr.is_hidden, false) = false AND gr.status = 'in'`),
        [flockId]
      ),
      // The caller's block set, applied at `visibleMembers` at the bottom of the handler.
      getInvisibleUserIds(req.user.id),
    ]);
    const guests = guestsResult.rows.map(toGuestEntry);

    // ── Momentum Meter calculation ──
    const flock = flockResult.rows[0];
    flock.budget_ceiling = settledCeiling(flock.budget_locked, flock.budget_ceiling);
    const members = membersResult.rows;
    // Counts come from the FULL roster on purpose (see visibleMembers below).
    const counts = combineRsvpCounts(members, guests);
    const totalMembers = counts.total;
    const accepted = counts.accepted;   // members + guests who said yes
    const responded = counts.responded;

    let score = 0;

    // RSVP progress (0-30 pts) — based on response rate
    if (totalMembers > 0) {
      score += Math.round((responded / totalMembers) * 15); // responses
      score += Math.round((accepted / totalMembers) * 15);  // acceptances
    }

    // Venue set (20 pts)
    const hasVenue = flock.venue_name && flock.venue_name !== 'TBD';
    if (hasVenue) score += 20;

    // Guests are in the denominator, so their votes have to count too.
    const uniqueVoters =
      parseInt(votesResult.rows[0].voters || 0) + parseInt(guestVotesResult.rows[0].voters || 0);
    if (accepted > 0) {
      score += Math.min(10, Math.round((uniqueVoters / accepted) * 10));
    }

    if (flock.event_time) score += 10;

    if (flock.budget_enabled) {
      const budgetResult = await pool.query(
        'SELECT COUNT(*) AS submissions FROM budget_submissions WHERE flock_id = $1',
        [flockId]
      );
      const submissions = parseInt(budgetResult.rows[0].submissions || 0);
      // The numerator can include guests (migration 071) while the denominator stays members.
      if (counts.memberAccepted > 0) {
        score += Math.min(10, Math.round((submissions / counts.memberAccepted) * 10));
      }
      if (flock.budget_locked) score += 10;
    } else {
      // No budget = auto-fill those 20 pts based on other signals
      score += 20;
    }

    if (flock.status === 'confirmed' || flock.status === 'locked') score += 10;

    score = Math.min(100, score);

    let stage;
    if (flock.status === 'completed') stage = 'complete';
    else if (score >= 85) stage = 'lets_go';
    else if (score >= 65) stage = 'locked_in';
    else if (score >= 40) stage = 'almost_there';
    else if (score >= 15) stage = 'building';
    else stage = 'idea';

    const momentum = {
      score, stage, accepted, totalMembers, responded, hasVenue,
      hasTime: !!flock.event_time, uniqueVoters,
      // Broken out so the UI can say "4 going (2 guests)" without re-deriving it.
      memberAccepted: counts.memberAccepted,
      guestsGoing: counts.guestsGoing,
      guestCount: counts.guestCount,
    };

    // For the surfaces that read the flock row rather than the roster.
    flock.member_count = counts.memberAccepted;
    flock.guest_count = counts.guestsGoing;
    flock.going_count = counts.accepted;

    // The count stays; the name and face are what stop being served.
    const invisible = new Set(invisibleIds);
    const visibleMembers = members.filter((m) => !invisible.has(m.id));

    let reconfirm = null;
    if (flock.reconfirm_opened_at) {
      const state = await reconfirmState((q, p) => pool.query(q, p), flockId);
      const mine = members.find((m) => String(m.id) === String(req.user.id));
      reconfirm = { ...state, me: !!(mine && mine.reconfirmed === true) };
    }

    res.json({
      flock,
      members: visibleMembers,
      guests,
      momentum,
      reconfirm,
    });
  } catch (err) {
    console.error('Get flock error:', err);
    res.status(500).json({ error: 'Failed to get flock' });
  }
});

router.put('/:id',
  [
    // Every check here names its message.
    param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    // Same sanitizer, same lengths, same order as POST / above.
    freeText(body('name').optional(), 'flock name').isLength({ min: 1 }).withMessage('Flock name is required')
      .isLength({ max: NAME_MAX }).withMessage(`Flock name is too long (${NAME_MAX} characters max)`),
    freeText(body('venue_name').optional(), 'venue name').isLength({ max: VENUE_NAME_MAX }).withMessage('Venue name is too long'),
    freeText(body('venue_address').optional(), 'venue address').isLength({ max: VENUE_ADDRESS_MAX }).withMessage('Venue address is too long'),
    // Google place id shape (utils/places.js).
    scalarOnly(body('venue_id').optional({ checkFalsy: true }), 'venue id').trim().custom(isPlaceIdShaped).withMessage('Invalid venue id'),
    scalarOnly(body('venue_latitude').optional(), 'latitude').isFloat().withMessage('Invalid latitude'),
    scalarOnly(body('venue_longitude').optional(), 'longitude').isFloat().withMessage('Invalid longitude'),
    // The column is NUMERIC(2,1), so 10 or more would be a 500.
    scalarOnly(body('venue_rating').optional(), 'rating').isFloat({ min: 0, max: 5 }).withMessage('Rating must be between 0 and 5'),
    scalarOnly(body('venue_photo_url').optional(), 'photo url').trim(),
    eventTimeField(body('event_time').optional()),
    // isIn() accepts ["planning"], which would reach the column as an array.
    scalarOnly(body('status').optional(), 'status').isIn(['planning', 'confirmed', 'completed', 'cancelled'])
      .withMessage('Status must be planning, confirmed, completed, or cancelled'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = req.params.id;

      const flock = await pool.query('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
      if (flock.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (flock.rows[0].creator_id !== req.user.id) {
        // 404, because a 403 would tell an outsider the plan exists.
        if (!(await hasMembershipRow(flockId, req.user.id))) {
          return res.status(404).json({ error: 'Flock not found' });
        }
        return res.status(403).json({ error: 'Only the creator can update this flock' });
      }

      const { name, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, status } = req.body;

      let wasStatus;
      if (status !== undefined && status !== null) {
        const was = await pool.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
        wasStatus = was.rows[0] && was.rows[0].status;
        if ((wasStatus === 'completed' || wasStatus === 'cancelled') && status !== wasStatus) {
          return res.status(409).json({ error: 'This plan is finished and cannot be reopened' });
        }
      }

      if (name && rejectIfProfane(res, name)) return;
      if (venue_name && rejectIfProfaneVenue(res, venue_name, venue_id)) return;
      if (venue_address && rejectIfProfaneVenue(res, venue_address, venue_id)) return;
      const safePhotoUrl = safeVenuePhotoUrl(venue_photo_url);

      // created_at is the one time here nobody can move, so event_time is held to it.
      if (event_time !== undefined && event_time !== null) {
        const current = await pool.query('SELECT created_at, status FROM flocks WHERE id = $1', [flockId]);
        if (current.rows.length === 0) {
          return res.status(404).json({ error: 'Flock not found' });
        }
        if (current.rows[0].status === 'completed') {
          return res.status(409).json({ error: 'This plan is finished, so its time cannot be changed' });
        }
        const createdAt = current.rows[0].created_at ? new Date(current.rows[0].created_at).getTime() : null;
        const requested = new Date(event_time).getTime();
        if (Number.isFinite(createdAt) && Number.isFinite(requested) && requested < createdAt - 60000) {
          return res.status(400).json({ error: 'A plan cannot be scheduled for before it was created' });
        }
      }

      // "Still in for 9?" is no answer for 11, or for another place, so either change clears the
      // night-of answers. The sweep asks again (services/reconfirmSweep.js).
      const leftConfirmed = status !== undefined && status !== null && status !== 'confirmed' && status !== 'completed';
      const placeSent = venue_name !== undefined && venue_name !== null;
      const mayCloseWindow = (event_time !== undefined && event_time !== null) || placeSent || leftConfirmed;
      // A different venue replaces every venue column, so the last one's pin or photo never stays
      // under the new name. For the same venue, an empty address keeps the stored one.
      const runFlockUpdate = (db) => db.query(
        `UPDATE flocks
         SET name = COALESCE($1, name),
             venue_name = COALESCE($2::text, venue_name),
             venue_address = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                  THEN $3::text ELSE COALESCE(NULLIF($3::text, ''), venue_address) END,
             venue_id = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                             THEN $4::text ELSE COALESCE($4::text, venue_id) END,
             venue_latitude = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                   THEN $5::double precision ELSE COALESCE($5::double precision, venue_latitude) END,
             venue_longitude = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                    THEN $6::double precision ELSE COALESCE($6::double precision, venue_longitude) END,
             venue_rating = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                 THEN $7::numeric ELSE COALESCE($7::numeric, venue_rating) END,
             venue_photo_url = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                    THEN $8::text ELSE COALESCE($8::text, venue_photo_url) END,
             event_time = COALESCE($9, event_time),
             status = COALESCE($10::text, status),
             confirmed_at = CASE WHEN $10::text = 'confirmed' AND status IS DISTINCT FROM 'confirmed'
                                 THEN COALESCE(confirmed_at, NOW()) ELSE confirmed_at END,
             updated_at = NOW()
         WHERE id = $11
           AND ($10::text IS NULL OR $10::text = status OR status IS NULL OR status NOT IN ('completed', 'cancelled'))
         RETURNING *`,
        [name, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, safePhotoUrl, event_time, status, flockId]
      );
      let result;
      let reconfirmReset = false;
      let timeMoved = false;
      let placeMoved = false;
      // A place sent again as it already is: nothing to tell anybody.
      let placeChanged = false;
      if (mayCloseWindow) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          if (event_time !== undefined && event_time !== null) {
            const held = await client.query(
              'SELECT event_time = $2::timestamp AS same_time FROM flocks WHERE id = $1 FOR UPDATE',
              [flockId, event_time]
            );
            // The time the plan already has is not a new time.
            timeMoved = held.rows[0]?.same_time !== true;
          }
          if (placeSent) {
            // The update's own rule for a different venue. Once the plan has started, the answers are
            // the record of the night and stay.
            const at = await client.query(
              `SELECT CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id
                           ELSE $2::text IS DISTINCT FROM venue_name END AS place_changed,
                      status = 'confirmed' AND event_time > (NOW() AT TIME ZONE 'UTC')
                      AND CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id
                               ELSE $2::text IS DISTINCT FROM venue_name END AS place_moved
                 FROM flocks WHERE id = $1 FOR NO KEY UPDATE`,
              [flockId, venue_name, venue_id]
            );
            placeMoved = at.rows[0]?.place_moved === true;
            placeChanged = at.rows[0]?.place_changed === true;
          }
          result = await runFlockUpdate(client);
          if (result.rowCount > 0 && result.rows[0].reconfirm_opened_at && (timeMoved || placeMoved || leftConfirmed)) {
            await client.query('UPDATE flocks SET reconfirm_opened_at = NULL WHERE id = $1', [flockId]);
            await client.query('UPDATE flock_members SET reconfirmed_at = NULL WHERE flock_id = $1', [flockId]);
            await client.query('UPDATE guest_rsvps SET reconfirmed_at = NULL WHERE flock_id = $1', [flockId]);
            reconfirmReset = true;
          }
          // Only ever later: moving a plan earlier shortens nothing.
          if (result.rowCount > 0 && event_time !== undefined && event_time !== null) {
            await client.query(
              `UPDATE flock_invite_links il
                  SET expires_at = GREATEST(il.expires_at, (f.event_time AT TIME ZONE 'UTC') + INTERVAL '7 days')
                 FROM flocks f
                WHERE f.id = il.flock_id
                  AND il.flock_id = $1
                  AND il.revoked = false
                  AND il.expires_at > NOW()`,
              [flockId]
            );
          }
          await client.query('COMMIT');
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
        if (reconfirmReset) result.rows[0].reconfirm_opened_at = null;
      } else {
        result = await runFlockUpdate(pool);
      }

      // The write checks this too, or a plan closed in between would be reopened.
      if (result.rowCount === 0) {
        const now = await pool.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
        if (now.rows.length === 0) {
          return res.status(404).json({ error: 'Flock not found' });
        }
        return res.status(409).json({ error: 'This plan is finished and cannot be reopened' });
      }
      // After the write, so a slow lookup cannot save this pick over a later one.
      if (venue_name) result.rows[0] = await withPlaceFacts(req.user.id, result.rows[0]);

      const io = req.app.get('io');
      const updated = result.rows[0];

      if (io) {
        // Guarded: a fan-out failure must not 500 an update that already committed.
        try {
          const audience = await readFlockAudience(flockId, req.user.id, { includeInvited: true });
          const finished = updated.status === 'completed' || updated.status === 'cancelled';
          await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_updated', {
            flockId: parseInt(flockId),
            name: updated.name,
            venue_name: updated.venue_name,
            venue_address: updated.venue_address,
            venue_id: updated.venue_id,
            venue_latitude: updated.venue_latitude,
            venue_longitude: updated.venue_longitude,
            venue_rating: updated.venue_rating,
            venue_photo_url: updated.venue_photo_url,
            event_time: updated.event_time,
            status: updated.status,
            updatedBy: req.user.name,
            // True only when this edit closed a night-of window.
            reconfirm_reset: reconfirmReset,
          }, { audience: { ...audience, invited: [] } });
          await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_updated', {
            flockId: parseInt(flockId),
            name: updated.name,
            venue_name: updated.venue_name,
            event_time: updated.event_time,
            finished,
            ...(finished ? { status: updated.status } : {}),
            updatedBy: req.user.name,
            reconfirm_reset: reconfirmReset,
          }, { audience: { ...audience, members: [] } });
        } catch (e) {
          console.error('flock_updated fan-out failed:', e.message);
        }
      }

      // Auto-populate research analytics on completion or cancellation
      if (status === 'completed' || status === 'cancelled') {
        try {
          const memberCount = await pool.query(
            "SELECT COUNT(*) AS cnt FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
            [flockId]
          );
          const budgetInfo = await pool.query(
            `SELECT COUNT(*) AS sub_count, COUNT(*) FILTER (WHERE skipped = true) AS skip_count
             FROM budget_submissions WHERE flock_id = $1`,
            [flockId]
          );
          const ff = updated;
          // To the host closing the plan after the night, whatever the column's name says.
          const minutesElapsed = Math.round((Date.now() - new Date(ff.created_at).getTime()) / 60000);

          let stallPoint = 'completed';
          if (status === 'cancelled') {
            const accepted = parseInt(memberCount.rows[0].cnt);
            if (accepted < 2) stallPoint = 'rsvp';
            else if (ff.budget_enabled && !ff.budget_locked) stallPoint = 'budget';
            else if (!ff.venue_name) stallPoint = 'venue';
            else stallPoint = 'confirmation';
          }

          await pool.query(
            `INSERT INTO research_analytics
              (flock_id, group_size, budget_enabled, budget_ceiling, submission_count, skip_count,
               flock_completed, venue_price_level_selected, time_to_confirmation, stall_point)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (flock_id) DO NOTHING`,
            [
              flockId,
              parseInt(memberCount.rows[0].cnt),
              ff.budget_enabled || false,
              ff.budget_ceiling ? parseFloat(ff.budget_ceiling) : null,
              parseInt(budgetInfo.rows[0].sub_count),
              parseInt(budgetInfo.rows[0].skip_count),
              status === 'completed',
              null,
              minutesElapsed,
              stallPoint,
            ]
          );
        } catch (analyticsErr) {
          console.error('Research analytics error (non-fatal):', analyticsErr.message);
        }
      }

      const flockResponse = { ...result.rows[0] };
      if (flockResponse.budget_ceiling != null) {
        // An unlocked flock has no published number, so this costs no query.
        flockResponse.budget_ceiling = settledCeiling(flockResponse.budget_locked, flockResponse.budget_ceiling);
        // Settled, so the crowd it settled over decides, as on every reader.
        if (flockResponse.budget_ceiling != null
            && !(await settledCrowdHolds((q, p) => pool.query(q, p), flockId))) {
          flockResponse.budget_ceiling = null;
        }
      }
      res.json({ flock: flockResponse });

      // After the response: the update is committed.
      const newlyConfirmed = status === 'confirmed' && wasStatus !== 'confirmed';
      if (newlyConfirmed) {
        try {
          const membersResult = await pool.query(
            "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
            [flockId, req.user.id]
          );
          // No time here: event_time is naive and this process runs in UTC, so it would print the
          // wrong hour.
          const where = [updated.name, updated.venue_name].filter(Boolean).join(' at ');
          const bodyText = where ? `${where} is on.` : 'Your plan is on.';
          // allSettled so one member's failed delivery does not abort the rest.
          await Promise.allSettled(
            membersResult.rows.map((m) => pushIfOffline(io, m.user_id,
              "It's happening!",
              bodyText,
              { type: 'flock_confirmed', flockId: String(flockId) }
            ))
          );
        } catch (pushErr) {
          console.error('Flock confirmed push error:', pushErr.message);
        }
      }

      const cancelled = status === 'cancelled' && wasStatus !== 'cancelled';
      // A confirm that also carries the final time is ONE announcement, not two.
      const moved = status !== 'cancelled' && !newlyConfirmed
        && (timeMoved || placeChanged || name !== undefined);
      if ((cancelled || moved) && isPushConfigured()) {
        try {
          const membersResult = await pool.query(
            "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
            [flockId, req.user.id]
          );
          const planName = updated.name || 'your plan';
          let title;
          let bodyText;
          if (cancelled) {
            title = 'Plan cancelled';
            bodyText = `${planName} is off.`;
          } else if (timeMoved) {
            title = 'Plan updated';
            // The app shows the correct local time on open.
            bodyText = `${planName} has a new time. Open it to see when.`;
          } else if (placeChanged) {
            title = 'Plan updated';
            bodyText = updated.venue_name ? `${planName} is now at ${updated.venue_name}.` : `${planName} has a new spot.`;
          } else {
            title = 'Plan updated';
            bodyText = `This plan is now called ${planName}.`;
          }
          await Promise.allSettled(
            membersResult.rows.map((m) => pushIfOfflineDebounced(io, m.user_id, title, bodyText, {
              type: cancelled ? 'flock_cancelled' : 'flock_updated',
              flockId: String(flockId),
            }))
          );
        } catch (pushErr) {
          console.error('Flock update push error:', pushErr.message);
        }
      }
    } catch (err) {
      console.error('Update flock error:', err);
      // This runs after the response, so a failure must not answer twice.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to update flock' });
    }
  }
);

router.delete('/:id', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    const flock = await pool.query('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
    if (flock.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }
    if (flock.rows[0].creator_id !== req.user.id) {
      // Same existence-oracle rule as PUT — outsiders get 404, not 403.
      if (!(await hasMembershipRow(flockId, req.user.id))) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      return res.status(403).json({ error: 'Only the creator can delete this flock' });
    }

    // One transaction under the lock bill creation takes.
    const io = req.app.get('io');
    const client = await pool.connect();
    let cancelRecipients = [];
    let flockName = null;
    let audience = null;
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
      if (await outstandingBillFor(flockId, client)) {
        await client.query('ROLLBACK').catch(() => {});
        return res.status(409).json({ error: OUTSTANDING_BILL_MESSAGE });
      }
      const nameResult = await client.query('SELECT name FROM flocks WHERE id = $1', [flockId]);
      flockName = nameResult.rows[0]?.name;
      // Read first: the DELETE cascades the members away.
      if (io) {
        audience = await readFlockAudience(flockId, req.user.id, { includeInvited: true, db: client });
      }
      if (isPushConfigured()) {
        cancelRecipients = audience ? audience.members : (await client.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, req.user.id]
        )).rows.map((m) => m.user_id);
      }
      await client.query(PRESERVE_REPORTED_PLAN_CONTENT_SQL, [flockId]);
      const removed = await client.query('DELETE FROM flocks WHERE id = $1', [flockId]);
      if (removed.rowCount === 0) {
        await client.query('ROLLBACK').catch(() => {});
        return res.status(404).json({ error: 'Flock not found' });
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
    if (io && audience) {
      await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_deleted', {
        flockId: parseInt(flockId), flockName, deletedBy: req.user.name,
      }, { audience }).catch((e) => console.error('flock_deleted fan-out failed:', e.message));
    }
    announceFlockSharesEnded(io, flockId);
    res.json({ message: 'Flock deleted' });

    // This is the one notification that cannot wait for the next launch.
    if (cancelRecipients.length > 0) {
      try {
        const cancelledName = flockName || 'A plan';
        await Promise.allSettled(
          cancelRecipients.map((userId) => pushIfOffline(io, userId,
            'Plan cancelled',
            `${cancelledName} is off.`,
            { type: 'flock_cancelled' }
          ))
        );
      } catch (pushErr) {
        console.error('Flock deleted push error:', pushErr.message);
      }
    }
  } catch (err) {
    console.error('Delete flock error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to delete flock' });
  }
});

// Any accepted member can share it. One active link per flock; { regenerate: true } revokes the old
// one and is for the creator only.
router.post('/:id/invite-link', requireVerified, param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;
    const member = await pool.query(
      "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
      [flockId, req.user.id]
    );
    if (member.rows.length === 0) {
      return res.status(403).json({ error: 'Not a member of this flock' });
    }

    const flockResult = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
    if (flockResult.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }
    if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
      return res.status(409).json({
        error: 'This plan is finished and cannot accept new invites',
        code: 'FLOCK_CLOSED',
      });
    }

    if (req.body?.regenerate) {
      const owner = await pool.query('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
      if (!owner.rows[0]) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (owner.rows[0].creator_id !== req.user.id) {
        return res.status(403).json({ error: 'Only the creator can replace this invite link' });
      }
      await pool.query('UPDATE flock_invite_links SET revoked = true WHERE flock_id = $1', [flockId]);
    }

    // An expired one is dead to the join path too.
    const existing = await pool.query(
      'SELECT token FROM flock_invite_links WHERE flock_id = $1 AND revoked = false AND expires_at > NOW() LIMIT 1',
      [flockId]
    );
    let token = existing.rows[0]?.token;
    if (!token) {
      const { newLinkToken } = require('./guest');
      token = newLinkToken();
      const inserted = await pool.query(
        `INSERT INTO flock_invite_links (token, flock_id, created_by, expires_at)
         SELECT $1, f.id, $3, ${LINK_EXPIRES_AT_SQL}
         FROM flocks f
          WHERE f.id = $2
            AND f.status NOT IN ('completed', 'cancelled')
         RETURNING token`,
        [token, flockId, req.user.id]
      );
      if (inserted.rowCount === 0) {
        // The write carries the closed-plan rule, so a cancel in between mints nothing.
        const now = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
        if (now.rows.length === 0) return res.status(404).json({ error: 'Flock not found' });
        return res.status(409).json({
          error: 'This plan is finished and cannot accept new invites',
          code: 'FLOCK_CLOSED',
        });
      }
    }

    // baseWebUrl, not a raw env read with a preview-domain fallback.
    const base = inviteBase();
    res.json({ token, url: `${base}/i/${token}` });
  } catch (err) {
    console.error('Invite link error:', err);
    res.status(500).json({ error: 'Could not create invite link' });
  }
});

// The window opens a few hours before the plan and closes at its time (utils/reconfirm.js). A
// second tap answers with the current count.
router.post('/:id/reconfirm', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = parseInt(req.params.id);

    const membership = await pool.query(
      'SELECT status, reconfirmed_at FROM flock_members WHERE flock_id = $1 AND user_id = $2',
      [flockId, req.user.id]
    );
    if (membership.rows.length === 0) return res.status(404).json({ error: 'Flock not found' });
    if (membership.rows[0].status !== 'accepted') {
      return res.status(403).json({ error: 'Say yes to the plan first' });
    }

    const run = (q, p) => pool.query(q, p);
    const before = await reconfirmState(run, flockId);
    if (!before.open) {
      return res.status(409).json({
        code: 'NOT_OPEN',
        error: notOpenMessage(before),
      });
    }

    // Re-checks the window in the same statement.
    const write = await pool.query(RECONFIRM_MEMBER_WRITE_SQL, [flockId, req.user.id]);
    const after = await reconfirmState(run, flockId);
    if ((write.rowCount || 0) === 0) {
      if (!after.open) {
        return res.status(409).json({
          code: 'NOT_OPEN',
          error: 'That window just closed. The plan moved or was called off.',
        });
      }
      return res.json({ reconfirmed: true, already: true, count: after.count, total: after.total, deadline: after.deadline });
    }
    res.json({ reconfirmed: true, count: after.count, total: after.total, deadline: after.deadline });

    // After the response: the answer is committed.
    try {
      const io = req.app.get('io');
      if (io) {
        await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_reconfirmed', {
          flockId,
          userId: req.user.id,
          name: req.user.name,
          isGuest: false,
          count: after.count,
          total: after.total,
        });
      }
    } catch (emitErr) {
      console.error('Reconfirm fan-out failed:', emitErr.message);
    }
  } catch (err) {
    console.error('Reconfirm error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not save that' });
  }
});

// Anything else is dropped, never refused: the accept is the point.
const GUEST_TOKEN_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CARRIED_GUEST_TOKENS = 20;
function carriedGuestTokens(body) {
  if (!body || typeof body !== 'object') return [];
  const raw = Array.isArray(body.guestTokens) ? body.guestTokens
    : (body.guestToken !== undefined ? [body.guestToken] : []);
  const out = [];
  for (const t of raw) {
    if (out.length >= MAX_CARRIED_GUEST_TOKENS) break;
    if (typeof t !== 'string' || !GUEST_TOKEN_SHAPE.test(t)) continue;
    const token = t.toLowerCase();
    if (!out.includes(token)) out.push(token);
  }
  return out;
}

router.post('/:id/join', requireVerified, param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    // The same 404 for a real id and a made-up one.
    const membership = await pool.query(
      'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
      [flockId, req.user.id]
    );
    if (membership.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }
    const flockState = await pool.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
    const flockStatus = flockState.rows[0] && flockState.rows[0].status;
    if (flockStatus === 'completed' || flockStatus === 'cancelled') {
      return res.status(409).json({ error: 'This plan is no longer open', code: 'FLOCK_CLOSED' });
    }

    // Under the lock bill creation takes, so a join cannot land after it reads the roster and be
    // left off the bill.
    const guestTokens = carriedGuestTokens(req.body);
    let retiredGuestIds = [];
    let carriedVote = null;

    const joinClient = await pool.connect();
    let result;
    try {
      await joinClient.query('BEGIN');
      // The vote lock before the plan's row, the order every vote writer uses.
      if (guestTokens.length > 0) {
        await lockVoteSlot((q, p) => joinClient.query(q, p), flockId, req.user.id);
      }
      await joinClient.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
      // Read again: a cancel waits for this lock, so this is what the accept commits against.
      const locked = await joinClient.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
      const lockedStatus = locked.rows[0] && locked.rows[0].status;
      if (lockedStatus === 'completed' || lockedStatus === 'cancelled') {
        await joinClient.query('ROLLBACK');
        return res.status(409).json({ error: 'This plan is no longer open', code: 'FLOCK_CLOSED' });
      }
      // Under the lock, as in the link door, so two people with a block between them cannot both
      // join at once.
      if (membership.rows[0].status !== 'accepted') {
        const blocked = await joinClient.query(ROSTER_BLOCK_SQL, [flockId, req.user.id]);
        if (blocked.rows.length > 0) {
          await joinClient.query('ROLLBACK');
          return res.status(403).json(ROSTER_BLOCK_REFUSAL);
        }
      }
      result = await joinClient.query(
        `UPDATE flock_members SET status = 'accepted', joined_at = NOW()
         WHERE flock_id = $1 AND user_id = $2 AND status <> 'accepted'
           AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.email_verified IS NOT FALSE)
         RETURNING *`,
        [flockId, req.user.id]
      );
      // Hidden, not deleted: a hidden row keeps its place under the cap.
      if (guestTokens.length > 0) {
        const hid = await joinClient.query(RETIRE_ON_INVITE_ACCEPT_SQL, [flockId, guestTokens, req.user.id]);
        retiredGuestIds = (hid.rows || []).map((r) => r.id);
        if (retiredGuestIds.length > 0) {
          carriedVote = await carryGuestVote((q, p) => joinClient.query(q, p), flockId, req.user.id, retiredGuestIds);
          if (carriedVote && carriedVote.closed) {
            await joinClient.query('ROLLBACK');
            return res.status(409).json({ error: 'This plan is no longer open', code: 'FLOCK_CLOSED' });
          }
          await carryGuestAnswers((q, p) => joinClient.query(q, p), flockId, req.user.id, retiredGuestIds);
        }
      }
      await joinClient.query('COMMIT');
    } catch (txErr) {
      await joinClient.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      joinClient.release();
    }
    const transitioned = result.rowCount > 0;

    let member = result.rows[0];
    if (!transitioned) {
      const current = await pool.query(
        'SELECT * FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [flockId, req.user.id]
      );
      member = current.rows[0];
      if (!member) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (member.status !== 'accepted') {
        return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
      }
    }

    // Unfiltered, like a takedown: a row disappearing names nobody.
    if (retiredGuestIds.length > 0) {
      const io = req.app.get('io');
      if (io) {
        for (const contentId of retiredGuestIds) {
          await emitToFlockMembers(io, flockId, 'content_removed', {
            contentType: 'guest_rsvp',
            contentId,
            flockId: parseInt(flockId),
          }).catch((e) => console.error('Guest row retire fan-out failed:', e.message));
        }
      }
    }

    if (transitioned) {
      const io = req.app.get('io');
      if (io) {
        // To each person's own room, because the host is rarely on the flock's screen. Block-aware.
        ownAvatar(req.user.id).then(async (userImage) => {
          const going = await goingCount((q, p) => pool.query(q, p), flockId);
          return emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_invite_responded', {
            flockId: parseInt(flockId),
            userId: req.user.id,
            userName: req.user.name,
            userImage,
            action: 'accepted',
            ...(going == null ? {} : { going }),
          });
        }).catch(() => {});
      }
    }

    res.json({ member });

    // After the response: the accept is committed and the joiner is not waiting on it.
    if (carriedVote) {
      await broadcastGuestVote(req.app.get('io'), flockId, carriedVote.venueName);
    }
    // The budget may have been waiting on the guest row. Never throws.
    if (retiredGuestIds.length > 0) await settleAfterPopulationChange(req.app.get('io'), parseInt(flockId, 10));

    // Push notification to flock creator, AFTER the response.
    if (transitioned) {
      try {
        const io = req.app.get('io');
        const flockData = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1', [flockId]);
        if (flockData.rows.length > 0 && flockData.rows[0].creator_id !== req.user.id) {
          // The first RSVP names the joiner; the rest go in one digest a minute later.
          const firstOfWindow = claimRsvpPush({
            io,
            flockId,
            hostId: flockData.rows[0].creator_id,
            flockName: flockData.rows[0].name,
            joinerName: req.user.name,
            joinerId: req.user.id,
          });
          if (firstOfWindow) {
            await pushIfOffline(io, flockData.rows[0].creator_id,
              `${req.user.name} is going!`,
              flockData.rows[0].name,
              { type: 'flock_rsvp', flockId: String(flockId), fromUserId: String(req.user.id) }
            );
          }
        }
      } catch (pushErr) {
        console.error('Join flock push error:', pushErr.message);
      }
    }
  } catch (err) {
    console.error('Join flock error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to join flock' });
  }
});

// The caller has checked that `inviter` is an accepted member and the flock exists.
async function inviteUsersToFlock({ io, inviter, flockId, flockName, userIds, refuseClosed = false }) {
  // Both ceilings (MAX_FLOCK_MEMBERSHIPS and MAX_FLOCK_ROWS).
  const rosterSize = await pool.query(
    `SELECT (SELECT COUNT(*)::int FROM flock_members fm_all WHERE fm_all.flock_id = $1) AS total,
            COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status IN ('invited', 'accepted')`,
    [flockId]
  );
  let seatsLeft = MAX_FLOCK_MEMBERSHIPS - (rosterSize.rows[0]?.n || 0);
  let rowsLeft = MAX_FLOCK_ROWS - (rosterSize.rows[0]?.total || 0);
  if (seatsLeft <= 0) {
    // The caller turns this into a 400.
    return { invited: [], throttled: false, full: true };
  }

  // Three reads for the whole list, not three per person.
  const invited = [];
  let throttled = false; // ran out of personal allowance
  let full = false;      // ran out of seats, or of rows, in this flock

  // A repeated id must not buy a second seat or budget unit.
  const seen = new Set();
  const candidates = [];
  for (const userId of userIds) {
    const uid = parseInt(userId, 10);
    if (!Number.isInteger(uid) || uid < 1 || uid > INT4_MAX || uid === inviter.id) continue;
    if (seen.has(uid)) continue;
    seen.add(uid);
    candidates.push(uid);
  }

  // Read 1 — who already has a row here.
  const statusByUid = new Map();
  if (candidates.length > 0) {
    const existingRows = await pool.query(
      'SELECT user_id, status FROM flock_members WHERE flock_id = $1 AND user_id = ANY($2::int[])',
      [flockId, candidates]
    );
    for (const row of existingRows.rows) statusByUid.set(Number(row.user_id), row.status);
  }

  // Everyone who could still cost something.
  const pending = candidates.filter((uid) => {
    const st = statusByUid.get(uid);
    if (st === 'accepted') { console.log('[Invite] User', uid, 'already accepted member, skipping'); return false; }
    if (st === 'invited') { console.log('[Invite] User', uid, 'already invited, skipping'); return false; }
    return true;
  });

  // Reads 2 and 3 — the directory and the block set, one round trip each.
  const allowance = inviteBudget.remaining(inviter.id);
  const names = new Map();
  const blocked = new Set();
  if (pending.length > 0 && Math.min(allowance.hourly, allowance.daily) > 0) {
    // A re-invite of a member who declined is held to the same rule.
    const userRows = await pool.query(
      `SELECT id, name FROM users WHERE id = ANY($1::int[])
          AND ${OPEN_TO_INVITER_SQL}`,
      [pending, inviter.id]
    );
    // `set` rather than a truthiness test: a NULL name is still an existing user.
    for (const row of userRows.rows) names.set(Number(row.id), row.name);

    // The rule in utils/blocks.js, asked once.
    const blockRows = await pool.query(
      `SELECT blocker_id, blocked_id FROM user_blocks
       WHERE (blocker_id = $1 AND blocked_id = ANY($2::int[]))
          OR (blocked_id = $1 AND blocker_id = ANY($2::int[]))`,
      [inviter.id, pending]
    );
    for (const row of blockRows.rows) {
      blocked.add(Number(row.blocker_id === inviter.id ? row.blocked_id : row.blocker_id));
    }
  }

  // The replay. Same order of decisions as the per-id loop, no I/O.
  const reinviteIds = [];
  const newIds = [];
  let reinvited = null;
  let written = null;
  for (const uid of candidates) {
    const status = statusByUid.get(uid);
    if (status === 'accepted' || status === 'invited') continue;

    if (seatsLeft <= 0) { full = true; break; }

    // The ROW ceiling, charged only on a BRAND NEW row.
    if (status === undefined && rowsLeft <= 0) { full = true; continue; }

    if (!inviteBudget.allow(inviter.id)) { throttled = true; break; }

    if (!names.has(uid)) continue;

    if (blocked.has(uid)) continue;

    seatsLeft -= 1;
    // A re-invite writes into a row `total` already counts.
    if (status === undefined) rowsLeft -= 1;

    if (status === 'declined') {
      reinviteIds.push(uid);
      console.log('[Invite] Re-invited declined user', uid);
    } else {
      newIds.push(uid);
      console.log('[Invite] Invited new user', uid);
    }
    invited.push({ user_id: uid, user_name: names.get(uid) });
  }

  if (reinviteIds.length > 0) {
    // `AND status = 'declined'` is load-bearing.
    reinvited = await pool.query(
      `UPDATE flock_members SET status = 'invited'
       WHERE flock_id = $1 AND user_id = ANY($2::int[]) AND status = 'declined'
         AND EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
       RETURNING user_id`,
      [flockId, reinviteIds]
    );
  }

  if (newIds.length > 0) {
    // New invites, one statement — the same UNNEST form POST / uses.
    written = await pool.query(
      `INSERT INTO flock_members (flock_id, user_id, status)
       SELECT $1::int, t.uid, 'invited' FROM UNNEST($2::int[]) AS t(uid)
        WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
       ON CONFLICT (flock_id, user_id) DO NOTHING
       RETURNING user_id`,
      [flockId, newIds]
    );
  }

  // The announcements below, and the caller's answer, follow this list.
  const landed = new Set([
    ...(reinvited ? reinvited.rows : []),
    ...(written ? written.rows : []),
  ].map((r) => Number(r.user_id)));
  for (let i = invited.length - 1; i >= 0; i -= 1) {
    if (!landed.has(invited[i].user_id)) invited.splice(i, 1);
  }

  const wroteNothing = (reinvited !== null && reinvited.rowCount === 0)
    || (written !== null && written.rowCount === 0);
  if (refuseClosed && wroteNothing) {
    const now = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
    const st = now.rows[0] && now.rows[0].status;
    // The write treats an unreadable status as closed, so this does too.
    if (!now.rows[0]) return { invited, throttled: false, full: false, closed: true, gone: true };
    if (typeof st !== 'string' || st === 'completed' || st === 'cancelled') {
      return { invited, throttled: false, full: false, closed: true };
    }
  }

  if (invited.length > 0 && io) {
    // Best effort: a miss leaves the fields null and the card says "still open".
    let eventTime = null;
    let venueName = null;
    let goingCount = null;
    let planStatus = null;
    let planGone = false;
    try {
      const facts = await pool.query(
        `SELECT f.event_time, f.venue_name, f.status,
                (SELECT COUNT(*)::int FROM flock_members WHERE flock_id = f.id AND status = 'accepted')
                + (SELECT COUNT(*)::int FROM guest_rsvps WHERE flock_id = f.id AND status = 'in'
                     AND COALESCE(is_hidden, false) = false) AS going
           FROM flocks f WHERE f.id = $1`,
        [flockId]
      );
      eventTime = facts.rows[0]?.event_time || null;
      venueName = facts.rows[0]?.venue_name || null;
      goingCount = typeof facts.rows[0]?.going === 'number' ? facts.rows[0].going : null;
      planStatus = facts.rows[0]?.status ?? null;
      planGone = facts.rows.length === 0;
    } catch (err) {
      // The invite is already written; the card does without.
    }
    // Gone, not closed, so the door can answer 404.
    if (planGone) {
      return { invited, throttled, full, closed: true, gone: true };
    }
    // Read at announcement time, this is the last word on whether the plan is still open.
    if (planStatus === 'completed' || planStatus === 'cancelled') {
      return { invited, throttled, full, closed: true };
    }
    for (const inv of invited) {
      io.to(`user:${inv.user_id}`).emit('flock_invite_received', {
        flockId,
        flockName,
        invitedBy: { userId: inviter.id, name: inviter.name },
        finished: false,
        eventTime,
        venueName,
        goingCount,
      });
    }
    await emitToFlockExcludingBlocked(io, flockId, inviter.id, 'flock_members_invited', {
      flockId,
      invitedBy: { userId: inviter.id, name: inviter.name },
      invitedUserIds: invited.map(i => i.user_id),
    }).catch((e) => console.error('flock_members_invited fan-out failed:', e.message));
  }

  return { invited, throttled, full };
}

// The offline-push half of an invite, AFTER the response.
const INVITE_PUSH_DEBOUNCE_MS = 30 * 1000;
const lastInvitePush = new Map(); // recipient key -> ms timestamp

// Nothing reads a timestamp past DEBOUNCE_MS.
const INVITE_PUSH_MAX = 20000;
function sweepInvitePushes(now) {
  for (const [k, ts] of lastInvitePush) {
    if (now - ts > INVITE_PUSH_DEBOUNCE_MS * 2) lastInvitePush.delete(k);
  }
  while (lastInvitePush.size > INVITE_PUSH_MAX) {
    lastInvitePush.delete(lastInvitePush.keys().next().value);
  }
}

async function pushInvitesToOffline({ io, inviter, flockId, flockName, invited }) {
  if (invited.length === 0) return;
  try {
    if (io) {
      // Read again: the announcement's copy is a moment old.
      const plan = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
      const st = plan.rows[0] && plan.rows[0].status;
      if (!plan.rows[0] || st === 'completed' || st === 'cancelled') return;
      const now = Date.now();
      sweepInvitePushes(now);
      await Promise.allSettled(
        invited.map(async (inv) => {
          const key = `${inv.user_id}|flock_invite`;
          const last = lastInvitePush.get(key);
          if (last != null && now - last < INVITE_PUSH_DEBOUNCE_MS) {
            return { skipped: true, reason: 'debounced' };
          }
          lastInvitePush.delete(key);
          lastInvitePush.set(key, now);
          const result = await pushIfOffline(io, inv.user_id,
            `${inviter.name} invited you to a flock`,
            flockName,
            { type: 'flock_invite', flockId: String(flockId), fromUserId: String(inviter.id) }
          );
          const nothingSent = !result || result.skipped || result.sent === 0;
          if (nothingSent && lastInvitePush.get(key) === now) lastInvitePush.delete(key);
          return result;
        })
      );
    }
  } catch (pushErr) {
    console.error('[Invite] push error:', pushErr.message);
  }
}

// An unverified account may be invited; everything else in the plan needs an accepted row.
router.post('/:id/invite',
  // Inviting needs a verified account, as joining and creating do.
  requireVerified,
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    body('user_ids').isArray({ min: 1, max: 25 }).withMessage('user_ids must be a non-empty array'),
  ],
  async (req, res) => {
    try {
      console.log('[Invite] Route hit — flock:', req.params.id, '| user_ids count:', Array.isArray(req.body?.user_ids) ? req.body.user_ids.length : 0);
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        console.log('[Invite] Validation error:', errors.array());
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.id);
      const { user_ids } = req.body;

      const membership = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, req.user.id]
      );
      if (membership.rows.length === 0) {
        return res.status(403).json({ error: 'You must be a member of this flock to invite others' });
      }

      const flockResult = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
      if (flockResult.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
        return res.status(409).json({
          error: 'This plan is finished and cannot accept new invites',
          code: 'FLOCK_CLOSED',
        });
      }

      const { invited, throttled, full, closed, gone } = await inviteUsersToFlock({
        io: req.app.get('io'),
        inviter: req.user,
        flockId,
        flockName: flockResult.rows[0].name,
        userIds: user_ids,
        refuseClosed: true,
      });

      if (gone) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (closed && invited.length === 0) {
        return res.status(409).json({
          error: 'This plan is finished and cannot accept new invites',
          code: 'FLOCK_CLOSED',
        });
      }
      if (closed) {
        // No flock snapshot: the one in hand would say the plan is open.
        return res.json({
          message: `Invited ${invited.length} user(s)`,
          invited,
          closed: true,
          code: 'FLOCK_CLOSED',
        });
      }
      if (invited.length === 0 && full) {
        return res.status(400).json({ error: 'This flock already has as many people as it can hold' });
      }
      if (invited.length === 0 && throttled) {
        return res.status(429).json({ error: "You've invited a lot of people recently. Try again in a bit." });
      }

      res.json({
        message: `Invited ${invited.length} user(s)`,
        invited,
        ...(throttled ? { throttled: true } : {}),
        ...(full ? { full: true } : {}),
        flock: flockResult.rows[0],
      });

      await pushInvitesToOffline({
        io: req.app.get('io'),
        inviter: req.user,
        flockId,
        flockName: flockResult.rows[0].name,
        invited,
      });
    } catch (err) {
      console.error('[Invite] Error:', err.message, err.detail || '');
      if (!res.headersSent) res.status(500).json({ error: 'Failed to invite users' });
    }
  }
);

// POST /api/flocks/:id/rerun - "Do it again": clone a finished flock
router.post('/:id/rerun',
  requireVerified,
  [
    param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    eventTimeField(body('event_time').optional()),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const sourceId = parseInt(req.params.id);
      const { event_time } = req.body;

      // No membership row, no saying the flock exists.
      const membership = await pool.query(
        'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [sourceId, req.user.id]
      );
      if (membership.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (membership.rows[0].status !== 'accepted') {
        return res.status(403).json({ error: 'Only members of this flock can run it again' });
      }

      const source = await pool.query(
        'SELECT name, status, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, budget_enabled, budget_context, ghost_mode_enabled FROM flocks WHERE id = $1',
        [sourceId]
      );
      if (source.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      const src = source.rows[0];
      // A live plan is not rerun, it is continued. Only a finished one clones.
      if (src.status !== 'completed' && src.status !== 'cancelled') {
        return res.status(400).json({ error: 'Only a completed or cancelled flock can be run again' });
      }

      // Read before the clone, so the same request sent again can be told from a new one.
      const prior = await pool.query(
        "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
        [sourceId, req.user.id]
      );
      const priorIds = prior.rows.map((r) => r.user_id);

      // The flock and its creator's row land together or not at all.
      const client = await pool.connect();
      let flock;
      // Set when this is the same request again: who the plan it already made holds.
      let alreadyAsked = null;
      try {
        await client.query('BEGIN');
        const made = await planJustMade(client, {
          userId: req.user.id, name: src.name, venue_name: src.venue_name, venue_id: src.venue_id, venue_address: src.venue_address,
          event_time, wantedIds: priorIds, rerun: true,
          budget: !!src.budget_enabled, budgetContext: src.budget_context ?? null, ghost: src.budget_enabled ? !!src.ghost_mode_enabled : false,
        });
        if (made) {
          flock = made.flock;
          alreadyAsked = made.invited_user_ids;
        } else {
          const flockResult = await client.query(
            `INSERT INTO flocks (name, creator_id, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, budget_enabled, budget_context, ghost_mode_enabled)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING *`,
            [src.name, req.user.id, src.venue_name, src.venue_address, src.venue_id, src.venue_latitude, src.venue_longitude, src.venue_rating, src.venue_photo_url, event_time || null, !!src.budget_enabled, src.budget_context, src.budget_enabled ? !!src.ghost_mode_enabled : false]
          );
          flock = flockResult.rows[0];
          await client.query(
            `INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')`,
            [flock.id, req.user.id]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        // A failed ROLLBACK must not hide the error that caused it.
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      if (alreadyAsked) console.log('[Rerun] Same request again, answered with flock id:', flock.id);
      else console.log('[Rerun] Flock', sourceId, 'cloned as', flock.id, 'by user', req.user.id);

      // The new plan exists from here on, whatever the invites do.
      const io = req.app.get('io');
      const toInvite = alreadyAsked ? priorIds.filter((uid) => !alreadyAsked.includes(uid)) : priorIds;
      let outcome;
      try {
        outcome = toInvite.length > 0
          ? await inviteUsersToFlock({
              io,
              inviter: req.user,
              flockId: flock.id,
              flockName: flock.name,
              userIds: toInvite,
              refuseClosed: true,
            })
          : { invited: [], throttled: false, full: false };
      } catch (inviteErr) {
        console.error('[Rerun] Flock', flock.id, 'made, its invites failed:', inviteErr.message);
        return res.status(201).json({ flock, invited_user_ids: alreadyAsked || [], invitesFailed: true });
      }

      // Closed between its creation and these invites: say so, and push nobody.
      if (outcome.gone) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      res.status(201).json({
        flock,
        invited_user_ids: [...(alreadyAsked || []), ...outcome.invited.map((i) => i.user_id)],
        ...(outcome.closed ? { closed: true } : {}),
      });

      if (!outcome.closed) {
        await pushInvitesToOffline({
          io,
          inviter: req.user,
          flockId: flock.id,
          flockName: flock.name,
          invited: outcome.invited,
        });
      }
    } catch (err) {
      console.error('[Rerun] Error:', err.message, err.detail || '');
      if (!res.headersSent) res.status(500).json({ error: 'Failed to rerun flock' });
    }
  }
);

router.post('/:id/decline', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    console.log('[Decline] Route hit — flock:', req.params.id, '| user:', req.user.id);
    const flockId = parseInt(req.params.id);

    const result = await pool.query(
      `UPDATE flock_members SET status = 'declined'
       WHERE flock_id = $1 AND user_id = $2 AND status = 'invited'
       RETURNING *`,
      [flockId, req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'No pending invite for this flock' });
    }

    const io = req.app.get('io');
    if (io) {
      // Per-member fan-out for the same reason as the accept path above.
      emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_invite_responded', {
        flockId,
        userId: req.user.id,
        userName: req.user.name,
        action: 'declined',
      }).catch(() => {});
    }

    res.json({ message: 'Invite declined' });
  } catch (err) {
    console.error('Decline flock error:', err);
    res.status(500).json({ error: 'Failed to decline invite' });
  }
});

const LAST_LEAVE_PRESERVE_SQL = reportedPlanContentInsert(
  (col) => `${col} = $1`,
  `EXISTS (SELECT 1 FROM flock_members lf WHERE lf.flock_id = $1 AND lf.user_id = $2)
   AND NOT EXISTS (SELECT 1 FROM flock_members lo
                    WHERE lo.flock_id = $1 AND lo.status = 'accepted' AND lo.user_id <> $2)`
);

router.post('/:id/leave', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    const flock = await pool.query('SELECT id, name, creator_id, status FROM flocks WHERE id = $1', [flockId]);
    if (flock.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }

    const isCreator = flock.rows[0].creator_id === req.user.id;
    const flockName = flock.rows[0].name;
    const flockStatus = flock.rows[0].status;

    // Non-members get the same 404 as a bad id.
    let wasAccepted = isCreator;
    if (!isCreator) {
      const mem = await pool.query(
        'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [flockId, req.user.id]
      );
      if (mem.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      // Somebody holding only an invite could repeat this and make the roster appear to drain.
      wasAccepted = mem.rows[0].status === 'accepted';

      // Leaving after the night would erase who came, and there is no status for it.
      if (flockStatus === 'completed') {
        return res.status(409).json({
          error: 'This plan is already finished, so it stays on your history. You can leave a plan before it happens, not after.',
        });
      }
    }

    const io = req.app.get('io');

    if (isCreator) {
      // The creator leaving deletes the flock, so the delete's rule applies.
      let cancelRecipients = [];
      let audience = null;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
        if (await outstandingBillFor(flockId, client)) {
          await client.query('ROLLBACK').catch(() => {});
          return res.status(409).json({ error: OUTSTANDING_BILL_MESSAGE });
        }
        // On this connection, while it holds the lock.
        if (io) {
          audience = await readFlockAudience(flockId, req.user.id, { includeInvited: true, db: client });
        }
        if (isPushConfigured()) {
          cancelRecipients = audience ? audience.members : (await client.query(
            "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
            [flockId, req.user.id]
          )).rows.map((m) => m.user_id);
        }
        await client.query(PRESERVE_REPORTED_PLAN_CONTENT_SQL, [flockId]);
        await client.query('DELETE FROM flocks WHERE id = $1', [flockId]);
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      // `deletedBy` is a name, so block-aware, and only after the commit.
      if (io && audience) {
        await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_deleted', {
          flockId: parseInt(flockId), flockName, deletedBy: req.user.name,
        }, { audience }).catch((e) => console.error('flock_deleted fan-out failed:', e.message));
      }
      if (io) io.socketsLeave(`flock:${flockId}`); // no ghost listeners on a dead room
      announceFlockSharesEnded(io, flockId);
      res.json({ message: 'Left flock', flock_name: flockName, deleted: true });
      if (cancelRecipients.length > 0) {
        try {
          await Promise.allSettled(
            cancelRecipients.map((userId) => pushIfOffline(io, userId,
              'Plan cancelled',
              `${flockName || 'A plan'} is off.`,
              { type: 'flock_cancelled' }
            ))
          );
        } catch (pushErr) {
          console.error('Creator-left push error:', pushErr.message);
        }
      }
      return undefined;
    }

    // Bill creation takes this lock too, or somebody could leave in between and be the payer of a
    // bill they cannot open.
    const leaveClient = await pool.connect();
    let left;
    // Null when the read failed, and then it is read after the commit.
    let audience = null;
    try {
      await leaveClient.query('BEGIN');
      await leaveClient.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
      // A member tied to an open bill does not leave it behind.
      const bound = await memberBoundToBill(flockId, req.user.id, leaveClient);
      if (bound) {
        await leaveClient.query('ROLLBACK');
        return res.status(409).json(bound);
      }
      if (io && wasAccepted) {
        await leaveClient.query('SAVEPOINT leave_audience');
        try {
          audience = await readFlockAudience(flockId, req.user.id, { db: leaveClient });
          await leaveClient.query('RELEASE SAVEPOINT leave_audience');
        } catch (readErr) {
          audience = null;
          console.error('Leave audience read failed, reading it after the commit:', readErr.message);
          await leaveClient.query('ROLLBACK TO SAVEPOINT leave_audience');
        }
      }
      await leaveClient.query(LAST_LEAVE_PRESERVE_SQL, [flockId, req.user.id]);
      left = await leaveClient.query(
        `WITH gone AS (
           DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2 RETURNING 1
         )
         DELETE FROM flocks f
          WHERE f.id = $1
            AND EXISTS (SELECT 1 FROM gone)
            AND NOT EXISTS (SELECT 1 FROM flock_members m
                             WHERE m.flock_id = $1 AND m.status = 'accepted' AND m.user_id <> $2)
         RETURNING f.id`,
        [flockId, req.user.id]
      );
      // Before the commit, so a position still in flight is dropped (markShareEnded in
      // sockets/handlers.js).
      if (io && wasAccepted) markShareEnded(parseInt(flockId, 10), req.user.id);
      await leaveClient.query('COMMIT');
    } catch (txErr) {
      await leaveClient.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      leaveClient.release();
    }

    if (io) io.in(`user:${req.user.id}`).socketsLeave(`flock:${flockId}`);

    if (io && wasAccepted) {
      // Block-aware, because this payload carries the leaver's NAME.
      await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_member_left', {
        flockId: parseInt(flockId), userId: req.user.id, userName: req.user.name,
      }, audience ? { audience } : {}).catch((e) => console.error('flock_member_left fan-out failed:', e.message));
      // After the DELETE the leaver's own stop would be refused, so it is sent here, to blocked
      // members holding the pin too. Never throws.
      await announceFlockShareEnded(io, req.user.id, flockId, audience ? { audience } : {});
    }

    const deleted = left.rows.length === 1;

    // The host hears it in-app as well.
    if (deleted && io) {
      io.to(`user:${flock.rows[0].creator_id}`).emit('flock_deleted', {
        flockId: parseInt(flockId), flockName, reason: 'emptied',
      });
      announceFlockSharesEnded(io, flockId);
    }

    res.json({ message: 'Left flock', flock_name: flockName, deleted });

    // The budget may have been waiting on this member. Never throws.
    if (wasAccepted && !deleted) await settleAfterPopulationChange(io, parseInt(flockId, 10));

    if (deleted && isPushConfigured()) {
      try {
        await pushIfOffline(io, flock.rows[0].creator_id,
          'Plan cancelled',
          `Everybody left ${flockName || 'your plan'}, so it is closed.`,
          { type: 'flock_cancelled' }
        );
      } catch (pushErr) {
        console.error('Empty-flock push error:', pushErr.message);
      }
    }
  } catch (err) {
    console.error('Leave flock error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to leave flock' });
  }
});

router.post('/:id/attendance',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    body('attendance').isArray({ min: 1, max: 50 }).withMessage('Attendance array required'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = req.params.id;
      const { attendance } = req.body;

      const flock = await pool.query('SELECT creator_id, status, name FROM flocks WHERE id = $1', [flockId]);
      if (flock.rows.length === 0) return res.status(404).json({ error: 'Flock not found' });
      if (flock.rows[0].creator_id !== req.user.id) {
        // Outsiders get 404 so this cannot be used to probe flock ids either.
        if (!(await hasMembershipRow(flockId, req.user.id))) {
          return res.status(404).json({ error: 'Flock not found' });
        }
        return res.status(403).json({ error: 'Only the creator can mark attendance' });
      }
      if (flock.rows[0].status !== 'completed') return res.status(400).json({ error: 'Flock must be completed to mark attendance' });

      const client = await pool.connect();
      const results = [];
      // Whose stored numbers this save changed. The same marks sent again change nobody's.
      let rescored = new Set();
      let unrecordedUserIds = [];
      try {
        await client.query('BEGIN');

        // Four statements for the whole list, not four per person.

        // An id past INT4 would abort the transaction.
        const attendanceByUid = new Map();
        for (const entry of attendance) {
          const userId = parseInt(entry?.userId, 10);
          if (!Number.isInteger(userId) || userId <= 0 || userId > INT4_MAX) continue;
          attendanceByUid.set(userId, entry?.attended ? 'attended' : 'no_show');
        }

        if (attendanceByUid.size > 0) {
          await client.query(
            // No alias: tests match this statement's opening.
            `UPDATE flock_members SET attendance = t.mark
             FROM UNNEST($1::int[], $2::text[]) AS t(uid, mark)
             WHERE flock_members.flock_id = $3
               AND flock_members.user_id = t.uid
               AND flock_members.status = 'accepted'`,
            [[...attendanceByUid.keys()], [...attendanceByUid.values()], flockId]
          );
        }

        const memberRows = await client.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
          [flockId]
        );
        const memberSet = new Set(memberRows.rows.map(r => r.user_id));
        const affectedUserIds = [...new Set(attendance.map(a => parseInt(a?.userId)).filter(id => Number.isFinite(id) && memberSet.has(id)))];

        // Named back to the caller, so the screen can say so.
        unrecordedUserIds = [...new Set(attendance
          .map(a => parseInt(a?.userId))
          .filter(id => Number.isInteger(id) && id > 0 && id <= INT4_MAX && !memberSet.has(id)))];

        if (affectedUserIds.length > 0) {
          // Two accepted members at least, or somebody could raise their own score with a flock of
          // one.
          const tally = await client.query(
            `SELECT t.uid,
                    COUNT(DISTINCT CASE
                      WHEN f.status = 'completed'
                        AND fm.status = 'accepted' AND fm.attendance <> 'unmarked'
                        AND mc.accepted_count >= 2
                        AND ev.started
                      THEN ev.slot END
                    )::int AS joined,
                    COUNT(DISTINCT CASE
                      WHEN f.status = 'completed'
                        AND fm.attendance = 'attended'
                        AND mc.accepted_count >= 2
                        AND ev.started
                        AND NOT ev.slot_flaked
                      THEN ev.slot END
                    )::int AS attended
             FROM UNNEST($1::int[]) AS t(uid)
             LEFT JOIN flock_members fm ON fm.user_id = t.uid
             LEFT JOIN flocks f ON f.id = fm.flock_id
             LEFT JOIN LATERAL (
               SELECT COUNT(*)::int AS accepted_count
               FROM flock_members m2
               WHERE m2.flock_id = fm.flock_id AND m2.status = 'accepted'
             ) mc ON TRUE
             LEFT JOIN LATERAL (
               SELECT GREATEST(f.event_time, f.created_at) <= (NOW() AT TIME ZONE 'UTC') AS started,
                      FLOOR(EXTRACT(EPOCH FROM GREATEST(f.event_time, f.created_at))
                            / ${RELIABILITY_SLOT_SECONDS}) AS slot,
                      EXISTS (
                        SELECT 1
                        FROM flock_members m3
                        JOIN flocks f3 ON f3.id = m3.flock_id
                        WHERE m3.user_id = t.uid
                          AND m3.status = 'accepted'
                          AND m3.attendance = 'no_show'
                          AND f3.status = 'completed'
                          AND GREATEST(f3.event_time, f3.created_at) <= (NOW() AT TIME ZONE 'UTC')
                          AND FLOOR(EXTRACT(EPOCH FROM GREATEST(f3.event_time, f3.created_at))
                                    / ${RELIABILITY_SLOT_SECONDS})
                              = FLOOR(EXTRACT(EPOCH FROM GREATEST(f.event_time, f.created_at))
                                      / ${RELIABILITY_SLOT_SECONDS})
                          AND (SELECT COUNT(*) FROM flock_members m4
                               WHERE m4.flock_id = m3.flock_id AND m4.status = 'accepted') >= 2
                      ) AS slot_flaked
             ) ev ON TRUE
             GROUP BY t.uid`,
            [affectedUserIds]
          );
          const tallyByUid = new Map(tally.rows.map((r) => [r.uid, r]));

          const scores = [];
          const joinedCounts = [];
          const attendedCounts = [];
          for (const userId of affectedUserIds) {
            const row = tallyByUid.get(userId);
            const totalJoined = parseInt(row?.joined ?? 0);
            const totalAttended = parseInt(row?.attended ?? 0);
            const score = totalJoined > 0 ? Math.round((totalAttended / totalJoined) * 100 * 100) / 100 : null;
            scores.push(score);
            joinedCounts.push(totalJoined);
            attendedCounts.push(totalAttended);
            results.push({ userId, reliabilityScore: score, totalPlansJoined: totalJoined, totalPlansAttended: totalAttended });
          }

          // No alias here either.
          const scored = await client.query(
            `UPDATE users SET reliability_score = t.score,
                              total_plans_joined = t.joined,
                              total_plans_attended = t.attended
             FROM UNNEST($1::int[], $2::numeric[], $3::int[], $4::int[]) AS t(uid, score, joined, attended)
             WHERE users.id = t.uid
               AND (users.reliability_score IS DISTINCT FROM t.score
                    OR users.total_plans_joined IS DISTINCT FROM t.joined
                    OR users.total_plans_attended IS DISTINCT FROM t.attended)
             RETURNING users.id`,
            [affectedUserIds, scores, joinedCounts, attendedCounts]
          );
          rescored = new Set((scored.rows || []).map((r) => r.id));
        }

        await client.query('COMMIT');
      } catch (txErr) {
        // A failed ROLLBACK must not hide the error that caused it.
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      const io = req.app.get('io');
      if (io) {
        // The counts go only to the person they are about, on `reliability_updated` below.
        await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'attendance_marked', {
          flockId: parseInt(flockId),
          attendance: results.map((r) => ({ userId: r.userId, reliabilityScore: r.reliabilityScore })),
        }).catch((e) => console.error('attendance_marked fan-out failed:', e.message));
        for (const r of results) {
          io.to(`user:${r.userId}`).emit('reliability_updated', {
            reliabilityScore: r.reliabilityScore,
            totalPlansJoined: r.totalPlansJoined,
            totalPlansAttended: r.totalPlansAttended,
          });
        }
      }

      res.json(unrecordedUserIds.length > 0
        ? { success: true, results, unrecorded: unrecordedUserIds }
        : { success: true, results });

      // Own try/catch so a post-response throw cannot try to answer a finished request.
      try {
        await Promise.allSettled(
          results
            .filter((r) => r.userId !== req.user.id && rescored.has(r.userId))
            .map((r) => pushIfOffline(io, r.userId,
              'Attendance recorded',
              `Your reliability score updated after ${flock.rows[0].name}.`,
              { type: 'attendance_marked', flockId: String(flockId), fromUserId: String(req.user.id) }
            ))
        );
      } catch (pushErr) {
        console.error('Attendance push error:', pushErr.message);
      }
    } catch (err) {
      console.error('Attendance error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to record attendance' });
    }
  }
);

module.exports = router;

// For routes/guest.js: a link join and an accepted invite share one RSVP window.
module.exports.claimRsvpPush = claimRsvpPush;
// The plan a visitor starts on the website (routes/guest.js POST /) is checked by these.
module.exports.eventTimeField = eventTimeField;
module.exports.VENUE_NAME_MAX = VENUE_NAME_MAX;
module.exports.VENUE_ADDRESS_MAX = VENUE_ADDRESS_MAX;
module.exports.LINK_EXPIRES_AT_SQL = LINK_EXPIRES_AT_SQL;

module.exports.__testables = { pushInvitesToOffline, claimRsvpPush, flushRsvpWindow };

// Tests reset the process-wide budget.
module.exports.__resetBudgets = () => {
  inviteBudget.reset();
  lastInvitePush.clear();
  // Cleared, not dropped: an orphaned timer would fire in the next test.
  for (const key of Array.from(rsvpWindows.keys())) closeRsvpWindow(key);
};
