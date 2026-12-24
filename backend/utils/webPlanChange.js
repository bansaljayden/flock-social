'use strict';
// How a plan started on the website changes: by its host from the link (routes/guest.js
// POST /:token/plan), and on its own when it is on every week (services/flockSweep.js). Each of
// these runs in a transaction that already holds the plan's row; `run` is that client's query.
const { PLACES_UP } = require('./venueOptions');
const { QUIET_DAYS } = require('./webPlanWeekly');

const KNOWN_PLACE_SQL = `SELECT place_id FROM (
    SELECT vo.venue_id AS place_id FROM ${PLACES_UP} WHERE vo.flock_id = $1 AND vo.venue_name = $2
    UNION ALL SELECT venue_id FROM flocks WHERE id = $1 AND venue_name = $2
    UNION ALL SELECT NULL FROM guest_votes WHERE flock_id = $1 AND venue_name = $2
  ) known ORDER BY place_id NULLS LAST LIMIT 1`;

// An address belongs to the place it came with.
const SET_PLACE_SQL = `UPDATE flocks
    SET venue_address = CASE WHEN venue_name = $2::text THEN venue_address END,
        venue_name = $2::text,
        venue_id = $3::text
  WHERE id = $1`;

// The place the plan has goes on the list of places up, so the vote can open again with it there.
const KEEP_OLD_PLACE_SQL = `INSERT INTO flock_venue_options (flock_id, venue_name, venue_id, added_by_guest)
  SELECT f.id, f.venue_name, f.venue_id, g.id
    FROM flocks f JOIN guest_rsvps g ON g.flock_id = f.id AND g.is_host AND COALESCE(g.is_hidden, false) = false
   WHERE f.id = $1 AND f.venue_name IS NOT NULL
  ON CONFLICT (flock_id, venue_name) DO NOTHING`;

/** The one place its host put an open plan at has the host's vote. */
const voteForOwnPlace = (run, flockId) => run(
  `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name)
   SELECT f.id, g.id, f.venue_name
     FROM flocks f JOIN guest_rsvps g ON g.flock_id = f.id AND g.is_host AND COALESCE(g.is_hidden, false) = false
    WHERE f.id = $1 AND f.venue_name IS NOT NULL AND f.status = 'planning'
   ON CONFLICT (flock_id, guest_rsvp_id, venue_name) DO NOTHING`,
  [flockId]
);

/** Lock in one of the plan's own places. Resolves to false when it has no place by that name. */
async function lockPlace(run, flockId, name) {
  const place = (await run(KNOWN_PLACE_SQL, [flockId, name])).rows[0];
  if (!place) return false;
  await run(KEEP_OLD_PLACE_SQL, [flockId]);
  await run(SET_PLACE_SQL, [flockId, name, place.place_id]);
  await run(
    `UPDATE flocks SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW()
      WHERE id = $1`,
    [flockId]
  );
  return true;
}

// "Still in?" is asked of one night at one place.
async function closeStillIn(run, flockId) {
  await run('UPDATE flocks SET reconfirm_opened_at = NULL WHERE id = $1', [flockId]);
  await run('UPDATE guest_rsvps SET reconfirmed_at = NULL WHERE flock_id = $1 AND reconfirmed_at IS NOT NULL', [flockId]);
}

/** A locked plan back to the vote: at the host's one place, or at none while several are up. */
async function unlockPlace(run, flockId) {
  const plan = (await run('SELECT status FROM flocks WHERE id = $1', [flockId])).rows[0];
  if (!plan || plan.status !== 'confirmed') return;
  const own = (await run(
    `SELECT o.venue_name AS name, o.venue_id AS place_id FROM flock_venue_options o
       JOIN guest_rsvps g ON g.id = o.added_by_guest AND g.is_host AND COALESCE(g.is_hidden, false) = false
      WHERE o.flock_id = $1`,
    [flockId]
  )).rows;
  if (own.length > 0) {
    const only = own.length === 1 ? own[0] : { name: null, place_id: null };
    await run(SET_PLACE_SQL, [flockId, only.name, only.place_id]);
  }
  await run("UPDATE flocks SET status = 'planning', updated_at = NOW() WHERE id = $1", [flockId]);
  await closeStillIn(run, flockId);
}

/** Another day or hour. Answers and votes stay, and the link lasts past the new time. */
async function moveTime(run, flockId, at) {
  await run('UPDATE flocks SET event_time = $2, updated_at = NOW() WHERE id = $1', [flockId, at]);
  await closeStillIn(run, flockId);
  await run(
    `UPDATE flock_invite_links SET expires_at = GREATEST(expires_at, $2::timestamptz + INTERVAL '7 days')
      WHERE flock_id = $1 AND revoked = false`,
    [flockId, at]
  );
}

/** A weekly plan to another week's date, with the answers and votes for the one it was on cleared. */
async function toOtherWeek(run, flockId, at) {
  await moveTime(run, flockId, at.toISOString());
  await run('DELETE FROM guest_votes WHERE flock_id = $1', [flockId]);
  await voteForOwnPlace(run, flockId);
  // The host's own places are what the group votes between every week.
  await run(
    `DELETE FROM flock_venue_options o USING guest_rsvps g
      WHERE o.flock_id = $1 AND o.added_by IS NULL AND g.id = o.added_by_guest AND g.is_host IS NOT TRUE`,
    [flockId]
  );
  // Gone quiet, so off the list and out of the guest cap. A hidden row stays, because it is what
  // keeps a removed name off the plan, and so does one an open report points at.
  await run(
    `DELETE FROM guest_rsvps g
      WHERE g.flock_id = $1 AND g.is_host IS NOT TRUE AND COALESCE(g.is_hidden, false) = false
        AND g.status = 'none' AND g.updated_at < NOW() - make_interval(days => $2::int)
        AND NOT EXISTS (SELECT 1 FROM content_reports r
                         WHERE r.content_type = 'guest_rsvp' AND r.content_id = g.id
                           AND r.status IN ('open', 'under_review'))`,
    [flockId, QUIET_DAYS]
  );
  // updated_at stays: it is when they last answered. The host is in unless they said they are out.
  await run(
    `UPDATE guest_rsvps SET status = CASE WHEN is_host AND status = 'in' THEN 'in' ELSE 'none' END
      WHERE flock_id = $1 AND COALESCE(is_hidden, false) = false`,
    [flockId]
  );
}

module.exports = { voteForOwnPlace, lockPlace, unlockPlace, moveTime, toOtherWeek };
