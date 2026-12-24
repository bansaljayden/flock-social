'use strict';
// The places put up for a plan's vote (flock_venue_options, migration 146). A place a member votes
// for stays on the list after their vote moves on. Callers have screened the name first
// (utils/moderation.js rejectIfProfaneVenue or moderateVenueText).

// As many as the guest page lists (routes/guest.js guestTalliesWeighted), and one member's share of
// them. Past either, a vote still counts and its place is listed while somebody votes for it.
const OPTIONS_PER_PLAN = 12;
const OPTIONS_PER_MEMBER = 8;
// A guest on the plan's link has this many. The one who started the plan has a member's share.
const OPTIONS_PER_GUEST = 4;

// A place is up only while whoever put it up is in the plan and not banned, the rule the tally
// reads member votes by (routes/venues.js collectVoteRows). One put up by a guest on the plan's
// link is up while that guest's row is not hidden.
const PLACES_UP = `flock_venue_options vo
  JOIN LATERAL (
    SELECT 1 FROM users vou
      JOIN flock_members vom ON vom.user_id = vou.id AND vom.flock_id = vo.flock_id AND vom.status = 'accepted'
     WHERE vou.id = vo.added_by AND vou.is_banned IS NOT TRUE
    UNION ALL
    SELECT 1 FROM guest_rsvps vog
     WHERE vo.added_by IS NULL AND vog.id = vo.added_by_guest AND COALESCE(vog.is_hidden, false) = false
  ) here ON TRUE`;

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
    SET added_by = EXCLUDED.added_by, added_by_guest = NULL, created_at = EXCLUDED.created_at,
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

const NAMES_SQL = `SELECT vo.venue_name FROM ${PLACES_UP} WHERE vo.flock_id = $1
  UNION SELECT venue_name FROM venue_votes WHERE flock_id = $1
  UNION SELECT venue_name FROM guest_votes WHERE flock_id = $1
  UNION SELECT venue_name FROM flocks WHERE id = $1 AND venue_name IS NOT NULL`;

const PUT_UP_BY_GUEST_SQL = `INSERT INTO flock_venue_options (flock_id, venue_name, venue_id, added_by_guest)
  SELECT $1::int, $2::text, $4::text, g.id FROM guest_rsvps g
   WHERE g.id = $3::int
     AND (SELECT COUNT(*) FROM ${PLACES_UP} WHERE vo.flock_id = $1::int) < ${OPTIONS_PER_PLAN}
     AND (SELECT COUNT(*) FROM ${PLACES_UP} WHERE vo.flock_id = $1::int AND vo.added_by IS NULL AND vo.added_by_guest = g.id)
         < CASE WHEN g.is_host THEN ${OPTIONS_PER_MEMBER} ELSE ${OPTIONS_PER_GUEST} END
  ON CONFLICT (flock_id, venue_name) DO UPDATE
    SET added_by = NULL, added_by_guest = EXCLUDED.added_by_guest, created_at = EXCLUDED.created_at,
        venue_id = COALESCE(EXCLUDED.venue_id, flock_venue_options.venue_id)
  RETURNING id`;

// A place in a guest's own words, before their vote for it and in the same transaction. Resolves to
// the name to vote for, which is the plan's own when the place is there already, or to null when
// there is no room for another.
async function putUpGuestPlace(run, flockId, guestId, name, placeId = null) {
  await run("SELECT pg_advisory_xact_lock(hashtext('flockoptions:' || $1::text))", [String(flockId)]);
  const there = (await run(NAMES_SQL, [flockId])).rows.map((r) => r.venue_name);
  const twin = there.includes(name) ? name : there.find((known) => samePlace({ name: known }, { name }));
  if (twin) return twin;
  return (await run(PUT_UP_BY_GUEST_SQL, [flockId, name, guestId, placeId])).rows.length > 0 ? name : null;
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

// Whether two places are one: one name, else one place id, else, with an id missing, one name
// whatever its case and spacing. The app's rule (frontend/src/lib/venuePick.js samePlace).
const spelling = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();
function samePlace(a, b) {
  if (a.name === b.name) return true;
  if (a.placeId && b.placeId) return a.placeId === b.placeId;
  return spelling(a.name) === spelling(b.name);
}

// The places given, in order and each once. One given twice keeps whichever place id came with it.
function distinctPlaces(places) {
  const kept = [];
  for (const place of places) {
    const twin = kept.find((k) => samePlace(k, place));
    if (!twin) kept.push({ ...place });
    else twin.placeId = twin.placeId || place.placeId;
  }
  return kept;
}

// The places of a plan being started on the website, in the order given.
function putUpHostPlaces(run, flockId, hostGuestId, places) {
  return run(
    `INSERT INTO flock_venue_options (flock_id, venue_name, venue_id, added_by_guest)
     SELECT $1::int, p.name, p.place_id, $2::int
       FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS p(name, place_id, nth)
      ORDER BY p.nth`,
    [flockId, hostGuestId, places.map((p) => p.name), places.map((p) => p.placeId || null)]
  );
}

// Runs in the transaction that retires a guest's rows for the account they made or signed in to.
function handOverGuestPlaces(run, flockId, userId, guestIds) {
  return run(
    `UPDATE flock_venue_options SET added_by = $2, added_by_guest = NULL
      WHERE flock_id = $1 AND added_by IS NULL AND added_by_guest = ANY($3::int[])`,
    [flockId, userId, guestIds]
  );
}

module.exports = {
  OPTIONS_PER_PLAN,
  OPTIONS_PER_MEMBER,
  PLACES_UP,
  listVenueOptions,
  recordVenueOption,
  withdrawVenueOption,
  samePlace,
  distinctPlaces,
  putUpHostPlaces,
  putUpGuestPlace,
  handOverGuestPlaces,
};
