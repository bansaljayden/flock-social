// The browser loads it from MapTiler directly: the terms forbid a proxy or a stored copy.

const MAP_HOST = 'https://api.maptiler.com';

// The hosted copies of Flock Paper and Flock Night.
export const STATIC_MAP_IDS = Object.freeze({
  light: '01a136f3-981e-7077-9ac7-c4ea68d3573e',
  dark: '01a136f4-31e4-7498-a863-d26e75c9bb74',
});

// The API draws a custom marker only from a public URL.
const PIN_ORIGIN = 'https://www.flockcorp.com';
export const STATIC_PIN_URLS = Object.freeze({
  light: `${PIN_ORIGIN}/map/pin-light.svg`,
  dark: `${PIN_ORIGIN}/map/pin-dark.svg`,
});

// Logical pixels; every request is @2x.
export const STATIC_MAP_BUCKETS = Object.freeze({
  strip: Object.freeze({ width: 375, height: 140, zoom: 16 }),
  sheet: Object.freeze({ width: 430, height: 220, zoom: 16 }),
  thumb: Object.freeze({ width: 88, height: 88, zoom: 15 }),
});

export const STATIC_MAP_CREDIT = '© MapTiler © OpenStreetMap contributors';

// The API answers 414 past this.
export const STATIC_MAP_MAX_URL = 8192;

// Bounded: a long session can open hundreds of venues.
const MEMO_CAP = 256;
const memo = new Map();

// Number(null) is 0, which would put a venue with no coordinates in the Gulf of Guinea.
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

// Null when there is no key, no usable coordinate, or no such size.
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
