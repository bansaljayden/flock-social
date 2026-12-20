// Anyone else gets nothing, and no word about why: the turn goes on exactly as a turn
// with no flock id does, so the id is no way to learn whether a plan exists.

'use strict';

const pool = require('../config/database');
const { getInvisibleUserIds } = require('../utils/blocks');
const { collectVoteRows, tailorVotes } = require('../routes/venues');

// The most picks one plan line carries. A vote has a handful of rows; a plan
// with more is still read for its leaders.
const MAX_PICKS = 6;
const INT4_MAX = 2147483647;

// The plan row, for an accepted member only: the JOIN on the requester's own
// membership is the gate, and a flock they are not in returns no row at all.
const PLAN_SQL = `
  SELECT f.status, f.venue_name, f.venue_id,
         (SELECT ARRAY_AGG(m.user_id) FROM flock_members m
           WHERE m.flock_id = f.id AND m.status = 'accepted') AS going_member_ids,
         (SELECT COUNT(*) FROM guest_rsvps g
           WHERE g.flock_id = f.id AND g.status = 'in' AND COALESCE(g.is_hidden, false) = false)::int AS guests_going
    FROM flocks f
    JOIN flock_members me ON me.flock_id = f.id AND me.user_id = $2 AND me.status = 'accepted'
   WHERE f.id = $1 AND f.status IN ('planning', 'confirmed')`;

// A flock id as the app sends it, or null for anything that cannot be one.
function planFlockId(value) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isInteger(id) && id > 0 && id <= INT4_MAX ? id : null;
}

const venueOf = (name, placeId) => {
  if (typeof name !== 'string' || !name.trim() || name.trim() === 'TBD') return null;
  return { name: name.trim(), placeId: typeof placeId === 'string' && placeId ? placeId : null };
};

/** The plan of flock `flockId` for `userId`, or null when there is none to give them. */
async function loadFlockPlan(flockId, userId, db = pool) {
  const id = planFlockId(flockId);
  if (id == null || userId == null) return null;
  // The membership gate and the block set are independent reads; nothing past
  // them is read before the gate has answered.
  const [planRes, invisible] = await Promise.all([
    db.query(PLAN_SQL, [id, userId]),
    getInvisibleUserIds(userId, db),
  ]);
  const row = planRes.rows[0];
  if (!row) return null;
  const hidden = new Set((invisible || []).map(Number));
  const members = (row.going_member_ids || []).filter((m) => !hidden.has(Number(m))).length;
  const going = members + (Number(row.guests_going) || 0);
  const venue = venueOf(row.venue_name, row.venue_id);
  if (row.status === 'confirmed' && venue) return { going, locked: venue, venueSoFar: null, picks: [] };
  const tally = tailorVotes(await collectVoteRows(id), new Set());
  const picks = tally
    .filter((v) => Number(v.vote_count) > 0)
    .slice(0, MAX_PICKS)
    .map((v) => ({ name: v.venue_name, placeId: v.venue_id || null, votes: Number(v.vote_count) }))
    .filter((p) => typeof p.name === 'string' && p.name.trim());
  return { going, locked: null, venueSoFar: row.status === 'planning' ? venue : null, picks };
}

module.exports = { loadFlockPlan, planFlockId, PLAN_SQL, MAX_PICKS };
