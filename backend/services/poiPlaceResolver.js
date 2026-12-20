const { upstreamSignal } = require('../utils/upstream');
const { isPlaceIdShaped } = require('../utils/places');
const { recordPlacesResult } = require('../utils/placesHealth');

const POI_FIELD_MASK = 'places.id';
const POI_BOX_METERS = 150;
const POI_NAME_MAX = 120;

const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 60 * 60 * 1000;
const POI_CACHE_MAX = 5000;
const POI_CACHE_LOW_WATER = 4500;

const METERS_PER_DEGREE = 111320;

const poiCache = new Map(); // key -> { placeId: string|null, ts, ttl }
const inflight = new Map(); // key -> Promise<descriptor>

// The name as the tile carries it, folded the way /search folds a query
// (NFKC, whitespace runs collapsed, trimmed). Null when it is not a usable name.
function normalizePoiName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!name || name.length > POI_NAME_MAX) return null;
  return name;
}

// Four decimals is about 11 m: two taps on the same glyph share an entry, and
// two different places a street apart do not.
function poiKey(name, lat, lng) {
  return `poi:${name.toLowerCase()}|${lat.toFixed(4)},${lng.toFixed(4)}`;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// A rectangle about `meters` on each side of the point, for locationRestriction.
function boxAround(lat, lng, meters = POI_BOX_METERS) {
  const dLat = meters / METERS_PER_DEGREE;
  const dLng = meters / (METERS_PER_DEGREE * Math.cos((clamp(lat, -85, 85) * Math.PI) / 180));
  return {
    low: { latitude: clamp(lat - dLat, -90, 90), longitude: clamp(lng - dLng, -180, 180) },
    high: { latitude: clamp(lat + dLat, -90, 90), longitude: clamp(lng + dLng, -180, 180) },
  };
}

function readCache(key, now = Date.now()) {
  const entry = poiCache.get(key);
  if (!entry) return null;
  if (now - entry.ts > entry.ttl) {
    poiCache.delete(key);
    return null;
  }
  return entry;
}

function writeCache(key, placeId, now = Date.now()) {
  poiCache.delete(key);
  poiCache.set(key, { placeId, ts: now, ttl: placeId ? FOUND_TTL_MS : NOT_FOUND_TTL_MS });
  if (poiCache.size > POI_CACHE_MAX) {
    for (const [k, v] of poiCache) {
      if (now - v.ts > v.ttl) poiCache.delete(k);
    }
    while (poiCache.size > POI_CACHE_LOW_WATER) {
      poiCache.delete(poiCache.keys().next().value);
    }
  }
}

// The one Google call. Never rejects: resolves to a descriptor, so a coalesced
// waiter can never be handed a throw, and only a real answer is cached.
async function askGoogle({ name, lat, lng, apiKey, fetchImpl }) {
  try {
    const response = await fetchImpl('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': POI_FIELD_MASK,
      },
      body: JSON.stringify({
        textQuery: name,
        pageSize: 1,
        locationRestriction: { rectangle: boxAround(lat, lng) },
      }),
      signal: upstreamSignal('places'),
    });
    const httpStatus = response.status;
    const data = await response.json();
    if (data && data.error) {
      console.error('Places POI lookup error:', data.error.status, data.error.message);
      recordPlacesResult(false, `error body ${data.error.status || ''}`.trim());
      return { status: 502 };
    }
    if (httpStatus < 200 || httpStatus >= 300) {
      console.error('Places POI lookup HTTP', httpStatus, 'with no error body');
      recordPlacesResult(false, `HTTP ${httpStatus}`);
      return { status: 502 };
    }
    if (!data || typeof data !== 'object' || (data.places !== undefined && !Array.isArray(data.places))) {
      console.error('Places POI lookup returned a body with no usable places list');
      recordPlacesResult(false, 'malformed body');
      return { status: 502 };
    }
    recordPlacesResult(true);
    const id = data.places && data.places[0] && data.places[0].id;
    // `places` absent is Google's "nothing here". An id that is not shaped
    // like one is treated the same way rather than handed to the client.
    if (!id || !isPlaceIdShaped(id)) return { status: 404 };
    return { status: 200, placeId: id };
  } catch (err) {
    // A timeout is reported apart from the rest, as /search does, because Google
    // has already received (and metered) a request that timed out here.
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error('Places POI lookup upstream failure:', err && err.name, err && err.message);
    return { status: timedOut ? 504 : 502 };
  }
}

/** The place id for a glyph tapped on the map. */
async function lookupPoiPlace({ name, lat, lng, apiKey, charge, fetchImpl = fetch }) {
  const key = poiKey(name, lat, lng);
  const hit = readCache(key);
  if (hit) return hit.placeId ? { status: 200, placeId: hit.placeId } : { status: 404 };
  let flight = inflight.get(key);
  if (!flight) {
    if (!charge()) return { status: 429, refused: true };
    flight = askGoogle({ name, lat, lng, apiKey, fetchImpl }).then((out) => {
      if (out.status === 200) writeCache(key, out.placeId);
      else if (out.status === 404) writeCache(key, null);
      return out;
    });
    inflight.set(key, flight);
    flight.then(() => inflight.delete(key));
  }
  return flight;
}

module.exports = {
  POI_FIELD_MASK,
  POI_BOX_METERS,
  POI_NAME_MAX,
  normalizePoiName,
  poiKey,
  boxAround,
  lookupPoiPlace,
  __test: {
    FOUND_TTL_MS,
    NOT_FOUND_TTL_MS,
    POI_CACHE_MAX,
    POI_CACHE_LOW_WATER,
    readCache,
    writeCache,
    cacheSize: () => poiCache.size,
    clear: () => { poiCache.clear(); inflight.clear(); },
  },
};
