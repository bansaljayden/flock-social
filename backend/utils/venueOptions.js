'use strict';
// The places put up for a plan's vote (flock_venue_options, migration 146). A place a member votes
// for stays on the list after their vote moves on. Callers have screened the name first
// (utils/moderation.js rejectIfProfaneVenue or moderateVenueText).

// As many as the guest page lists (routes/guest.js guestTalliesWeighted), and one member's share of
// them. Past either, a vote still counts and its place is listed while somebody votes for it.
const OPTIONS_PER_PLAN = 12;
const OPTIONS_PER_MEMBER = 8;

// A place is up only while whoever put it up is in the plan and not banned, the rule the tally
// reads member votes by (routes/venues.js collectVoteRows).
const PLACES_UP = `flock_venue_options vo
  JOIN users vou ON vou.id = vo.added_by AND vou.is_banned IS NOT TRUE
  JOIN flock_members vom ON vom.flock_id = vo.flock_id AND vom.user_id = vo.added_by
   AND vom.status = 'accepted'`;

const LIST_SQL = `SELECT vo.venue_name, vo.venue_id FROM ${PLACES_UP}
  WHERE vo.flock_id = $1 ORDER BY vo.created_at, vo.id`;

async function listVenueOptions(run, flockId) {
  return (await run(LIST_SQL, [flockId])).rows;
}

// KEY SHARE makes a withdrawal of this place wait for the vote being written.
const HOLD_SQL = `SELECT vo.venue_id FROM ${PLACES_UP}
  WHERE vo.flock_id = $1 AND vo.venue_name = $2 FOR KEY SHARE OF vo`;

// The conflict arm hands a place whose owner is gone to the member voting for it now.
const PUT_UP_SQL = `INSERT INTO flock_venue_options (flock_id, venue_name, venue_id, added_by)
  SELECT $1::int, $2::text, $3::text, $4::int
   WHERE (SELECT COUNT(*) FROM ${PLACES_UP} WHERE vo.flock_id = $1::int) < ${OPTIONS_PER_PLAN}
     AND (SELECT COUNT(*) FROM ${PLACES_UP} WHERE vo.flock_id = $1::int AND vo.added_by = $4::int) < ${OPTIONS_PER_MEMBER}
  ON CONFLICT (flock_id, venue_name) DO UPDATE
    SET added_by = EXCLUDED.added_by, created_at = EXCLUDED.created_at,
        venue_id = COALESCE(EXCLUDED.venue_id, flock_venue_options.venue_id)
    WHERE NOT EXISTS (SELECT 1 FROM ${PLACES_UP} WHERE vo.id = flock_venue_options.id)`;

// Runs in the vote's own transaction, after the vote is written.
async function recordVenueOption(run, flockId, userId, venueName, placeId) {
  const held = (await run(HOLD_SQL, [flockId, venueName])).rows[0];
  if (held) {
    if (!held.venue_id && placeId) {
      await run(
        `UPDATE flock_venue_options SET venue_id = $3
          WHERE flock_id = $1 AND venue_name = $2 AND venue_id IS NULL`,
        [flockId, venueName, placeId]
      );
    }
    return;
  }
  // Only a new place waits here, so two put up at once cannot both take the last space.
  await run("SELECT pg_advisory_xact_lock(hashtext('flockoptions:' || $1::text))", [String(flockId)]);
  await run(PUT_UP_SQL, [flockId, venueName, placeId || null, userId]);
}

// The votes that keep a place are the ones the tally counts.
const WITHDRAW_SQL = `DELETE FROM flock_venue_options o
  WHERE o.id = $1
    AND NOT EXISTS (
      SELECT 1 FROM venue_votes vv
        JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
        JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id AND fm.status = 'accepted'
       WHERE vv.flock_id = o.flock_id AND vv.venue_name = o.venue_name)
    AND NOT EXISTS (
      SELECT 1 FROM guest_votes gv
        JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id
       WHERE gv.flock_id = o.flock_id AND gv.venue_name = o.venue_name
         AND COALESCE(gr.is_hidden, false) = false AND gr.status = 'in')`;

// A vote taken back takes its place off the list when the same member put it up and nobody else
// votes for it. Locked and deleted in two statements, so the delete sees a vote it waited for.
async function withdrawVenueOption(run, flockId, userId, venueName) {
  const own = (await run(
    `SELECT id FROM flock_venue_options
      WHERE flock_id = $1 AND venue_name = $2 AND added_by = $3 FOR UPDATE`,
    [flockId, venueName, userId]
  )).rows[0];
  if (own) await run(WITHDRAW_SQL, [own.id]);
}

module.exports = {
  OPTIONS_PER_PLAN,
  OPTIONS_PER_MEMBER,
  PLACES_UP,
  listVenueOptions,
  recordVenueOption,
  withdrawVenueOption,
};
