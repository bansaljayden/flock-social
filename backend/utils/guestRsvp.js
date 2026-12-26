// Shared shaping for guest-link RSVPs (the `guest_rsvps` table).

const { handOverGuestPlaces } = require('./venueOptions');

const GUEST_ID_PREFIX = 'guest:';

// Every member-facing read of guest_rsvps uses this exact projection + filter.
// $1 is the flock id. 'none' is a guest of a plan that was weekly on the website, who has not
// answered for its last date: nobody in the app asked them, so they are not on the list.
const GUEST_RSVP_SELECT = `
  SELECT id, name, status, created_at, updated_at, reconfirmed_at,
         (reconfirmed_at IS NOT NULL AND reconfirmed_at >= (SELECT reconfirm_opened_at FROM flocks WHERE id = guest_rsvps.flock_id)) AS reconfirmed
  FROM guest_rsvps
  WHERE flock_id = $1 AND COALESCE(is_hidden, false) = false AND status <> 'none'
  ORDER BY created_at ASC`;

function guestEntryId(guestRowId) {
  return `${GUEST_ID_PREFIX}${guestRowId}`;
}

function toGuestEntry(row) {
  return {
    id: guestEntryId(row.id),
    guest_id: row.id,
    is_guest: true,
    name: row.name,
    profile_image_url: null,
    reliability_score: null,
    status: row.status === 'in' ? 'accepted' : 'declined',
    guest_status: row.status,
    attendance: null,
    // The night-of answer (migration 072), read by the chat's roster: true
    // only for an answer given inside the window that is open now.
    reconfirmed_at: row.reconfirmed_at || null,
    reconfirmed: row.reconfirmed === true,
    joined_at: row.created_at,
  };
}

// Roster totals with guests folded in.
function combineRsvpCounts(members = [], guests = []) {
  const memberAccepted = members.filter((m) => m.status === 'accepted').length;
  const memberDeclined = members.filter((m) => m.status === 'declined').length;
  const guestsGoing = guests.filter((g) => g.status === 'accepted').length;
  const guestsOut = guests.length - guestsGoing;

  const accepted = memberAccepted + guestsGoing;
  const declined = memberDeclined + guestsOut;

  return {
    memberAccepted,
    memberDeclined,
    memberTotal: members.length,
    guestsGoing,
    guestsOut,
    guestCount: guests.length,
    accepted,
    declined,
    responded: accepted + declined,
    total: members.length + guests.length,
  };
}

// A guest identity is a UUID the invite page keeps in the browser that answered
// (`flock_guest_<link token>`), so holding one proves only that this device answered.
const RETIRE_ON_INVITE_ACCEPT_SQL = `UPDATE guest_rsvps SET is_hidden = TRUE, retired_at = NOW(), retired_user_id = $3
  WHERE flock_id = $1 AND guest_token = ANY($2::uuid[]) AND COALESCE(is_hidden, false) = false
    AND EXISTS (SELECT 1 FROM flocks f WHERE f.id = $1 AND f.status NOT IN ('completed', 'cancelled'))
    AND EXISTS (SELECT 1 FROM flock_members fm WHERE fm.flock_id = $1 AND fm.user_id = $3 AND fm.status = 'accepted')
    AND EXISTS (SELECT 1 FROM users u
                 CROSS JOIN LATERAL (SELECT lower(regexp_replace(btrim(guest_rsvps.name), '\\s+', ' ', 'g')) AS said,
                                            lower(regexp_replace(btrim(u.name), '\\s+', ' ', 'g')) AS account) n
                 WHERE u.id = $3 AND strpos(n.account, ' ') > 0 AND n.said = n.account)
  RETURNING id`;

const RETIRE_ON_LINK_JOIN_SQL = `UPDATE guest_rsvps SET is_hidden = TRUE, retired_at = NOW(), retired_user_id = $3
  WHERE flock_id = $1 AND guest_token = $2 AND COALESCE(is_hidden, false) = false
    AND EXISTS (SELECT 1 FROM flocks f WHERE f.id = $1 AND f.status NOT IN ('completed', 'cancelled'))
    AND EXISTS (SELECT 1 FROM flock_members fm WHERE fm.flock_id = $1 AND fm.user_id = $3 AND fm.status = 'accepted')
    AND EXISTS (SELECT 1 FROM users u
                 CROSS JOIN LATERAL (SELECT lower(regexp_replace(btrim(guest_rsvps.name), '\\s+', ' ', 'g')) AS said,
                                            lower(regexp_replace(btrim(u.name), '\\s+', ' ', 'g')) AS account) n
                 WHERE u.id = $3 AND n.said <> ''
                   AND (n.said = n.account
                        OR left(n.account, length(n.said) + 1) = n.said || ' '
                        OR (strpos(n.said, ' ') > 0 AND left(n.account, length(n.said)) = n.said)))
  RETURNING id`;

// The account that keeps a plan started on the website retires its host row whatever name the
// row answered under: holding that row's token is the proof, where a link join has to match names.
const RETIRE_HOST_ON_CLAIM_SQL = `UPDATE guest_rsvps SET is_hidden = TRUE, retired_at = NOW(), retired_user_id = $3
  WHERE flock_id = $1 AND guest_token = $2 AND is_host AND COALESCE(is_hidden, false) = false
    AND EXISTS (SELECT 1 FROM flocks f WHERE f.id = $1 AND f.creator_id = $3 AND f.status NOT IN ('completed', 'cancelled'))
    AND EXISTS (SELECT 1 FROM flock_members fm WHERE fm.flock_id = $1 AND fm.user_id = $3 AND fm.status = 'accepted')
  RETURNING id`;

// The statuses that lock a plan's place in (routes/venues.js votingClosedFor).
const LOCKED_IN = new Set(['confirmed', 'locked']);

// Advisory transaction locks nest, so carryGuestVote taking it again inside the same
// transaction costs nothing.
function lockVoteSlot(run, flockId, userId) {
  return run(
    "SELECT pg_advisory_xact_lock(hashtext('flockvote:' || $1::text || ':' || $2::text))",
    [String(flockId), String(userId)]
  );
}

// "on": every counted guest vote counts in full. Anything else, or unset: a venue's guest votes
// count for at most the member votes cast on the plan. Read on each call, by every tally.
const guestVotesFull = () => process.env.GUEST_VOTES_FULL === 'on';

// A venue's guest votes still counted and the plan's member votes, as the tally reads them
// (routes/venues.js collectVoteRows).
const LOCKED_TALLY_SQL = `SELECT
  (SELECT COUNT(*)::int FROM guest_votes og
     JOIN guest_rsvps ogr ON ogr.id = og.guest_rsvp_id
    WHERE og.flock_id = $1 AND og.venue_name = $2
      AND COALESCE(ogr.is_hidden, false) = false AND ogr.status = 'in') AS guest_votes_left,
  (SELECT COUNT(*)::int FROM venue_votes mv
     JOIN users mu ON mu.id = mv.user_id AND mu.is_banned IS NOT TRUE
     JOIN flock_members mfm ON mfm.flock_id = mv.flock_id AND mfm.user_id = mv.user_id AND mfm.status = 'accepted'
    WHERE mv.flock_id = $1) AS member_votes`;

// A person holds one vote per plan, and the newer pick replaces the older
// (routes/venues.js deletes the other venues before it writes; the guest vote does the
// same).
async function carryGuestVote(run, flockId, userId, guestRsvpIds) {
  const ids = (Array.isArray(guestRsvpIds) ? guestRsvpIds : [guestRsvpIds])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return null;
  await lockVoteSlot(run, flockId, userId);
  // The places they put up go with them, whether or not they still vote for one.
  await handOverGuestPlaces(run, flockId, userId, ids);
  const pick = await run(
    `SELECT gv.venue_name,
            NOT EXISTS (
              SELECT 1 FROM venue_votes vv
               WHERE vv.flock_id = $1 AND vv.user_id = $2
                 AND (vv.created_at AT TIME ZONE 'UTC') >= gv.created_at
            ) AS newest,
            EXISTS (SELECT 1 FROM guest_rsvps gr WHERE gr.id = gv.guest_rsvp_id AND gr.status = 'in') AS counted,
            EXISTS (SELECT 1 FROM venue_votes vv WHERE vv.flock_id = $1 AND vv.user_id = $2) AS holds_vote,
            (SELECT f.status FROM flocks f WHERE f.id = $1) AS plan_status
       FROM guest_votes gv
      WHERE gv.flock_id = $1 AND gv.guest_rsvp_id = ANY($3::int[])
      ORDER BY gv.created_at DESC, gv.id DESC
      LIMIT 1`,
    [flockId, userId, ids]
  );
  const row = pick && pick.rows && pick.rows[0];
  if (!row || !row.venue_name) return null;
  if (row.newest !== true) return { venueName: row.venue_name, moved: false };
  // A place locked in keeps its tally: the vote moves only when the tally already counted it, for a
  // guest who said yes, and the member has no vote of their own.
  if (LOCKED_IN.has(row.plan_status)) {
    if (row.counted !== true || row.holds_vote === true) return { venueName: row.venue_name, moved: false };
    // A guest vote past the guest cap was not counted: with this row hidden, the venue's other
    // guest votes still fill the cap. With no cap every such vote was counted, so it moves.
    if (!guestVotesFull()) {
      const read = await run(LOCKED_TALLY_SQL, [flockId, row.venue_name]);
      const tally = read && read.rows && read.rows[0];
      const guestCap = Math.max(Number(tally && tally.member_votes) || 0, 1);
      if (Number(tally && tally.guest_votes_left) >= guestCap) return { venueName: row.venue_name, moved: false };
    }
  }
  // Written first, then the other venues cleared, so nothing is removed from a plan the
  // write refused.
  const written = await run(
    `INSERT INTO venue_votes (flock_id, user_id, venue_name)
     SELECT $1::int, $2::int, $3::text
      WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
     ON CONFLICT (flock_id, user_id, venue_name)
     DO UPDATE SET venue_id = venue_votes.venue_id
     RETURNING venue_name`,
    [flockId, userId, row.venue_name]
  );
  // The ON CONFLICT arm always answers, so an empty RETURNING is the status
  // test refusing: the plan is completed, cancelled or gone.
  if (!written || !written.rows || written.rows.length === 0) {
    return { venueName: row.venue_name, moved: false, closed: true };
  }
  await run(
    'DELETE FROM venue_votes WHERE flock_id = $1 AND user_id = $2 AND venue_name <> $3',
    [flockId, userId, row.venue_name]
  );
  return { venueName: row.venue_name, moved: true };
}

// Their budget answer, and their "still in" on the night. After the hide, in the same transaction:
// the plan's row is held, so no settle runs between. A settled budget keeps its answers as they
// were, and an answer the member gave themselves stands.
const CARRY_GUEST_BUDGET_SQL = `UPDATE budget_submissions SET user_id = $2, guest_rsvp_id = NULL
  WHERE id = (SELECT gb.id FROM budget_submissions gb
               WHERE gb.flock_id = $1 AND gb.guest_rsvp_id = ANY($3::int[])
               ORDER BY gb.updated_at DESC, gb.id DESC LIMIT 1)
    AND EXISTS (SELECT 1 FROM flocks f WHERE f.id = $1 AND f.budget_locked IS NOT TRUE)
    AND NOT EXISTS (SELECT 1 FROM budget_submissions mb WHERE mb.flock_id = $1 AND mb.user_id = $2)`;
const CARRY_GUEST_RECONFIRM_SQL = `UPDATE flock_members fm SET reconfirmed_at = said.at
   FROM (SELECT MAX(gr.reconfirmed_at) AS at FROM guest_rsvps gr
          WHERE gr.flock_id = $1 AND gr.id = ANY($3::int[]) AND gr.status = 'in') said
  WHERE fm.flock_id = $1 AND fm.user_id = $2 AND said.at IS NOT NULL
    AND (fm.reconfirmed_at IS NULL OR fm.reconfirmed_at < said.at)`;
async function carryGuestAnswers(run, flockId, userId, guestRsvpIds) {
  await run(CARRY_GUEST_BUDGET_SQL, [flockId, userId, guestRsvpIds]);
  await run(CARRY_GUEST_RECONFIRM_SQL, [flockId, userId, guestRsvpIds]);
}

// Accepted members plus the link guests who said yes and are still up.
const GOING_COUNT_SQL = `SELECT
  (SELECT COUNT(*) FROM flock_members WHERE flock_id = $1 AND status = 'accepted')::int AS members,
  (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status = 'in'
     AND COALESCE(is_hidden, false) = false)::int AS guests`;

async function goingCount(query, flockId) {
  try {
    const counted = await query(GOING_COUNT_SQL, [flockId]);
    const row = counted && counted.rows && counted.rows[0];
    if (!row) return null;
    const total = Number(row.members) + Number(row.guests);
    return Number.isInteger(total) && total >= 0 ? total : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  GOING_COUNT_SQL,
  goingCount,
  GUEST_ID_PREFIX,
  GUEST_RSVP_SELECT,
  guestEntryId,
  toGuestEntry,
  combineRsvpCounts,
  carryGuestVote,
  carryGuestAnswers,
  guestVotesFull,
  lockVoteSlot,
  RETIRE_ON_INVITE_ACCEPT_SQL,
  RETIRE_ON_LINK_JOIN_SQL,
  RETIRE_HOST_ON_CLAIM_SQL,
};
