/**
 * The verified venues near a point, so a place that joined Flock is on the Discover map of the
 * people around it even when Google's short list leaves it out.
 */
const pool = require('../config/database');
const { fetchPlaceDetails, willCostUpstreamCall } = require('./placeDetailsCache');
const { allowGlobalPlacesCall, placesBudgetStatus, UNAUTH_DAILY } = require('../utils/placesBudget');
const { metresBetween } = require('../utils/searchRowDedupe');

const NEAR_KM = 25;
const MOST = 4;
// A search waits no longer than this for them. The answers still reach the shared details cache,
// so the next search has them.
const WAIT_MS = 1200;
// The website's own pages draw on the same allowance, so this stops while most of it is left.
const LEAVE_UNSPENT = Math.floor((UNAUTH_DAILY * 2) / 3);

const VERIFIED_SQL = `SELECT 1 FROM venue_profiles vp
    JOIN users u ON u.id = vp.user_id AND u.is_banned IS NOT TRUE
   WHERE vp.google_place_id = s.google_place_id AND vp.verified = true`;

const NEAR_SQL = `SELECT s.google_place_id, s.latitude, s.longitude
  FROM venue_place_spots s
 WHERE s.latitude BETWEEN $1 AND $2 AND s.longitude BETWEEN $3 AND $4
   AND s.located_at > NOW() - INTERVAL '30 days'
   AND EXISTS (${VERIFIED_SQL})`;

/** Google's answer about one listing, or null when the day's allowance is short. */
async function listing(placeId) {
  if (willCostUpstreamCall(placeId)
    && (placesBudgetStatus(null).unauthRemaining <= LEAVE_UNSPENT || !allowGlobalPlacesCall())) return null;
  return fetchPlaceDetails(placeId);
}

async function findNear(at, have) {
  const lat = NEAR_KM / 111;
  const lng = lat / Math.max(0.1, Math.cos((at.lat * Math.PI) / 180));
  const { rows } = await pool.query(NEAR_SQL, [at.lat - lat, at.lat + lat, at.lng - lng, at.lng + lng]);
  const here = { latitude: at.lat, longitude: at.lng };
  const near = rows
    .filter((r) => !have.has(r.google_place_id))
    .map((r) => ({ id: r.google_place_id, metres: metresBetween(here, r) }))
    .filter((r) => r.metres <= NEAR_KM * 1000)
    .sort((a, b) => a.metres - b.metres)
    .slice(0, MOST);
  const answers = await Promise.all(near.map((r) => listing(r.id)));
  return answers.filter((a) => a && a.ok).map((a) => a.place);
}

/**
 * Google's listings for the closest verified venues around `at` ({ lat, lng }), leaving out the
 * place ids in `have`. Never rejects.
 */
function placesOnFlockNear(at, have = new Set()) {
  const found = findNear(at, have).catch((err) => {
    console.error('[venues-on-flock] lookup failed:', err && err.message);
    return [];
  });
  return Promise.race([found, new Promise((resolve) => { setTimeout(() => resolve([]), WAIT_MS).unref(); })]);
}

const LOCATE_INTERVAL_MS = 10 * 60 * 1000;
const UNLOCATED_SQL = `SELECT s.google_place_id
  FROM (SELECT DISTINCT google_place_id FROM venue_profiles WHERE verified = true AND google_place_id IS NOT NULL) s
  LEFT JOIN venue_place_spots spot ON spot.google_place_id = s.google_place_id
 WHERE (spot.google_place_id IS NULL OR spot.located_at < NOW() - INTERVAL '25 days')
   AND EXISTS (${VERIFIED_SQL})
 ORDER BY s.google_place_id
 LIMIT $1`;

let locating = false;

/** Reads where newly verified venues are, and the rest again before Google's 30 days. Never rejects. */
async function locateVerifiedVenues({ limit = 20 } = {}) {
  if (locating || !process.env.GOOGLE_PLACES_API_KEY) return 0;
  locating = true;
  let located = 0;
  try {
    await pool.query(`DELETE FROM venue_place_spots WHERE located_at < NOW() - INTERVAL '30 days'`);
    const { rows } = await pool.query(UNLOCATED_SQL, [limit]);
    for (const { google_place_id: placeId } of rows) {
      const out = await listing(placeId);
      if (!out) break;
      // Anything but an answer about the listing is asked again on the next run.
      if (!out.ok && out.kind !== 'not_found') continue;
      const spot = (out.ok && out.place.location) || {};
      const known = Number.isFinite(spot.latitude) && Number.isFinite(spot.longitude);
      await pool.query(
        `INSERT INTO venue_place_spots (google_place_id, latitude, longitude, located_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (google_place_id) DO UPDATE
           SET latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, located_at = EXCLUDED.located_at`,
        [placeId, known ? spot.latitude : null, known ? spot.longitude : null],
      );
      if (known) located += 1;
    }
  } catch (err) {
    console.error('[venues-on-flock] locating failed:', err && err.message);
  } finally {
    locating = false;
  }
  if (located > 0) console.log(`[venues-on-flock] located ${located} verified venue(s).`);
  return located;
}

module.exports = { placesOnFlockNear, locateVerifiedVenues, LOCATE_INTERVAL_MS };
module.exports.__test = { NEAR_KM, MOST, LEAVE_UNSPENT };
