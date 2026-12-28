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

// Negative answers are cached too, which stops made-up ids from costing a query each, so the map is
// trimmed and never cleared: a clear would let anybody throw away every real venue at once.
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

// A venue's name as the website shows it.
const shownVenueName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80).trim();

// The verified venue at a place, or null. A banned owner's is none.
async function verifiedVenueAt(placeId) {
  const { rows } = await pool.query(
    `SELECT vp.business_name, vp.category FROM venue_profiles vp
       JOIN users u ON u.id = vp.user_id AND u.is_banned IS NOT TRUE
      WHERE vp.google_place_id = $1 AND vp.verified = true
      ORDER BY vp.id DESC
      LIMIT 1`,
    [placeId],
  );
  return rows[0] ? { name: shownVenueName(rows[0].business_name), category: rows[0].category } : null;
}

function clearKnownVenueCache() {
  knownVenueCache.clear();
}

module.exports = {
  PLACE_ID_RE,
  isPlaceIdShaped,
  validPlaceId: isPlaceIdShaped,
  isKnownVenue,
  shownVenueName,
  verifiedVenueAt,
  clearKnownVenueCache,
  KNOWN_VENUE_MAX_ENTRIES,
};

module.exports.__test = { knownVenueCache, rememberKnownVenue };
