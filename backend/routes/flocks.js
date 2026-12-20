const express = require('express');
// The budget-ceiling threshold, asked the way every reader of the published
// number asks it. The three readers here only ever publish a SETTLED ceiling,
// so they ask the crowd the budget settled over (routes/budget.js,
// settledSharersOf and settledCrowdHolds, with the reasoning above them):
// member rows that shared an amount, present or not, never a guest's. The
// three readers once disagreed with GET /api/budget/:id about a departed
// sharer and were aligned on "withhold when they leave"; withholding then
// turned out to be the leak, because the number blinking off as a named
// member left told the room that member had shared. All of them now hold it.
const { settledSharersOf, settledCrowdHolds } = require('./budget');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { prepared } = require('../db/prepared');
const { authenticate, requireVerified, UNVERIFIED_MESSAGE } = require('../middleware/auth');
const { stripHtml } = require('../utils/sanitize');
const { rejectIfProfane, rejectIfProfaneVenue } = require('../utils/moderation');
const { safeVenuePhotoUrl } = require('../utils/venuePayload');
// The helper is unchanged and keeps every other caller it has.
const { getInvisibleUserIds, ROSTER_BLOCK_SQL, ROSTER_BLOCK_REFUSAL } = require('../utils/blocks');
// An account can choose to take plan invites from its friends only; one that never chose
// takes them from anyone, whatever its age (MINOR_SAFER_DEFAULTS is off).
const { acceptsInvitesFromSql } = require('../utils/invitesAndSuggestions');
const OPEN_TO_INVITER_SQL = acceptsInvitesFromSql('users', '$2');
const {
  GUEST_RSVP_SELECT, toGuestEntry, combineRsvpCounts, carryGuestVote, lockVoteSlot, RETIRE_ON_INVITE_ACCEPT_SQL,
  goingCount,
} = require('../utils/guestRsvp');
// The member-facing venue tally's own fan-out, for the vote an accepted invite
// carries across from a retired guest row (POST /:id/join).
const { broadcastGuestVote } = require('./venues');
const { reconfirmState, RECONFIRM_MEMBER_WRITE_SQL } = require('../utils/reconfirm');
const { createUserBudget } = require('../utils/probeBudget');
const { isPlaceIdShaped } = require('../utils/places');
// What a report names is copied out before a plan delete cascades it away.
const { PRESERVE_REPORTED_PLAN_CONTENT_SQL, reportedPlanContentInsert } = require('../utils/reportEvidence');
const {
  emitToFlockExcludingBlocked,
  emitToFlockMembers,
  // The end of a live location share, for a member leaving and for a plan
  // being deleted. See the leave route and the two delete paths below.
  announceFlockShareEnded,
  announceFlockSharesEnded,
  markShareEnded,
  // Who a departure or a deletion is announced to, read under the plan's row
  // lock before the write and announced from after the COMMIT.
  readFlockAudience,
} = require('../sockets/handlers');
// PRIVACY: the ceiling this file serves is a CACHED column, and it is only as
// banded as whatever last wrote it. bandCeiling is imported from the route that
// owns the banding rule (see the long comment above it in budget.js) rather
// than reimplemented here, because a second copy of the thresholds is exactly
// how the two sides drift apart. Re-banding a banded value is a no-op, so this
// costs nothing on rows written since 1fdea72 and repairs the ones written
// before it (migration 027 backfills the column; this is the belt to its
// suspenders, and it holds regardless of what wrote the row).
const { settledCeiling } = require('./budget');

// The base an invite link is minted on.
const { inviteBase } = require('../utils/inviteBase');
const { pushIfOffline, pushIfOfflineDebounced, isPushConfigured } = require('../services/pushHelper');
const { ownAvatar } = require('../utils/ownAvatar');

const router = express.Router();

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
  // Each entry is a live timer, and an unbounded map here would be an unbounded number of
  // them; the oldest windows are the ones closest to firing anyway.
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
  // Re-armed rather than left closed, so a steady stream of joins stays at one
  // notification a minute instead of alternating batched and immediate.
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

// TWO ROUTES CALL THIS, not one. Accepting an invite (POST /api/flocks/:id/join)
// and joining through a shared link (POST /api/guest/:token/join) are the same
// event to the host: somebody is now going. The link path used to push
// directly, so a group arriving through one shared link was one notification
// per person, each collapsing the last on the lock screen, which is the exact
// failure the window above was built to stop. They key on the same flock id, so
// they share one window rather than each keeping their own.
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

// SERIAL primary/foreign keys are INT4 (migrations 000/001). express-validator
// `isInt()` with no bound accepts "9999999999", which then reaches the query and
// comes back a 500 ("integer out of range") instead of a clean 400 — the same
// class routesReliability.test.js pins for admin.js/venueDashboard.js, and the
// reason friends.js bounds user ids with MAX_USER_ID. Every :id/:flockId param
// below is bounded to this ceiling so a too-large id is a 400 before any query.
const INT4_MAX = 2147483647;

// Nothing bounded it but the general 300/15min limiter, so one account could ring ~28,000
// strangers' phones a day — and read the directory while doing it.
const inviteBudget = createUserBudget({ name: 'flock-invite', hourly: 25, daily: 60 });

// Reliability accrues at the speed of the calendar (game-rule abuse round)
const RELIABILITY_SLOT_SECONDS = 4 * 60 * 60;

// A flock is a plan, not a mailing list.
const MAX_FLOCK_MEMBERSHIPS = 50;

// The ROW count of a flock is bounded SEPARATELY, and by a different number
// (query-reliability round).
const MAX_FLOCK_ROWS = 200;

// GET /api/flocks returns every flock the caller has ANY membership row in,
// with no LIMIT, and each row carries a budget-threshold subquery, a host-block
// EXISTS, two counts, and a member_previews subquery that runs its own
// per-member NOT EXISTS against user_blocks. That is roughly five correlated
// subqueries per flock, on the read the app issues every time it opens.
//
// Nothing bounded the row count. A user's own flocks grow slowly, but the list
// also contains INVITES — rows somebody else created — and the flock list is
// ordered by f.updated_at DESC, so a flood of fresh invites sorts to the top.
const FLOCK_LIST_LIMIT = 300;

// Neither route bounded venue_name at all, so a 256-character venue name came
// back as a 500 (Postgres 22001) rather than a 400. venue_address is TEXT and
// so has no column ceiling of its own — 512 is not the column, it is the number
// the OTHER writer of these two columns already uses: sockets/handlers.js
// `select_venue` clamps venue_name to 255 and venue_address to 512 before the
// same UPDATE. Two writers, one pair of ceilings. (It clamps where these routes
// refuse, which is right for a transport with no response to refuse into.)
const NAME_MAX = 255;
const VENUE_NAME_MAX = 255;
const VENUE_ADDRESS_MAX = 512;
const BUDGET_CONTEXT_MAX = 100;

// Arrays and objects are refused before any query. validator.js checks a one-element array as if
// it were its value, so one would skip stripHtml and reach Postgres as a 500.
const isScalar = (v) => v === undefined || v === null || typeof v !== 'object';
const scalarOnly = (chain, label) => chain.custom(isScalar).withMessage(`Invalid ${label}`);

// `shape → trim → strip markup → trim again`, as a reusable chain fragment.
const freeText = (chain, label) => scalarOnly(chain, label).trim().customSanitizer(stripHtml).trim();

// checks the shape of a string, not the instant it names, and event_time is a
// naive TIMESTAMP holding UTC wall time. So `2027-02-30T20:00:00Z` and the
// week, ordinal and truncated forms (`2027-W05-3`, `2027-036`, `2027`) passed
// POST /, PUT /:id and POST /:id/rerun and came back a 500 from Postgres, and
// `2027-03-05T21:00:00-05:00` was stored with its offset dropped, five hours
// early. routes/calendar.js settles the same class for event_date.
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

// WHY BOTH. The deny list matches `POST /api/flocks/:id/join`. Rename that
// route to `/accept`, mount this router under a second prefix, or add a new way
// to become a member, and the pattern quietly stops matching while the routes
// keep working — the gate would fail silently and open. `requireVerified` on
// the route itself travels with the route.

// All flock routes require authentication
router.use(authenticate);

// A validator chain is inert unless something reads its result. Six routes in
// this file declared `param('id').isInt()` and then never called
// validationResult, so `/api/flocks/abc/join` handed "abc" straight to
// Postgres: `invalid input syntax for type integer` came back as a 500 with a
// stack in the logs instead of a 400. Every route below now runs this gate, so
// an id is known to be a positive integer before it reaches a query.
function rejectInvalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ error: errors.array()[0].msg || 'Invalid request' });
  return true;
}

// is a question an outsider must not be able to answer.
async function hasMembershipRow(flockId, userId) {
  const r = await pool.query(
    'SELECT 1 FROM flock_members WHERE flock_id = $1 AND user_id = $2',
    [flockId, userId]
  );
  return r.rows.length > 0;
}

// GET /api/flocks - Get all flocks the user belongs to

// NOR DOES A QUARANTINED BILL (migration 089, routes/billing.js). It can no
// longer be settled, so counting it would make the plan undeletable for good,
// and the refusal would be the one place its settled flags still showed.
//
// A share a banned account holds DOES count here, unlike in memberBoundToBill
// below. The ban cannot settle it, but it is still a record of money owed to
// somebody, and deleting the plan is the one thing that would erase it; the
// account deletion's hand-on keeps it for the same reason (routes/users.js
// HAND_ON_OWED_PLANS_SQL). /create no longer puts a banned account on a new
// split at all, so only a bill posted before the ban carries one.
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

/* The creator's delete is refused above while anyone owes, because the cascade would take
   the bill and every share with it. */
// Answers null when the member is free to go, or the refusal to send. Runs
// on the leave transaction's client, UNDER the flock row lock, because
// POST /api/billing/:flockId/create takes that same lock before it reads the
// roster and writes shares: a bill cannot be committed against this member
// between this read and the DELETE below, which a read on the pool could not
// promise.
//
// A quarantined bill binds nobody (migration 089, routes/billing.js): it can
// no longer be settled, so it would hold its members in the plan for good, and
// either refusal would be a settled flag the bill withholds from everybody.
//
// Nor does a banned account's unsettled share bind the payer it is owed to. A
// ban leaves the membership and the share where they were, the account can
// never sign in to settle it, and /settle only ever marks the caller's own
// row, so counting it held the payer in the plan for good. The payer leaving
// deletes nothing: the bill, and the record of what the banned account owes,
// stay on the plan.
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

// POST /api/billing/:flockId/create splits across the accepted members whose
// account is not banned: a ban leaves the membership accepted, and a banned
// account can never sign in to settle a share. member_count is the headcount
// and still counts that member, so a preview dividing by it quoted "~$30.00
// each" on a bill the server then posted at $40.00. The predicate is the
// /create roster's own (`JOIN users u ON u.id = fm.user_id AND u.is_banned IS
// NOT TRUE WHERE ... fm.status = 'accepted'`), and budgetBillIntegrity posts
// a bill and checks the two agree. There is no block predicate, because a
// member you have blocked is still billed. `flockIdCol` is a column this file
// names, never a request value.
const billableCountOf = (flockIdCol) => `(SELECT COUNT(*) FROM flock_members bfm
                   JOIN users bu ON bu.id = bfm.user_id AND bu.is_banned IS NOT TRUE
                  WHERE bfm.flock_id = ${flockIdCol} AND bfm.status = 'accepted')::int`;

// A named statement is parsed once per pooled connection, and after five runs Postgres
// settles on a generic plan.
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
              -- PRIVACY: budget_ceiling is MIN(submissions); below the 3-non-skip
              -- threshold it IS someone's exact budget, and before the budget
              -- is locked it is a running minimum whose every move names the
              -- member with the least money. Both gates in SQL, and both again
              -- in JS below (settledCeiling), because this column has twice
              -- been leaked by a reader that remembered one gate and not the
              -- other. This aliased CASE overrides the f.* column in the result
              -- row (node-postgres keeps the last duplicate field). The count
              -- is the crowd the budget settled over, so a departure after the
              -- settle does not take the number back (routes/budget.js).
              CASE WHEN f.budget_locked = true
                    AND ${settledSharersOf('f.id')} >= 3
                   THEN f.budget_ceiling ELSE NULL END AS budget_ceiling,
              -- Blocks: the host's name is a name like any other. Withheld in
              -- SQL (free, versus a second round trip) rather than post-filtered;
              -- the client already falls back to "Unknown" for a host it cannot
              -- name. The flock itself stays visible — you are still in it.
              CASE WHEN EXISTS (
                SELECT 1 FROM user_blocks b
                WHERE (b.blocker_id = $1 AND b.blocked_id = f.creator_id)
                   OR (b.blocker_id = f.creator_id AND b.blocked_id = $1)
              ) THEN NULL ELSE u.name END AS creator_name,
              -- Unread for the row badge: messages after this member's read
              -- cursor (migration 056), counted under EXACTLY the history
              -- read's visibility filters in routes/messages.js (hidden,
              -- unsent, blocked either way, banned sender, deleted sender,
              -- and never your own), because a count that includes a row the
              -- chat will not show is a badge that can never be cleared. The
              -- banned half was missing: a ban hides nothing in storage, the
              -- history read drops the account through getInvisibleUserIds,
              -- so opening the chat could only move the cursor to the newest
              -- row it showed and the badge came back on every list read.
              -- pushHelper's unreadBadge already carried it. Capped INSIDE the
              -- subquery: LEAST(COUNT(*), 100) computed the full count first
              -- and only then clamped it, so a far-behind cursor still paid
              -- for a scan of the whole history (code review, 2026-09-01).
              -- The LIMIT stops the scan at 100 rows; the client prints 99+
              -- past that anyway.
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
              -- These were FIVE scalar subqueries doing the work of two, and are
              -- now two (query-reliability round, applied). going_count is
              -- member_count + guest_count, a SELECT list cannot reference its
              -- own output aliases, and Postgres does not deduplicate identical
              -- scalar subqueries — it executes each one. So the roster count
              -- ran twice and the guest count ran twice, per flock row, on the
              -- read the app issues every time it opens.
              --
              -- The "c" lateral below computes each ONCE; these three columns
              -- read it. going_count is now arithmetic on two values already in
              -- hand rather than two more index scans.
              --
              -- THE TWO COUNTS KEEP THEIR EXACT OLD SPELLING inside that
              -- lateral, and that is load-bearing, not laziness:
              -- __tests__/rosterBlocks.test.js and __tests__/queryReliability.test.js
              -- both assert that text in order to pin a DIFFERENT decision —
              -- these are plain, unfiltered COUNTs, and only member_previews,
              -- which carries names and faces, is block-filtered. Computing them
              -- in a different place must not read as counting different rows.
              --
              -- TYPES ARE UNCHANGED, deliberately: member_count stays an uncast
              -- bigint (node-postgres hands it to the client as a STRING, which
              -- is what it has always done), guest_count and going_count stay
              -- ::int. A performance fix is not a licence to change what the
              -- client receives.
              c.member_count,
              -- Guests RSVP from the share link and have no membership row, so
              -- they were invisible in every count the host saw. member_count
              -- keeps its old meaning (accounts); going_count is the number to
              -- put next to "going".
              c.guest_count,
              (c.member_count + c.guest_count)::int AS going_count,
              -- What a new bill divides by, which is not the headcount: see
              -- billableCountOf above.
              c.billable_count,
              -- Blocks: member_previews carries a NAME and an AVATAR for up to
              -- four people, and had no block predicate at all — so a blocked
              -- user's face sat on the flock card of the person who blocked
              -- them, on the app's home list. Filtered IN SQL rather than after
              -- the fact because of the LIMIT 4: post-filtering would return
              -- three faces where four visible members exist.
              (SELECT json_agg(row_to_json(m) ORDER BY m.is_creator DESC, m.id)
                 FROM (
                   SELECT mu.id, mu.name,
                          -- Up to 4 per flock across up to FLOCK_LIST_LIMIT flocks, on
                          -- the one request the first screen waits for. Same >12000
                          -- guard routes/messages.js has carried all along.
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
              -- HAVE YOU VOTED IN THIS ONE. The Nest's "needs your vote" card
              -- is addressed to the reader and names one flock, so it may only
              -- appear when the app KNOWS the reader has not voted. It had no
              -- way to know at launch: the only source was the per-flock tally
              -- read, which runs when a chat is opened, so the card could not
              -- fire on the screen it lives on. One EXISTS against the
              -- (flock_id, user_id) pair answers it for every flock in the
              -- list, on a read the first screen is already waiting for,
              -- instead of one extra request per open flock.
              EXISTS (
                SELECT 1 FROM venue_votes vv
                 WHERE vv.flock_id = f.id AND vv.user_id = $1
              ) AS i_voted,
              -- AND THE OTHER TWO THINGS A PLAN CAN BE WAITING ON YOU FOR. The
              -- Nest flagged a missing vote and nothing else, so an unanswered
              -- budget reached a person only through the host's manual
              -- reminder, and a share of a bill only through the one push sent
              -- when the bill was posted. Both are about the CALLER alone and
              -- carry no amount: whether you have answered, and whether you
              -- still owe. Nobody else's budget, share or settle state is in
              -- either, so the budget privacy rule is untouched.
              --
              -- i_budget_open: the budget is on, not settled, the plan is not
              -- over, and you have no row (an amount or a skip). The same four
              -- conditions POST /api/budget/:id/submit refuses on, so the Nest
              -- never asks for an answer the server would not take.
              (f.budget_enabled IS TRUE AND f.budget_locked IS NOT TRUE
                AND f.status IN ('planning', 'confirmed')
                AND NOT EXISTS (
                  SELECT 1 FROM budget_submissions bsub
                   WHERE bsub.flock_id = f.id AND bsub.user_id = $1
                )) AS i_budget_open,
              -- i_owe: your share of this plan's bill is unsettled, somebody
              -- other than you paid, and the bill is not quarantined. The same
              -- rows POST /api/billing/:id/settle would mark paid, so the Nest
              -- says "you owe" exactly when Settle Up can do something.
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
       -- The two counts, computed once per flock row and read three times above,
       -- and the divisor of a new bill beside them, a different count (it leaves
       -- out a banned account) and so a scan of its own.
       -- LATERAL because all three correlate on f.id; LEFT ... ON TRUE because an
       -- aggregate with no GROUP BY always produces exactly one row, so this can
       -- never drop a flock from the list or introduce a NULL count.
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

// POST /api/flocks - Create a new flock
router.post('/',
  // Creating a flock makes you its first accepted member — the exact asset the
  // unverified-account gate exists to withhold.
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
    // 0 to 5, the scale every rating here comes from. flocks.venue_rating is
    // NUMERIC(2,1), so 10 or more overflowed it and answered 500, not 400.
    scalarOnly(body('venue_rating').optional(), 'rating').isFloat({ min: 0, max: 5 }),
    scalarOnly(body('venue_photo_url').optional(), 'photo url').trim(),
    eventTimeField(body('event_time').optional()),
    body('invited_user_ids').optional().isArray({ max: 25 }).withMessage('invited_user_ids must be an array'),
    // toBoolean(true): isBoolean accepts the STRING "false", and the insert
    // below reads `!!budget_enabled`, which made "false" a budget that was on.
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

      console.log('[Flock Create] User:', req.user.id, '| Name:', name, '| Venue:', venue_name || '(none)');

      // Who to push to once the transaction is done with, and about which flock.
      let pushTargets = [];
      let pushFlock = null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Create the flock
        const flockResult = await client.query(
          `INSERT INTO flocks (name, creator_id, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, budget_enabled, budget_context, ghost_mode_enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING *`,
          [name, req.user.id, venue_name || null, venue_address || null, venue_id || null, venue_latitude || null, venue_longitude || null, venue_rating || null, safePhotoUrl, event_time || null, !!budget_enabled, budget_context || null, budget_enabled ? !!ghost_mode_enabled : false]
        );

        const flock = flockResult.rows[0];
        console.log('[Flock Create] Flock created with id:', flock.id);

        // Add the creator as an accepted member
        await client.query(
          `INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')`,
          [flock.id, req.user.id]
        );

        // Invite additional users if provided (parameterized, status = 'invited').
        const invitedUids = [];
        const seenInvitees = new Set();
        if (invited_user_ids && invited_user_ids.length > 0) {
          // Candidate pass — pure bookkeeping, no I/O.
          const candidates = [];
          for (const userId of invited_user_ids) {
            const uid = parseInt(userId, 10);
            // for free, and cost the caller their flock either way.
            if (!Number.isInteger(uid) || uid < 1 || uid > 2147483647 || uid === req.user.id) continue;
            if (seenInvitees.has(uid)) continue;
            seenInvitees.add(uid);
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

        // Notify invited users via socket (only the ones actually inserted —
        // blocked pairs were skipped above)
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
                // The card asks for a decision; it used to render TBD for
                // both of these and 0 going on a live invite.
                eventTime: flock.event_time || null,
                venueName: flock.venue_name || null,
                goingCount: 1,
              });
            }
          }
        }

        res.status(201).json({ flock, invited_user_ids: invitedUids });
        // Carried out of the transaction block so the push below runs after the
        // connection is released and outside the ROLLBACK handler. See there.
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
      // headersSent: the invite push above runs post-response, so a failure
      // there must not attempt a second write to a finished response.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to create flock' });
    }
  }
);

// GET /api/flocks/activity - Recent activity from user's flocks
router.get('/activity', async (req, res) => {
  try {
    const result = await pool.query(
      `(
        SELECT 'created' AS action, f.creator_id AS user_id, u.name AS user_name,
               f.name AS flock_name, f.id AS flock_id, f.created_at AS happened_at
        FROM flocks f
        JOIN users u ON u.id = f.creator_id
        JOIN flock_members fm ON fm.flock_id = f.id AND fm.user_id = $1 AND fm.status = 'accepted'
        WHERE f.created_at > (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days'
          AND NOT EXISTS (
            SELECT 1 FROM user_blocks b
            WHERE (b.blocker_id = $1 AND b.blocked_id = f.creator_id)
               OR (b.blocker_id = f.creator_id AND b.blocked_id = $1)
          )
      )
      UNION ALL
      (
        SELECT
          CASE WHEN fm2.status = 'accepted' THEN 'joined' ELSE 'declined' END AS action,
          fm2.user_id, u2.name AS user_name,
          f2.name AS flock_name, f2.id AS flock_id, fm2.joined_at AS happened_at
        FROM flock_members fm2
        JOIN users u2 ON u2.id = fm2.user_id
        JOIN flocks f2 ON f2.id = fm2.flock_id
        JOIN flock_members my ON my.flock_id = f2.id AND my.user_id = $1 AND my.status = 'accepted'
        WHERE fm2.user_id != $1
          AND fm2.joined_at > NOW() - INTERVAL '7 days'
          AND fm2.status IN ('accepted', 'declined')
          AND NOT EXISTS (
            SELECT 1 FROM user_blocks b
            WHERE (b.blocker_id = $1 AND b.blocked_id = fm2.user_id)
               OR (b.blocker_id = fm2.user_id AND b.blocked_id = $1)
          )
      )
      ORDER BY happened_at DESC
      LIMIT 20`,
      [req.user.id]
    );
    res.json({ activity: result.rows });
  } catch (err) {
    console.error('Get activity error:', err);
    res.status(500).json({ error: 'Failed to get activity' });
  }
});

// GET /api/flocks/history - Flocks the caller was an accepted member of that
// have finished, one way or the other: status IN ('completed', 'cancelled'),
// newest event first, capped at 50.
//
// Shape note for the frontend being built against this in parallel: each entry
// is { id, name, status, event_time, venue_name, venue_address, venue_place_id,
// members: [{ id, name, profile_image_url }] }. venue_place_id is flocks.venue_id
// under the name the client-side venue code uses everywhere else.
router.get('/history', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT f.id, f.name, f.status, f.event_time, f.venue_name, f.venue_address,
              f.venue_id AS venue_place_id,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', hu.id,
                        'name', hu.name,
                        -- The >12000 guard every other avatar read carries
                        -- (GET / member_previews, GET /:id's roster, GET
                        -- /:id/members, and the same column in messages.js,
                        -- friends.js, availability.js and moderation.js). This
                        -- read shipped without it, and it is the read where the
                        -- omission costs the most, because the roster is nested
                        -- PER FLOCK: one member with an uploaded photo who
                        -- appears in N of the caller's finished flocks ships N
                        -- FULL COPIES of it, and users.profile_image_url is a
                        -- base64 data URL accepted up to 600 KB
                        -- (MAX_AVATAR_DATA_URL_BYTES in routes/users.js). 50
                        -- flocks times a roster each has no ceiling worth
                        -- naming, and gzip buys nothing on base64 JPEG. The
                        -- guard bounds every copy at 12 KB; an over-cap member
                        -- arrives with a null avatar, which is the same thing
                        -- the client already renders initials for.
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

    // Same block rule as GET /:id/members: the names and faces of blocked
    // users are withheld from the caller's copy of the roster.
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

// GET /api/flocks/:id - Get a specific flock with members
router.get('/:id', param('id').isInt({ min: 1, max: INT4_MAX }), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Invalid flock ID' });
    }

    const flockId = req.params.id;

    // Verify user is a member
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
              -- Same host rule as the list route, and applied here so the
              -- invite-preview branch below (which returns before any roster
              -- filtering) is covered by it too.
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

    // These were five separate awaits spread down the handler: the roster, the
    // guest RSVPs, the member vote tally, the guest vote tally, and the
    // caller's block set (which sat 120 lines below, beside the filter that
    // consumes it). Not one of them reads another's result — four take only
    // flockId and the block set takes only the caller's id — and every
    // consumer of them (combineRsvpCounts, uniqueVoters, visibleMembers) ran
    // after all five had resolved anyway. So the most-opened authenticated
    // screen in the app paid five serial round trips for one round trip's
    // worth of work.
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
      // The two venue-vote tallies. Both are scored at `uniqueVoters` below,
      // where the note on the guest-inclusive denominator lives. Counted by
      // the rule the venue tally itself counts by (routes/venues.js
      // collectVoteRows): an accepted member who is not banned, and a guest
      // who is a visible 'in'. Every venue_votes row used to count here, a
      // departed or banned member's included, and a guest who had said out,
      // so momentum credited votes the tally beside it did not show.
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
    // Same gates as the list route: the SQL withheld this below three non-skips and
    // before the lock, and this re-applies the lock gate and bands whatever survived.
    flock.budget_ceiling = settledCeiling(flock.budget_locked, flock.budget_ceiling);
    const members = membersResult.rows;
    // Counts come from the FULL roster on purpose (see visibleMembers below).
    const counts = combineRsvpCounts(members, guests);
    const totalMembers = counts.total;
    const accepted = counts.accepted;   // members + guests who said yes
    const declined = counts.declined;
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

    // Venue votes cast (0-10 pts), from the two tallies read in the batch
    // above. Guests vote too (routes/guest.js), and the denominator below now
    // includes them, so counting only member voters would have made every
    // guest RSVP push this score DOWN. Hidden guests are excluded in the guest
    // tally exactly as they are in routes/venues.js and routes/guest.js.
    const uniqueVoters =
      parseInt(votesResult.rows[0].voters || 0) + parseInt(guestVotesResult.rows[0].voters || 0);
    if (accepted > 0) {
      score += Math.min(10, Math.round((uniqueVoters / accepted) * 10));
    }

    // Event time set (10 pts)
    if (flock.event_time) score += 10;

    // Budget progress (0-20 pts, only if budget enabled)
    if (flock.budget_enabled) {
      const budgetResult = await pool.query(
        'SELECT COUNT(*) AS submissions FROM budget_submissions WHERE flock_id = $1',
        [flockId]
      );
      const submissions = parseInt(budgetResult.rows[0].submissions || 0);
      // A guest can answer the budget now (migration 071), so this numerator can include
      // guest rows while the denominator stays members.
      if (counts.memberAccepted > 0) {
        score += Math.min(10, Math.round((submissions / counts.memberAccepted) * 10));
      }
      if (flock.budget_locked) score += 10;
    } else {
      // No budget = auto-fill those 20 pts based on other signals
      score += 20;
    }

    // Flock confirmed (10 pts)
    if (flock.status === 'confirmed' || flock.status === 'locked') score += 10;

    // Cap at 100
    score = Math.min(100, score);

    // Map score to stage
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

    // Counts on the flock object itself, for the header/list surfaces that read
    // the flock row rather than the roster.
    flock.member_count = counts.memberAccepted;
    flock.guest_count = counts.guestsGoing;
    flock.going_count = counts.accepted;

    // A head count is not identity; the name and the face are, and those are what stop
    // being served.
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

// PUT /api/flocks/:id - Update a flock (creator only)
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
    // 0 to 5, the scale every rating here comes from. flocks.venue_rating is
    // NUMERIC(2,1), so 10 or more overflowed it and answered 500, not 400.
    scalarOnly(body('venue_rating').optional(), 'rating').isFloat({ min: 0, max: 5 }).withMessage('Rating must be between 0 and 5'),
    scalarOnly(body('venue_photo_url').optional(), 'photo url').trim(),
    eventTimeField(body('event_time').optional()),
    // isIn() coerces too — `{"status": ["planning"]}` passed it and then went
    // into the column as an array. scalarOnly settles that before isIn looks.
    scalarOnly(body('status').optional(), 'status').isIn(['planning', 'confirmed', 'completed', 'cancelled'])
      .withMessage('Status must be planning, confirmed, completed, or cancelled'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = req.params.id;

      // Verify ownership
      const flock = await pool.query('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
      if (flock.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (flock.rows[0].creator_id !== req.user.id) {
        // 403 here would confirm the flock is real to a total outsider walking
        // the id space (see hasMembershipRow). Members already know it exists.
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

      // Same UGC screen as creation — editing must not be a bypass.
      if (name && rejectIfProfane(res, name)) return;
      if (venue_name && rejectIfProfaneVenue(res, venue_name, venue_id)) return;
      if (venue_address && rejectIfProfaneVenue(res, venue_address, venue_id)) return;
      // Photo-proxy-only, same as creation.
      const safePhotoUrl = safeVenuePhotoUrl(venue_photo_url);

      // created_at is the one timestamp on this row that nobody can move, so event_time
      // is floored to it.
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

      // A moved plan is a new question. "Still in for 9?" answered yes is not
      // an answer to "still in for 11?", so a time change closes any night-of
      // window that had opened and clears every answer in it; the sweep opens
      // a fresh one at the new lead (services/reconfirmSweep.js). Only when a
      // window existed, so a plan that never had one costs nothing here.
      const leftConfirmed = status !== undefined && status !== null && status !== 'confirmed' && status !== 'completed';
      const mayCloseWindow = (event_time !== undefined && event_time !== null) || leftConfirmed;
      // A NEW VENUE IS ONE BLOCK. Every venue column was COALESCEd on its
      // own, so a PUT naming a different venue without coordinates, a photo
      // or a rating kept the old venue's: the host confirms Joe's Bar from a
      // vote whose card carried no lat/lng, and every member gets a plan
      // called Joe's Bar that points at Kome, with Kome's photo, Kome's
      // weather and distances measured to Kome (and Kome's place id when the
      // vote row had none, so Directions and check-in went there too). So
      // when the body names a DIFFERENT venue, every venue column comes from
      // the body, and what the body leaves out is cleared rather than kept.
      const runFlockUpdate = (db) => db.query(
        `UPDATE flocks
         SET name = COALESCE($1, name),
             venue_name = COALESCE($2::text, venue_name),
             venue_address = CASE WHEN $2::text IS NOT NULL AND CASE WHEN $4::text IS NOT NULL AND venue_id IS NOT NULL THEN $4::text <> venue_id ELSE $2::text IS DISTINCT FROM venue_name END
                                  THEN $3::text ELSE COALESCE($3::text, venue_address) END,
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
      if (mayCloseWindow) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          result = await runFlockUpdate(client);
          if (result.rowCount > 0 && result.rows[0].reconfirm_opened_at) {
            await client.query('UPDATE flocks SET reconfirm_opened_at = NULL WHERE id = $1', [flockId]);
            await client.query('UPDATE flock_members SET reconfirmed_at = NULL WHERE flock_id = $1', [flockId]);
            await client.query('UPDATE guest_rsvps SET reconfirmed_at = NULL WHERE flock_id = $1', [flockId]);
            reconfirmReset = true;
          }
          // The same expression, against the time this transaction just wrote, and only
          // ever later: moving a plan earlier shortens nothing.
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

      // The reopen check above is a separate statement too, so a plan that closed between
      // it and this write would have been reopened by a request carrying a status.
      if (result.rowCount === 0) {
        const now = await pool.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
        if (now.rows.length === 0) {
          return res.status(404).json({ error: 'Flock not found' });
        }
        return res.status(409).json({ error: 'This plan is finished and cannot be reopened' });
      }

      // Notify flock members of the update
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
          // Minutes from creation to the host CLOSING the plan, after the night, whatever
          // the column's name says.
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
        // The lock gate first, and it costs no query: an unlocked flock has no
        // published number, so there is nothing to threshold or band.
        flockResponse.budget_ceiling = settledCeiling(flockResponse.budget_locked, flockResponse.budget_ceiling);
        // Settled, so the crowd it settled over decides, as on every reader.
        if (flockResponse.budget_ceiling != null
            && !(await settledCrowdHolds((q, p) => pool.query(q, p), flockId))) {
          flockResponse.budget_ceiling = null;
        }
      }
      res.json({ flock: flockResponse });

      // AFTER the response, like routes/billing.js and routes/messages.js. The
      // update is already committed and nothing in the response depends on a
      // notification, so holding the request open on Firebase only ever made
      // the confirm button spin. services/firebaseService.js now caps each
      // attempt, so this could no longer hang forever, but a bounded wait for
      // something the caller is not waiting for is still the wrong shape.
      const newlyConfirmed = status === 'confirmed' && wasStatus !== 'confirmed';
      if (newlyConfirmed) {
        try {
          const membersResult = await pool.query(
            "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
            [flockId, req.user.id]
          );
          // No time string on purpose. event_time is a naive TIMESTAMP and
          // this process runs in UTC, so the old string rendered the wrong
          // hour and often the wrong weekday on every lock screen ("Sat,
          // 1:00 AM" for a Friday 9 PM plan) while the app itself showed the
          // correct client-local time one tap away. Until the venue's
          // timezone is threaded here (ml_venues.timezone, the
          // routes/safety.js pattern), the honest body names the plan and
          // not the hour.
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

      // Until now this route pushed on exactly one transition: status becoming
      // 'confirmed'.
      const cancelled = status === 'cancelled' && wasStatus !== 'cancelled';
      // A confirm that also carries the final time is ONE announcement, not two.
      const moved = status !== 'cancelled' && !newlyConfirmed
        && (event_time !== undefined || venue_name !== undefined || name !== undefined);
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
          } else if (event_time !== undefined) {
            title = 'Plan updated';
            // The app shows the correct local time on open.
            bodyText = `${planName} has a new time. Open it to see when.`;
          } else if (venue_name !== undefined) {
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
      // headersSent: everything after res.json above runs post-response, so a
      // failure there must not attempt a second write to a finished response.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to update flock' });
    }
  }
);

// DELETE /api/flocks/:id - Delete a flock (creator only)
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

    // THE GUARD AND THE DELETE ARE ONE TRANSACTION, under the flock row lock
    // POST /api/billing/:flockId/create holds for the whole of its own write.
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
      // Read before it, because the DELETE cascades flock_members away and a fan-out or a
      // push that goes looking for its recipients afterwards finds nobody.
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
        // flockName was read inside the transaction above, before the DELETE
        // took the row with it.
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

// POST /api/flocks/:id/invite-link — create (or return) the flock's shareable
// guest link. Any accepted member can share it; guests RSVP + vote from the
// link with no account (routes/guest.js). One active link per flock; calling
// with { regenerate: true } revokes the old one (kills a leaked link) and is
// CREATOR-ONLY (see below).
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

    // An expired row is dead here for the same reason it is dead in resolveLink —
    // otherwise this route would keep handing back a token the join path already refuses.
    const existing = await pool.query(
      'SELECT token FROM flock_invite_links WHERE flock_id = $1 AND revoked = false AND expires_at > NOW() LIMIT 1',
      [flockId]
    );
    let token = existing.rows[0]?.token;
    if (!token) {
      const { newLinkToken } = require('./guest');
      token = newLinkToken();
      // expires_at is computed in SQL from the flock's own event_time so the deadline
      // follows the plan rather than the moment somebody pressed share.
      const inserted = await pool.query(
        `INSERT INTO flock_invite_links (token, flock_id, created_by, expires_at)
         SELECT $1, f.id, $3, GREATEST(
                  NOW() + INTERVAL '14 days',
                  COALESCE(f.event_time AT TIME ZONE 'UTC', NOW()) + INTERVAL '7 days'
                )
         FROM flocks f
          WHERE f.id = $2
            AND f.status NOT IN ('completed', 'cancelled')
         RETURNING token`,
        [token, flockId, req.user.id]
      );
      if (inserted.rowCount === 0) {
        // The write carries the closed-plan rule itself, so a cancel landing between the
        // status check above and this statement mints nothing.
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

// POST /api/flocks/:id/reconfirm — the night-of "still in?" tap, from the app.
//
// The window is opened by services/reconfirmSweep.js a few hours before a
// confirmed plan's time and closes at that time; utils/reconfirm.js decides
// both in SQL, and routes/guest.js answers the same window for a guest holding
// the link. One tap, once. A second tap is answered with the current count
// rather than refused, because the count is what the person came back for.
router.post('/:id/reconfirm', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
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
        error: 'Flock asks this in the last few hours before a plan. Nothing to answer yet.',
      });
    }

    // The write re-checks the window in the same statement (utils/reconfirm.js) and
    // changes only a row that has not answered this window.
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

    // After the response, like every fan-out in this file: the answer is
    // committed and nothing in it depends on the room hearing.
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

// POST /api/flocks/:id/join - Accept a flock invite
router.post('/:id/join', requireVerified, param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    // The membership lookup is also the existence check now. It used to run
    // AFTER a `SELECT id FROM flocks`, so an uninvited caller got 404 for a
    // made-up id and 403 for a real one — a two-response oracle that let
    // anyone map every flock id in the database. A membership row cannot
    // outlive its flock (FK, ON DELETE CASCADE), so no row means "not found"
    // for this caller either way.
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

    // AND UNDER THE FLOCK ROW LOCK, on one connection. POST /api/billing/
    // :flockId/create takes `SELECT id FROM flocks WHERE id = $1 FOR UPDATE`
    // and then reads the accepted roster inside that transaction, and the
    // bill it commits is divided across the roster it read. This UPDATE is
    // the statement that puts somebody on that roster, and it ran on the
    // pool, so it could commit between billing's read and billing's COMMIT:
    // Cara accepts in that window, and a bill is committed that is split
    // across everybody but her, on a plan whose roster now has her in it.
    const guestTokens = carriedGuestTokens(req.body);
    let retiredGuestIds = [];
    let carriedVote = null;

    const joinClient = await pool.connect();
    let result;
    try {
      await joinClient.query('BEGIN');
      // An accept that may carry a vote takes the vote routes' flockvote: lock BEFORE the
      // plan's row, the order every vote writer uses.
      if (guestTokens.length > 0) {
        await lockVoteSlot((q, p) => joinClient.query(q, p), flockId, req.user.id);
      }
      await joinClient.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
      // Read it again here: a cancel is an UPDATE on this row and has to wait for the
      // lock, so what this read sees is what the accept commits against.
      const locked = await joinClient.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
      const lockedStatus = locked.rows[0] && locked.rows[0].status;
      if (lockedStatus === 'completed' || lockedStatus === 'cancelled') {
        await joinClient.query('ROLLBACK');
        return res.status(409).json({ error: 'This plan is no longer open', code: 'FLOCK_CLOSED' });
      }
      // Under the plan's row lock, before the write. The link door asks it
      // under the same lock, after the same status read (routes/guest.js
      // POST /:token/join), so the roster read here is the roster the accept
      // commits against: two people with a block between them joining at the
      // same moment, through either door, cannot each read the other as not
      // yet in.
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
      // HIDE, not delete, by the ledger's own rule (hidden rows keep their cap slot and
      // every read filters them).
      if (guestTokens.length > 0) {
        const hid = await joinClient.query(RETIRE_ON_INVITE_ACCEPT_SQL, [flockId, guestTokens, req.user.id]);
        retiredGuestIds = (hid.rows || []).map((r) => r.id);
        if (retiredGuestIds.length > 0) {
          carriedVote = await carryGuestVote((q, p) => joinClient.query(q, p), flockId, req.user.id, retiredGuestIds);
          if (carriedVote && carriedVote.closed) {
            await joinClient.query('ROLLBACK');
            return res.status(409).json({ error: 'This plan is no longer open', code: 'FLOCK_CLOSED' });
          }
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
      // Notify flock members that someone joined
      const io = req.app.get('io');
      if (io) {
        // Per-member fan-out, not the `flock:{id}` room. A socket only joins
        // that room while the flock's screen is open, so the host — who is the
        // one waiting to hear "Bob is coming" and is almost never sitting on
        // that screen — never got this. Same fix, and the same reasoning, as
        // broadcastGuestRsvp in sockets/handlers.js: `user:{id}` is joined on
        // connect, so it is a superset of the flock room and still delivers
        // exactly once. Block-aware, so an accepted RSVP does not carry the
        // joiner's name and photo to someone who blocked them.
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

    // Push notification to flock creator, AFTER the response.
    if (transitioned) {
      try {
        const io = req.app.get('io');
        const flockData = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1', [flockId]);
        if (flockData.rows.length > 0 && flockData.rows[0].creator_id !== req.user.id) {
          // First RSVP in the window goes out now and names the joiner; everyone behind
          // it is folded into one digest a minute later.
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

// The caller has already established that `inviter` is an accepted member of `flockId`
// and that the flock exists; this function does everything after that.
async function inviteUsersToFlock({ io, inviter, flockId, flockName, userIds, refuseClosed = false }) {
  // Bound the flock itself, not just the caller — on BOTH of its ceilings (see
  // MAX_FLOCK_MEMBERSHIPS and MAX_FLOCK_ROWS).
  const rosterSize = await pool.query(
    `SELECT (SELECT COUNT(*)::int FROM flock_members fm_all WHERE fm_all.flock_id = $1) AS total,
            COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status IN ('invited', 'accepted')`,
    [flockId]
  );
  let seatsLeft = MAX_FLOCK_MEMBERSHIPS - (rosterSize.rows[0]?.n || 0);
  let rowsLeft = MAX_FLOCK_ROWS - (rosterSize.rows[0]?.total || 0);
  if (seatsLeft <= 0) {
    // Nothing was consulted and nothing is written; the caller turns an empty
    // `invited` plus `full` into the same 400 the old early return sent.
    return { invited: [], throttled: false, full: true };
  }

  //   SELECT user_id, status FROM flock_members WHERE flock_id = $1 AND user_id = ANY($2::int[])
  //   SELECT id, name FROM users WHERE id = ANY($1::int[])
  //   SELECT blocker_id, blocked_id FROM user_blocks ...   (verbatim from POST /)
  const invited = [];
  let throttled = false; // ran out of personal allowance
  let full = false;      // ran out of seats, or of rows, in this flock

  // Candidate pass — pure bookkeeping, no I/O, same filters as before.
  // Duplicate ids in one call must not each buy a seat or a budget unit.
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
    // `set`, not a truthiness test: a NULL display name is an EXISTING user,
    // and the per-id version pushed that null through to the response.
    for (const row of userRows.rows) names.set(Number(row.id), row.name);

    // Same bidirectional rule as utils/blocks.js, asked once. Verbatim from
    // POST / — do not respell it.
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

    // Blocked pairs never invite each other (filtering only the
    // socket notification still created the membership row)
    if (blocked.has(uid)) continue;

    seatsLeft -= 1;
    // A row is only spent when one is created. The re-invite branch writes
    // into a row that is already counted in `total`.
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
    // A status that cannot be read is closed here because the write already treated it so
    // (NOT IN is not true of NULL), and "closed" is the answer that seats nobody twice.
    if (!now.rows[0]) return { invited, throttled: false, full: false, closed: true, gone: true };
    if (typeof st !== 'string' || st === 'completed' || st === 'cancelled') {
      return { invited, throttled: false, full: false, closed: true };
    }
  }

  // Notify invited users via socket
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

// Entries older than two windows are dead by definition — nothing reads a timestamp past
// DEBOUNCE_MS.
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
      // The response has gone out and the announcement's read of the plan is a moment
      // old.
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

// POST /api/flocks/:id/invite - Invite users to an existing flock
//
// flock chat (routes/messages.js), venue voting (routes/venues.js), budget
// submission and the anonymous ceiling (routes/budget.js), bill splits
// (routes/billing.js), the roster and member_count/going_count (this file), the
// live socket rooms and every fan-out (sockets/handlers.js), reliability
// scoring, mutual-flock friend suggestions, crowd alerts, stories audience. An
// `invited` row buys none of them. What it buys is the invite card — the flock
// name, venue, time and host name — plus a notification, which is precisely the
// "READ AND BE REACHED" half the gate deliberately allows.
//
// This is the same shape routes/friends.js already has: a verified user may
// send a friend request TO an unverified account (a `pending` row), and the
// squatter can never accept it. Pending is not friendship; invited is not
// membership.
router.post('/:id/invite',
  // Inviting is a state-changing action on a flock the caller is a member of,
  // so it needs a verified actor for the same reason join and create do.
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

      // Verify the inviter is an accepted member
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

      // Everything from the roster ceilings to the socket fan-out is the shared pipeline
      // — see inviteUsersToFlock above.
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
        // No flock snapshot here: the one in hand predates the close and would say the
        // plan is open.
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

      // Offline pushes, after the response — shared with rerun for the same
      // reason as the pipeline above (see pushInvitesToOffline).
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

      // Same existence-oracle rule as every other route here: no membership row, no
      // admission the flock exists.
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

      // Same transaction shape as POST /: the flock and its creator row land
      // together or not at all.
      const client = await pool.connect();
      let flock;
      try {
        await client.query('BEGIN');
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
        await client.query('COMMIT');
      } catch (txErr) {
        // Guarded for the same reason as POST /: a throwing ROLLBACK must not
        // swallow the error that caused it.
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      console.log('[Rerun] Flock', sourceId, 'cloned as', flock.id, 'by user', req.user.id);

      // The new plan exists from here on, whatever the invites do.
      const io = req.app.get('io');
      let outcome;
      try {
        const prior = await pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [sourceId, req.user.id]
        );
        outcome = prior.rows.length > 0
          ? await inviteUsersToFlock({
              io,
              inviter: req.user,
              flockId: flock.id,
              flockName: flock.name,
              userIds: prior.rows.map((r) => r.user_id),
              refuseClosed: true,
            })
          : { invited: [], throttled: false, full: false };
      } catch (inviteErr) {
        console.error('[Rerun] Flock', flock.id, 'made, its invites failed:', inviteErr.message);
        return res.status(201).json({ flock, invited_user_ids: [], invitesFailed: true });
      }

      // A plan that closed in the second between its creation and these invites (a sweep,
      // an admin) is said so, and nobody is pushed onto it.
      if (outcome.gone) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      res.status(201).json({
        flock,
        invited_user_ids: outcome.invited.map((i) => i.user_id),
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

// POST /api/flocks/:id/decline - Decline a flock invite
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

    // Notify flock members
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

// POST /api/flocks/:id/leave - Leave a flock
router.post('/:id/leave', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    // `status` joined this SELECT for the completed-flock refusal below. It is
    // the same row the route already read, so it costs no extra round trip.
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
      // Anyone holding an invite could fire that at a flock repeatedly and make the
      // roster appear to drain.
      wasAccepted = mem.rows[0].status === 'accepted';

      // Closing that needs a membership row that survives departure, and
      // flock_members.status is CHECK-constrained to invited/accepted/declined
      // (migration 000), so it needs a migration and a decision about what a
      // departure after the event means. That is a product call, not a patch,
      // and it is written up in the report rather than guessed at here.
      if (flockStatus === 'completed') {
        return res.status(409).json({
          error: 'This plan is already finished, so it stays on your history. You can leave a plan before it happens, not after.',
        });
      }
    }

    const io = req.app.get('io');

    if (isCreator) {
      // The creator leaving DELETES the flock, so it is a delete and takes the delete's
      // rule.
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
        // On this connection, never a second one from the pool while this holds the row
        // lock.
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
      // Block-aware (`deletedBy` is a name), to the audience read before the
      // cascade, and only now that the delete has committed.
      if (io && audience) {
        await emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_deleted', {
          flockId: parseInt(flockId), flockName, deletedBy: req.user.name,
        }, { audience }).catch((e) => console.error('flock_deleted fan-out failed:', e.message));
      }
      if (io) io.socketsLeave(`flock:${flockId}`); // no ghost listeners on a dead room
      // Every live pin in the plan comes off every map it is on, the host's
      // own included: see DELETE /:id, which this branch is.
      announceFlockSharesEnded(io, flockId);
      res.json({ message: 'Left flock', flock_name: flockName, deleted: true });
      // The host walking away deletes the plan, so everybody else needs the
      // same notice DELETE /:id sends. Id-less for the same reason.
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

    // AND UNDER THE FLOCK ROW LOCK, on one connection. POST /api/billing/
    // :flockId/create takes `SELECT id FROM flocks WHERE id = $1 FOR UPDATE`
    // and then reads the accepted roster and the payer's eligibility inside
    // that transaction. This statement is atomic on its own, but it ran on
    // the pool, so it could commit between billing's read and billing's
    // COMMIT: Bob names himself payer, leaves in that window, and a bill is
    // committed that is payable to someone who can no longer open billing and
    // whom the creator cannot replace. Taking the same lock means a departure
    // either commits before billing reads, and is seen, or waits until
    // billing commits, and the bill was created against the roster it read.
    const leaveClient = await pool.connect();
    let left;
    // Who hears about the departure: read below, before the row goes, and
    // null when that read failed, in which case it is read after the COMMIT.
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
      // THE SHARE IS MARKED ENDED BEFORE THE DELETE COMMITS. A position the
      // leaver's app sent while this request was in flight reads the mark
      // when it arrives and again after its membership and roster reads, and
      // is dropped when the mark moved (sockets/handlers.js markShareEnded).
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
      // Every other member's app drops a pin only on member_stopped_sharing,
      // and after the DELETE the leaver's own stop and every later position
      // are refused at the membership check, so a departure mid-share left
      // their last position on every map in the plan. Told to the audience
      // above and to everyone recorded as holding the pin, a member who has
      // blocked them since included (sockets/handlers.js
      // announceFlockShareEnded). That record also covers a position that
      // arrived between the mark above and the COMMIT: it passed the
      // membership check, was posted and recorded its audience, which this
      // takes. It marks the share again first, so a tick still reading now
      // is dropped, and every tick after the COMMIT is refused at the
      // membership check. A leaver who was not sharing costs a stop that no
      // app holds a pin for, told to the people hearing flock_member_left
      // anyway. Never throws.
      await announceFlockShareEnded(io, req.user.id, flockId, audience ? { audience } : {});
    }

    const deleted = left.rows.length === 1;

    // The host hears it in-app as well.
    if (deleted && io) {
      io.to(`user:${flock.rows[0].creator_id}`).emit('flock_deleted', {
        flockId: parseInt(flockId), flockName, reason: 'emptied',
      });
      // And any pin still shown in the plan comes off, as on the other two
      // delete paths.
      announceFlockSharesEnded(io, flockId);
    }

    res.json({ message: 'Left flock', flock_name: flockName, deleted });

    // Not this: a push per departure.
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

// GET /api/flocks/:id/members - Get members of a flock
router.get('/:id/members', param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const flockId = req.params.id;

    // Email dropped from the payload entirely — flockmates don't need each other's
    // addresses.
    const membership = await pool.query(
      "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
      [flockId, req.user.id]
    );
    if (membership.rows.length === 0) {
      return res.status(404).json({ error: 'Flock not found' });
    }

    const result = await pool.query(
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, fm.status, fm.joined_at
       FROM flock_members fm
       JOIN users u ON u.id = fm.user_id
       WHERE fm.flock_id = $1
       ORDER BY fm.joined_at ASC`,
      [flockId]
    );

    // Same roster, same omission: guests were missing here too. Separate array,
    // so a caller that only wants accounts is unaffected.
    const guestsResult = await pool.query(GUEST_RSVP_SELECT, [flockId]);
    const guests = guestsResult.rows.map(toGuestEntry);

    // Blocks, same rule as GET /:id: the names and avatars of blocked users are
    // withheld, the head count is not. going_count is still computed from the
    // full roster so this route, GET /:id and the flock list all answer with the
    // same number of people.
    const invisible = new Set(await getInvisibleUserIds(req.user.id));

    res.json({
      members: result.rows.filter((m) => !invisible.has(m.id)),
      guests,
      going_count: result.rows.filter(m => m.status === 'accepted').length
        + guests.filter(g => g.status === 'accepted').length,
    });
  } catch (err) {
    console.error('Get members error:', err);
    res.status(500).json({ error: 'Failed to get members' });
  }
});

// POST /api/flocks/:id/attendance - Mark who attended (creator only, completed flocks)
router.post('/:id/attendance',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    body('attendance').isArray({ min: 1, max: 50 }).withMessage('Attendance array required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = req.params.id;
      const { attendance } = req.body;

      // Verify creator + completed status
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
      let unrecordedUserIds = [];
      try {
        await client.query('BEGIN');

        // Why this is four statements and not 4N (query-reliability round)

        // an id past INT4 (still a positive integer) reaches the UPDATE below
        // and aborts the transaction with an out-of-range 500.
        const attendanceByUid = new Map();
        for (const entry of attendance) {
          const userId = parseInt(entry?.userId, 10);
          if (!Number.isInteger(userId) || userId <= 0 || userId > INT4_MAX) continue;
          attendanceByUid.set(userId, entry?.attended ? 'attended' : 'no_show');
        }

        if (attendanceByUid.size > 0) {
          await client.query(
            // No `fm` alias on flock_members — the target table is spelled out
            // in the WHERE instead. That keeps the statement's opening literally
            // `UPDATE flock_members SET attendance`, which is what the fixture
            // dispatchers in __tests__/alertPreferences.test.js and
            // __tests__/pushRestDelivery.test.js match on. Aliasing it would
            // have red-tested four passing cases for a cosmetic reason.
            `UPDATE flock_members SET attendance = t.mark
             FROM UNNEST($1::int[], $2::text[]) AS t(uid, mark)
             WHERE flock_members.flock_id = $3
               AND flock_members.user_id = t.uid
               AND flock_members.status = 'accepted'`,
            [[...attendanceByUid.keys()], [...attendanceByUid.values()], flockId]
          );
        }

        // Recalculate reliability for each affected user.
        const memberRows = await client.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
          [flockId]
        );
        const memberSet = new Set(memberRows.rows.map(r => r.user_id));
        const affectedUserIds = [...new Set(attendance.map(a => parseInt(a?.userId)).filter(id => Number.isFinite(id) && memberSet.has(id)))];

        // These ids do not get scored (there is no membership row to score), but they are
        // named back to the caller so the surface that asked can say so.
        unrecordedUserIds = [...new Set(attendance
          .map(a => parseInt(a?.userId))
          .filter(id => Number.isInteger(id) && id > 0 && id <= INT4_MAX && !memberSet.has(id)))];

        if (affectedUserIds.length > 0) {
          // ── SOLO FLOCKS EARN NOTHING (self-credit audit) ──────────────────
          // Both counts additionally require the flock to have at least TWO
          // accepted members (mc.accepted_count >= 2). Without that bar the
          // score was self-serviceable at zero social cost, two ways:
          //   - create a flock at any venue with event_time = now, check in
          //     (routes/checkin.js markFlockAttendance pre-sets
          //     attendance = 'attended'), mark the flock completed, and mark
          //     attendance — the tally counted the solo flock and the score
          //     climbed with nobody else involved;
          //   - skip the check-in entirely: the creator of a completed solo
          //     flock can POST this very route naming themselves.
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

          // Unaliased for the same reason as the UPDATE above: the opening stays
          // literally `UPDATE users SET reliability_score`.
          await client.query(
            `UPDATE users SET reliability_score = t.score,
                              total_plans_joined = t.joined,
                              total_plans_attended = t.attended
             FROM UNNEST($1::int[], $2::numeric[], $3::int[], $4::int[]) AS t(uid, score, joined, attended)
             WHERE users.id = t.uid`,
            [affectedUserIds, scores, joinedCounts, attendedCounts]
          );
        }

        await client.query('COMMIT');
      } catch (txErr) {
        // Guarded for the same reason as the create path: a throwing ROLLBACK
        // must not swallow the error that caused it.
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Socket notifications
      const io = req.app.get('io');
      if (io) {
        // The counts still go to the person they belong to, on the
        // `reliability_updated` event below, and routes/users.js already serves
        // them the same three fields about themselves.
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
            .filter((r) => r.userId !== req.user.id)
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

// NOT a test seam. routes/guest.js needs the same RSVP window this file keeps,
// because a link join and an invite acceptance are the same news to the same
// host and must share one window rather than each opening their own. It is a
// property on the router for the same reason __testables below is: this module
// exports an express router, and that is the only place to hang anything.
module.exports.claimRsvpPush = claimRsvpPush;

module.exports.__testables = { pushInvitesToOffline, claimRsvpPush, flushRsvpWindow };

// Test hook only — the invite budget is process-wide in-memory state, so a test
// suite needs a way to start each case from a clean allowance.
module.exports.__resetBudgets = () => {
  inviteBudget.reset();
  lastInvitePush.clear();
  // Same for the RSVP digest windows. Their timers are cleared rather than
  // dropped: an orphaned one would fire a digest into the next test's push spy.
  for (const key of Array.from(rsvpWindows.keys())) closeRsvpWindow(key);
};
