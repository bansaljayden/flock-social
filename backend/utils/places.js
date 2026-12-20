// Whether a place id is well formed and known to us. Check-in and the sockets share it.

const pool = require('../config/database');

// Google place ids; the bound keeps ids well under the VARCHAR(255) columns
// they get stored in, so an oversized id is a 400 rather than a 500.
const PLACE_ID_RE = /^[A-Za-z0-9_-]{6,128}$/;

function isPlaceIdShaped(placeId) {
  return typeof placeId === 'string' && PLACE_ID_RE.test(placeId);
}

const KNOWN_VENUE_TTL_MS = 5 * 60 * 1000;
const KNOWN_VENUE_MAX_ENTRIES = 5000;
const knownVenueCache = new Map(); // placeId -> { known, ts }

// Known means the place id is in venue_profiles, sensor_devices or ml_venues. A tag cut before its
// venue is in one of them answers 404. Checking in by hand does not use this.
async function isKnownVenue(placeId) {
  if (!isPlaceIdShaped(placeId)) return false;

  const hit = knownVenueCache.get(placeId);
  if (hit && Date.now() - hit.ts < KNOWN_VENUE_TTL_MS) return hit.known;

  let known = false;
  try {
    const { rows } = await pool.query(
      `SELECT (
         EXISTS (SELECT 1 FROM venue_profiles WHERE google_place_id = $1)
         OR EXISTS (SELECT 1 FROM sensor_devices WHERE venue_place_id = $1)
         OR EXISTS (SELECT 1 FROM ml_venues WHERE google_place_id = $1)
       ) AS known`,
      [placeId]
    );
    known = rows[0]?.known === true;
  } catch (_) {
    // Fail closed, and do not cache the failure — a transient database blip
    // must not pin a real venue to "unknown" for the next five minutes.
    return false;
  }

  rememberKnownVenue(placeId, known);
  return known;
}

// Both halves of that were wrong for a cache an unauthenticated endpoint can
// write to. NEGATIVE answers are cached too (deliberately — that is what stops
// a spray of fabricated ids from becoming a query per request), so anyone can
// push the map over the bound with shaped-but-unknown ids, and a wholesale
// clear then throws away every genuine venue at once: the next tap at every
// real venue in the country re-queries, on demand, at a moment the sprayer
// chooses. Correctness never suffered — the answer is recomputed — but it is
// the same "one caller can reset shared state for everyone" shape that
// utils/probeBudget.js and the tap cache in routes/checkin.js both call out.
function rememberKnownVenue(placeId, known) {
  const now = Date.now();
  knownVenueCache.delete(placeId);
  knownVenueCache.set(placeId, { known, ts: now });
  if (knownVenueCache.size <= KNOWN_VENUE_MAX_ENTRIES) return;

  for (const [k, v] of knownVenueCache) {
    if (now - v.ts >= KNOWN_VENUE_TTL_MS) knownVenueCache.delete(k);
  }
  for (const [k, v] of knownVenueCache) {
    if (knownVenueCache.size <= KNOWN_VENUE_MAX_ENTRIES) break;
    if (v.known !== true && k !== placeId) knownVenueCache.delete(k);
  }
  // Still over only if the cache is genuinely full of real venues. Oldest
  // written first at that point, which is the ordinary LRU case.
  while (knownVenueCache.size > KNOWN_VENUE_MAX_ENTRIES) {
    knownVenueCache.delete(knownVenueCache.keys().next().value);
  }
}

function clearKnownVenueCache() {
  knownVenueCache.clear();
}

module.exports = {
  PLACE_ID_RE,
  isPlaceIdShaped,
  // routes/checkin.js calls its copy `validPlaceId`; same function, so the
  // adopting diff can be a one-line require with no call-site churn.
  validPlaceId: isPlaceIdShaped,
  isKnownVenue,
  clearKnownVenueCache,
  KNOWN_VENUE_TTL_MS,
  KNOWN_VENUE_MAX_ENTRIES,
};

// Exposed for backend/__tests__/checkinFlow.test.js only.
module.exports.__test = { knownVenueCache, rememberKnownVenue };
