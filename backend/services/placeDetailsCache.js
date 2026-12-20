// Why a cache alone would not have done it, and why the in-flight map below is the
// load-bearing half.

const { upstreamSignal } = require('../utils/upstream');
// Outage detection for the SHARED details path.
const { recordPlacesResult, isPlaceNotFoundAnswer } = require('../utils/placesHealth');
const { placeTimeZone } = require('../utils/venueZone');

// The union of everything any consumer of a Place Details response reads.
const PLACE_DETAILS_FIELD_MASK = [
  'id', 'displayName', 'formattedAddress', 'nationalPhoneNumber', 'websiteUri',
  'rating', 'userRatingCount', 'priceLevel', 'photos', 'currentOpeningHours',
  'types', 'location', 'googleMapsUri', 'utcOffsetMinutes', 'timeZone',
  'regularOpeningHours',
].join(',');

// routes/venueSearch.js answers a photo name Google has expired with the same place's
// CURRENT first photo (healDeadPhoto there says where the expired names come from).
const PLACE_PHOTOS_FIELD_MASK = 'id,photos';

// See the TTL argument in the header. Bounded by `currentOpeningHours.openNow`,
// which is the only field Google computes at request time.
const PLACE_DETAILS_TTL = 10 * 60 * 1000;

// Entries are small JSON objects (a few KB with photo refs), and the thing that costs
// money is dropping one, not keeping it.
const PLACE_DETAILS_CACHE_MAX = 500;
const PLACE_DETAILS_CACHE_LOW_WATER = Math.floor(PLACE_DETAILS_CACHE_MAX * 0.9);

// placeId -> { place, ts }. Only successful fetches are ever written.
const detailsCache = new Map();
// placeId -> Promise<result>. Self-draining; the worker never rejects.
const detailsInflight = new Map();
// placeId -> Promise<photos result>, for PLACE_PHOTOS_FIELD_MASK requests only.
// Self-draining the same way. It is the only place a photos-only answer lives.
const photosInflight = new Map();

// A failure is never cached (see the header), and that is right for a timeout or a 429.
const GONE_PLACE_TTL = 6 * 60 * 60 * 1000;
const GONE_PLACE_MAX = 2000;
// placeId -> ts of the NOT_FOUND answer.
const gonePlaceIds = new Map();

/**
 * Remember that Google answered this place id with "no such place" (see
 * isPlaceNotFoundAnswer in utils/placesHealth.js).
 */
function rememberGone(placeId) {
  if (typeof placeId !== 'string' || !placeId) return;
  // Delete before set, so the oldest-first eviction below drops the entry that
  // was answered longest ago rather than one refreshed just now.
  gonePlaceIds.delete(placeId);
  gonePlaceIds.set(placeId, Date.now());
  while (gonePlaceIds.size > GONE_PLACE_MAX) {
    gonePlaceIds.delete(gonePlaceIds.keys().next().value);
  }
}

/** Has Google answered NOT_FOUND for this place id within GONE_PLACE_TTL? */
function isGonePlace(placeId) {
  const ts = gonePlaceIds.get(placeId);
  if (ts === undefined) return false;
  if (Date.now() - ts >= GONE_PLACE_TTL) {
    gonePlaceIds.delete(placeId);
    return false;
  }
  return true;
}

function readFresh(placeId) {
  const entry = detailsCache.get(placeId);
  if (!entry) return null;
  if (Date.now() - entry.ts >= PLACE_DETAILS_TTL) {
    detailsCache.delete(placeId);
    return null;
  }
  return entry.place;
}

function write(placeId, place) {
  // Delete before set so a refresh moves the entry to the END of the insertion order.
  detailsCache.delete(placeId);
  detailsCache.set(placeId, { place, ts: Date.now() });
  if (detailsCache.size <= PLACE_DETAILS_CACHE_MAX) return;
  const now = Date.now();
  for (const [k, v] of detailsCache) {
    if (now - v.ts >= PLACE_DETAILS_TTL) detailsCache.delete(k);
  }
  // Evict to a low-water mark rather than to exactly the ceiling, so a full
  // cache does not pay a scan on every single insert.
  while (detailsCache.size > PLACE_DETAILS_CACHE_LOW_WATER) {
    detailsCache.delete(detailsCache.keys().next().value);
  }
}

/** Would calling fetchPlaceDetails(placeId) right now issue a NEW paid Google request? */
function willCostUpstreamCall(placeId) {
  if (detailsInflight.has(placeId)) return false;
  // A remembered NOT_FOUND is answered from memory, so it costs nothing.
  if (isGonePlace(placeId)) return false;
  return readFresh(placeId) === null;
}

/**
 * The same question for fetchPlacePhotos: would it send a NEW request to Google right
 * now?
 */
function photosLookupWillCost(placeId) {
  if (detailsInflight.has(placeId) || photosInflight.has(placeId)) return false;
  if (isGonePlace(placeId)) return false;
  return readFresh(placeId) === null;
}

// Collapsing them here would have quietly changed one of those, which is the kind of
// thing a "pure refactor" ships by accident.
async function fetchOnce(placeId, raw = fetchOnceRaw) {
  const out = await raw(placeId);
  if (out.kind !== 'unconfigured') {
    recordPlacesResult(
      out.ok === true || out.kind === 'not_found',
      out.ok || out.kind === 'not_found' ? undefined : (out.message || out.kind)
    );
  }
  return out;
}

// The full payload. What it keeps is decided here and only here: a success is
// cached and a NOT_FOUND is remembered; askPlaces below only reads Google.
async function fetchOnceRaw(placeId) {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) return { ok: false, kind: 'unconfigured', message: 'Google Places API key not configured' };

  const out = await askPlaces(placeId, {
    'X-Goog-Api-Key': apiKey,
    'X-Goog-FieldMask': PLACE_DETAILS_FIELD_MASK,
  });
  if (out.kind === 'not_found') rememberGone(placeId);
  // Cached only here, on the success path.
  if (out.ok) write(placeId, out.place);
  return out;
}

// The photo proxy's photos-only ask (see PLACE_PHOTOS_FIELD_MASK).
async function fetchPhotosOnceRaw(placeId) {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) return { ok: false, kind: 'unconfigured', message: 'Google Places API key not configured' };

  const out = await askPlaces(placeId, {
    'X-Goog-Api-Key': apiKey,
    'X-Goog-FieldMask': PLACE_PHOTOS_FIELD_MASK,
  });
  return out.ok ? { ok: true, photos: photosOf(out.place) } : out;
}

// ONE PLACE DETAILS REQUEST AND THE READING OF ITS ANSWER, for both masks. It
// writes nothing and remembers nothing; the two workers above decide that.
async function askPlaces(placeId, headers) {
  let p;
  // The HTTP status, carried out of the try so the checks below can see it.
  // Left at 0 when the fetch itself threw, which the catch already returns on.
  let httpStatus = 0;
  try {
    // ENCODED, one path segment always.
    const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
      headers,
      // no deadline meant a hung Google socket parked the request and
      // its pg pool slot for ~5 minutes. See utils/upstream.js.
      signal: upstreamSignal('places'),
    });
    httpStatus = response.status;
    p = await response.json();
  } catch (err) {
    // An upstreamSignal abort REJECTS the fetch, and a non-JSON body from a
    // proxy throws here too. Both are Google failing rather than this server.
    console.error('[PlaceDetails] upstream unreachable:', err.message);
    return { ok: false, kind: 'unreachable', message: err.message };
  }

  if (!p) return { ok: false, kind: 'unreachable', message: 'empty response body' };
  // Except NOT_FOUND, which gets its own kind, and so does an INVALID_ARGUMENT that names
  // the place id (isPlaceNotFoundAnswer says which).
  if (p.error) {
    if (isPlaceNotFoundAnswer(httpStatus, p.error)) {
      return { ok: false, kind: 'not_found', message: p.error.message || 'NOT_FOUND' };
    }
    return { ok: false, kind: 'api', message: p.error.message };
  }

  // Nothing this answers `ok` MAY BE A FAILURE, because fetchOnceRaw writes every `ok` to
  // the cache.
  if (httpStatus && (httpStatus < 200 || httpStatus >= 300)) {
    console.error(`[PlaceDetails] upstream HTTP ${httpStatus} with no error body`);
    return { ok: false, kind: 'unreachable', message: `Places HTTP ${httpStatus}` };
  }
  if (typeof p.id !== 'string' || p.id === '') {
    console.error('[PlaceDetails] upstream body carried no place id');
    return { ok: false, kind: 'unreachable', message: 'Places response carried no place id' };
  }

  return { ok: true, place: p };
}

// The `photos` list off a Places payload, always an array.
function photosOf(place) {
  return place && Array.isArray(place.photos) ? place.photos : [];
}

/**
 * The raw Places Details payload for one place id, from cache, from an existing in-flight
 * fetch, or from Google.
 */
function fetchPlaceDetails(placeId) {
  const cached = readFresh(placeId);
  if (cached) return Promise.resolve({ ok: true, place: cached });
  // Not a call, so not a health reading either: nothing is recorded.
  if (isGonePlace(placeId)) {
    return Promise.resolve({ ok: false, kind: 'not_found', message: 'NOT_FOUND (remembered)' });
  }

  let flight = detailsInflight.get(placeId);
  if (!flight) {
    flight = fetchOnce(placeId);
    detailsInflight.set(placeId, flight);
    // Drain on settle — BOTH settlements.
    const drain = () => { detailsInflight.delete(placeId); };
    flight.then(drain, drain);
  }
  return flight;
}

/**
 * One place's current `photos` list (Google's Photo objects, `name` first), for the photo
 * proxy's heal.
 */
function fetchPlacePhotos(placeId) {
  const cached = readFresh(placeId);
  if (cached) return Promise.resolve({ ok: true, photos: photosOf(cached) });
  if (isGonePlace(placeId)) {
    return Promise.resolve({ ok: false, kind: 'not_found', message: 'NOT_FOUND (remembered)' });
  }
  // A card buying the full payload right now is buying the photos too. Both
  // arms, so this can never hand the heal a rejection.
  const details = detailsInflight.get(placeId);
  if (details) {
    return details.then(
      (out) => (out.ok ? { ok: true, photos: photosOf(out.place) } : out),
      (err) => ({ ok: false, kind: 'unreachable', message: String((err && err.message) || err) }),
    );
  }

  let flight = photosInflight.get(placeId);
  if (!flight) {
    flight = fetchOnce(placeId, fetchPhotosOnceRaw);
    photosInflight.set(placeId, flight);
    // Both arms, for the reason fetchPlaceDetails gives above.
    const drain = () => { photosInflight.delete(placeId); };
    flight.then(drain, drain);
  }
  return flight;
}

/** The place's IANA zone off a fresh cached payload, or null. */
function cachedTimeZone(placeId) {
  const place = typeof placeId === 'string' && placeId ? readFresh(placeId) : null;
  return place ? placeTimeZone(place) : null;
}

module.exports = {
  willCostUpstreamCall,
  fetchPlaceDetails,
  cachedTimeZone,
  photosLookupWillCost,
  fetchPlacePhotos,
  isGonePlace,
  rememberGonePlace: rememberGone,
  PLACE_DETAILS_FIELD_MASK,
  PLACE_PHOTOS_FIELD_MASK,
  PLACE_DETAILS_TTL,
  PLACE_DETAILS_CACHE_MAX,
  PLACE_DETAILS_CACHE_LOW_WATER,
  GONE_PLACE_TTL,
  GONE_PLACE_MAX,
};

// Tests only. Production code must never clear a cache that stands in front of
// a paid API — the entries ARE the saving.
module.exports.__test = {
  reset() {
    detailsCache.clear();
    detailsInflight.clear();
    photosInflight.clear();
    gonePlaceIds.clear();
  },
  size: () => detailsCache.size,
  inflightSize: () => detailsInflight.size,
  photosInflightSize: () => photosInflight.size,
  goneSize: () => gonePlaceIds.size,
  // Backdates a remembered NOT_FOUND, so a test can walk past the TTL.
  ageGone(placeId, ms) {
    if (gonePlaceIds.has(placeId)) gonePlaceIds.set(placeId, gonePlaceIds.get(placeId) - ms);
  },
};
