'use strict';
// Which plans are coming to a venue, as counts.
const pool = require('../config/database');
const { PLACES_UP } = require('../utils/venueOptions');

const INCOMING_PAST_HOURS = 12;   // = the tail of the routes/checkin.js window
const INCOMING_AHEAD_HOURS = 168; // = 7 days

// The statement. guest_count uses the predicate routes/flocks.js counts
// going guests with, so the venue and the app count the same people.
const INCOMING_FLOCKS_SQL = `SELECT f.id, f.event_time, f.status,
              (SELECT COUNT(*) FROM flock_members fm WHERE fm.flock_id = f.id AND fm.status = 'accepted') AS member_count,
              (SELECT COUNT(*) FROM guest_rsvps gr WHERE gr.flock_id = f.id AND gr.status = 'in' AND COALESCE(gr.is_hidden, false) = false)::int AS guest_count
       FROM flocks f
       WHERE (
               (f.venue_id = $1 AND (f.status IS NULL OR f.status IN ('planning', 'confirmed')))
               OR ((f.status IS NULL OR f.status = 'planning') AND EXISTS (
                 SELECT 1 FROM venue_votes vv
                   JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
                   JOIN flock_members vm ON vm.flock_id = vv.flock_id AND vm.user_id = vv.user_id
                     AND vm.status = 'accepted'
                  WHERE vv.flock_id = f.id AND vv.venue_id = $1))
               -- A plan started on the website has its places put up together, and its guests vote by name.
               OR (f.web_ip_hash IS NOT NULL AND f.status = 'planning' AND EXISTS (
                 SELECT 1 FROM ${PLACES_UP} WHERE vo.flock_id = f.id AND vo.venue_id = $1))
             )
         AND f.event_time IS NOT NULL
         AND f.event_time > (NOW() AT TIME ZONE 'UTC') - INTERVAL '12 hours'
         AND f.event_time < (NOW() AT TIME ZONE 'UTC') + INTERVAL '7 days'
       ORDER BY f.event_time ASC
       LIMIT 20`;

/**
 * The caller has already settled that it may know: both routes read it only for the
 * verified owner of the place.
 */
async function listIncomingFlocks(placeId) {
  const { rows } = await pool.query(INCOMING_FLOCKS_SQL, [placeId]);
  return rows;
}

/**
 * The dashboard says "A group" for 0 rather than "Party of 0"; the table routes fit a
 * party of 0 to any table.
 */
function partyOf(row) {
  const m = Number(row && row.member_count);
  const g = Number(row && row.guest_count);
  const n = (Number.isFinite(m) ? m : 0) + (Number.isFinite(g) ? g : 0);
  return n > 0 ? Math.floor(n) : 0;
}

module.exports = {
  INCOMING_PAST_HOURS,
  INCOMING_AHEAD_HOURS,
  INCOMING_FLOCKS_SQL,
  listIncomingFlocks,
  partyOf,
};
