'use strict';
// How a plan started on the website changes: by its host from the link (routes/guest.js
// POST /:token/plan), and on its own when it is on every week (services/flockSweep.js). Each of
// these runs in a transaction that already holds the plan's row; `run` is that client's query.
const { PLACES_UP, putUpGuestPlace, samePlace } = require('./venueOptions');
const { QUIET_DAYS } = require('./webPlanWeekly');

const KNOWN_PLACE_SQL = `SELECT place_id FROM (
    SELECT vo.venue_id AS place_id FROM ${PLACES_UP} WHERE vo.flock_id = $1 AND vo.venue_name = $2
    UNION ALL SELECT venue_id FROM flocks WHERE id = $1 AND venue_name = $2
    UNION ALL SELECT NULL FROM guest_votes WHERE flock_id = $1 AND venue_name = $2
  ) known ORDER BY place_id NULLS LAST LIMIT 1`;

// The places the page lists: put up, voted for by somebody who is in, or the plan's own.
const PLACES_LISTED_SQL = `SELECT vo.venue_name AS name FROM ${PLACES_UP} WHERE vo.flock_id = $1
  UNION SELECT venue_name FROM flocks WHERE id = $1 AND venue_name IS NOT NULL
  UNION SELECT gv.venue_name FROM guest_votes gv
    JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id AND gr.status = 'in' AND COALESCE(gr.is_hidden, false) = false
   WHERE gv.flock_id = $1`;

// The host's among them: put up by the host, or the plan's own, but not a guest's locked in.
const HOST_PLACES_SQL = `SELECT o.venue_name AS name FROM flock_venue_options o
    JOIN guest_rsvps g ON g.id = o.added_by_guest AND g.is_host AND COALESCE(g.is_hidden, false) = false
   WHERE o.flock_id = $1 AND o.added_by IS NULL
  UNION SELECT f.venue_name FROM flocks f
   WHERE f.id = $1 AND f.venue_name IS NOT NULL
     AND (f.status = 'planning'
          OR NOT EXISTS (SELECT 1 FROM ${PLACES_UP} WHERE vo.flock_id = f.id AND vo.venue_name = f.venue_name))`;

const namesOf = async (run, sql, flockId) => (await run(sql, [flockId])).rows.map((r) => r.name);

// An address belongs to the place it came with, and "Still in?" is asked of one place.
const SET_PLACE_SQL = `UPDATE flocks
    SET venue_address = CASE WHEN venue_name = $2::text THEN venue_address END,
        reconfirm_opened_at = CASE WHEN venue_name = $2::text THEN reconfirm_opened_at END,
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

const LOCK_SQL = `UPDATE flocks
    SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW()
  WHERE id = $1`;

/** Lock in one of the plan's own places. Resolves to false when it has no place by that name. */
async function lockPlace(run, flockId, name) {
  const place = (await run(KNOWN_PLACE_SQL, [flockId, name])).rows[0];
  if (!place) return false;
  await run(KEEP_OLD_PLACE_SQL, [flockId]);
  await run(SET_PLACE_SQL, [flockId, name, place.place_id]);
  await run(LOCK_SQL, [flockId]);
  return true;
}

/** The host's one vote, whether or not the vote is still open. */
async function hostVotesFor(run, flockId, hostId, name) {
  await run('DELETE FROM guest_votes WHERE flock_id = $1 AND guest_rsvp_id = $2 AND venue_name <> $3', [flockId, hostId, name]);
  await run(
    `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name) VALUES ($1, $2, $3)
     ON CONFLICT (flock_id, guest_rsvp_id, venue_name) DO NOTHING`,
    [flockId, hostId, name]
  );
}

const TAKE_DOWN_SQL = 'DELETE FROM flock_venue_options WHERE flock_id = $1 AND venue_name = $2';

async function forgetPlace(run, flockId, name) {
  await run('DELETE FROM guest_votes WHERE flock_id = $1 AND venue_name = $2', [flockId, name]);
  await run(TAKE_DOWN_SQL, [flockId, name]);
}

/**
 * The host types where it is. The one place a host has up is changed for it, and with several up it
 * joins them. It is locked in, unless there is nothing else on the plan to vote for. Resolves to
 * false when there is no room for another.
 */
async function moveToPlace(run, flockId, hostId, name, placeId) {
  const own = await namesOf(run, HOST_PLACES_SQL, flockId);
  const listed = await namesOf(run, PLACES_LISTED_SQL, flockId);
  const old = own.length === 1 ? own[0] : null;
  const twin = listed.find((known) => known !== old && samePlace({ name: known }, { name }));
  if (twin || own.length > 1) {
    const at = twin || await putUpGuestPlace(run, flockId, hostId, name, placeId);
    if (!at) return false;
    await lockPlace(run, flockId, at);
    await hostVotesFor(run, flockId, hostId, at);
    return true;
  }
  // Another spelling of it is the same place, with its listing and its votes.
  let known = null;
  if (old && samePlace({ name: old }, { name })) {
    known = (await run(KNOWN_PLACE_SQL, [flockId, old])).rows[0].place_id;
    await run('UPDATE guest_votes SET venue_name = $3 WHERE flock_id = $1 AND venue_name = $2', [flockId, old, name]);
  }
  if (old && old !== name) await forgetPlace(run, flockId, old);
  await run(SET_PLACE_SQL, [flockId, name, placeId || known]);
  if (listed.some((n) => n !== old && n !== name)) await run(LOCK_SQL, [flockId]);
  await run('UPDATE flocks SET updated_at = NOW() WHERE id = $1', [flockId]);
  await hostVotesFor(run, flockId, hostId, name);
  return true;
}

/**
 * The host takes a place off, with the votes for it. The last one left is where the plan is.
 * Resolves to null, or to why not: 'gone' when it is not up, 'locked' when it is locked in.
 */
async function dropPlace(run, flockId, hostId, name) {
  const plan = (await run('SELECT status, venue_name FROM flocks WHERE id = $1', [flockId])).rows[0];
  const listed = await namesOf(run, PLACES_LISTED_SQL, flockId);
  if (!listed.includes(name)) return 'gone';
  if (plan.status === 'confirmed' && plan.venue_name === name) return 'locked';
  await forgetPlace(run, flockId, name);
  if (plan.venue_name === name) await run(SET_PLACE_SQL, [flockId, null, null]);
  await run('UPDATE flocks SET updated_at = NOW() WHERE id = $1', [flockId]);
  const left = listed.filter((n) => n !== name);
  if (plan.status !== 'planning' || left.length !== 1) return null;
  const last = (await run(KNOWN_PLACE_SQL, [flockId, left[0]])).rows[0];
  await run(SET_PLACE_SQL, [flockId, left[0], last && last.place_id]);
  await run(TAKE_DOWN_SQL, [flockId, left[0]]);
  await hostVotesFor(run, flockId, hostId, left[0]);
  return null;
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

module.exports = { voteForOwnPlace, lockPlace, moveToPlace, dropPlace, unlockPlace, moveTime, toOtherWeek };
