// The static map picture's URL. The browser loads it from MapTiler directly, because the
// terms forbid a proxy or a stored copy.

const MAP_HOST = 'https://api.maptiler.com';

// The hosted copies of Flock Paper and Flock Night, so a preview looks like the live map
// it stands in for.
export const STATIC_MAP_IDS = Object.freeze({
  light: '01a136f3-981e-7077-9ac7-c4ea68d3573e',
  dark: '01a136f4-31e4-7498-a863-d26e75c9bb74',
});

// The pin is Flock's own art (frontend/public/map), fetched by MapTiler from the
// production site, because the API draws a custom marker only from a public URL.
const PIN_ORIGIN = 'https://www.flockcorp.com';
export const STATIC_PIN_URLS = Object.freeze({
  light: `${PIN_ORIGIN}/map/pin-light.svg`,
  dark: `${PIN_ORIGIN}/map/pin-dark.svg`,
});

// Logical pixels; every request is @2x for a retina screen.
export const STATIC_MAP_BUCKETS = Object.freeze({
  strip: Object.freeze({ width: 375, height: 140, zoom: 16 }),
  sheet: Object.freeze({ width: 430, height: 220, zoom: 16 }),
  thumb: Object.freeze({ width: 88, height: 88, zoom: 15 }),
});

export const STATIC_MAP_CREDIT = '© MapTiler © OpenStreetMap contributors';

// The API answers 414 past this.
export const STATIC_MAP_MAX_URL = 8192;

// Bounded, because a long session in Discover can open hundreds of venues. The
// oldest entry goes first; a URL rebuilt after eviction is the same string.
const MEMO_CAP = 256;
const memo = new Map();

// Only a real number or a numeric string counts. Number(null) and Number('')
// are both 0, which would put a venue with no coordinates in the Gulf of Guinea.
const coord = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// Web Mercator stops at 85.0511 degrees, and the API cannot draw past it.
const MAX_LAT = 85.0511;

// The URL of a static map centred on one venue, or null when there is no key,
// no usable coordinate, or no such size. `dark` picks the map and the pin.
export function venueStaticMapUrl({ lat, lng, size = 'strip', dark = false } = {}) {
  const key = process.env.REACT_APP_MAPTILER_KEY;
  if (!key) return null;
  const bucket = Object.prototype.hasOwnProperty.call(STATIC_MAP_BUCKETS, size) ? STATIC_MAP_BUCKETS[size] : null;
  if (!bucket) return null;
  const la = coord(lat);
  const ln = coord(lng);
  if (la === null || ln === null) return null;
  if (Math.abs(la) > MAX_LAT || Math.abs(ln) > 180) return null;

  const theme = dark ? 'dark' : 'light';
  const at = `${ln.toFixed(5)},${la.toFixed(5)}`;
  const memoKey = `${at}|${size}|${theme}|${key}`;
  const hit = memo.get(memoKey);
  if (hit !== undefined) return hit;

  const marker = `icon:${STATIC_PIN_URLS[theme]}|anchor:bottom|scale:2|${at}`;
  const url = `${MAP_HOST}/maps/${STATIC_MAP_IDS[theme]}/static/${at},${bucket.zoom}/`
    + `${bucket.width}x${bucket.height}@2x.webp`
    + `?key=${encodeURIComponent(key)}&attribution=false&markers=${encodeURIComponent(marker)}`;
  const out = url.length <= STATIC_MAP_MAX_URL ? url : null;

  if (memo.size >= MEMO_CAP) memo.delete(memo.keys().next().value);
  memo.set(memoKey, out);
  return out;
}
