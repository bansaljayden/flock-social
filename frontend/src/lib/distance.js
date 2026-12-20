const MILE_REGIONS = new Set(['US', 'GB', 'LR', 'MM']);
export const KM_PER_MILE = 1.609344;
const FEET_PER_MILE = 5280;

const regionOf = (locale) => {
  if (!locale || typeof locale !== 'string') return null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Locale === 'function') {
      const loc = new Intl.Locale(locale);
      const max = typeof loc.maximize === 'function' ? loc.maximize() : loc;
      if (max.region) return max.region.toUpperCase();
    }
  } catch { /* a tag Intl refuses: read it by hand below */ }
  const m = /^[a-z]{2,3}(?:[-_][A-Za-z]{4})?[-_]([A-Za-z]{2}|\d{3})\b/.exec(locale);
  if (m) return m[1].toUpperCase();
  return /^en\b/i.test(locale) ? 'US' : null;
};

// The device's own locale: the first language the browser or WebView
// reports, then whatever Intl resolves by default.
export const deviceLocale = () => {
  try {
    if (typeof navigator !== 'undefined') {
      const list = Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages : [navigator.language];
      if (list[0]) return list[0];
    }
  } catch { /* no navigator */ }
  try { return new Intl.DateTimeFormat().resolvedOptions().locale; } catch { return 'en-US'; }
};

export const usesMiles = (locale = deviceLocale()) => MILE_REGIONS.has(regionOf(locale) || '');

export const formatDistance = (km, { locale } = {}) => {
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) return '';
  if (usesMiles(locale === undefined ? deviceLocale() : locale)) {
    const mi = km / KM_PER_MILE;
    const tenths = Math.round(mi * 10) / 10;
    if (tenths >= 10) return `${Math.round(mi)} mi`;
    const feet = Math.max(50, Math.round((mi * FEET_PER_MILE) / 50) * 50);
    if (mi < 0.1 && feet < FEET_PER_MILE / 10) return `${feet} ft`;
    return `${Math.max(0.1, tenths).toFixed(1)} mi`;
  }
  const tenthsKm = Math.round(km * 10) / 10;
  if (tenthsKm >= 10) return `${Math.round(km)} km`;
  const metres = Math.max(10, Math.round((km * 1000) / 10) * 10);
  if (km < 1 && metres < 1000) return `${metres} m`;
  return `${Math.max(1, tenthsKm).toFixed(1)} km`;
};

// "1.3 mi away" / "400 ft away" on a phone that reads miles, "2.1 km away" /
// "400 m away" elsewhere, for where a person is: the flock chat's who-is-here
// line. Null for no position, never "0 ft away".
export const formatDistanceAway = (km, options) => {
  if (km == null || km === '') return null;
  const d = Number(km);
  if (!Number.isFinite(d) || d < 0) return null;
  const said = formatDistance(d, options);
  return said ? `${said} away` : null;
};

// The great-circle distance in kilometres between two points.
export const haversineKm = (lat1, lng1, lat2, lng2) => {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// "Torre" and "torre " are the same.
export const nameKey = (s) => (typeof s === 'string' ? s : '')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/['\u2018\u2019]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

// Nearest first, for the four rows under the Discover search box.
export const nearestFirst = (venues, origin, query = '') => {
  if (!Array.isArray(venues)) return [];
  const want = nameKey(query);
  const named = (v) => (want && v && nameKey(v.name) === want ? 0 : 1);
  const hasOrigin = !!origin && Number.isFinite(origin.lat) && Number.isFinite(origin.lng);
  const kmTo = (v) => {
    if (!hasOrigin) return 0;
    const loc = v && v.location;
    const lat = loc && loc.latitude != null ? Number(loc.latitude) : NaN;
    const lng = loc && loc.longitude != null ? Number(loc.longitude) : NaN;
    return Number.isFinite(lat) && Number.isFinite(lng) ? haversineKm(origin.lat, origin.lng, lat, lng) : Infinity;
  };
  return venues
    .map((v, i) => ({ v, i, tier: named(v), km: kmTo(v) }))
    .sort((a, b) => (a.tier - b.tier) || (a.km === b.km ? a.i - b.i : a.km - b.km))
    .map((e) => e.v);
};
