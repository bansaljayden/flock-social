// The plan (Pro Package 100) meters 100 NEW venue admissions a calendar month, and
// 100,000 Venue Filter results a calendar month (THE RESULT BUDGET below).

// collectWeekly.js, addDemandVenues.js and discoverBestTime.js, required below, load it
// only as their own commands too, and read no key when loaded.
if (require.main === module && !process.argv.includes('--offline')) {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
}

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { CITIES, bestTimeDayToJsDay, sleep: realSleep, withCorpusWriteLock } = require('./config');
const {
  bestTimeSlotToLocal, venueCalendar, requireSlotIndex,
  HOUR_AXIS_VENUE_LOCAL, WEEKLY_SLOT_INDEX,
} = require('./collectWeekly');
const { requireVenueIdIndex } = require('./discoverBestTime');
const {
  PA_CITIES, MAX_KM, kmBetween, nearestMarket, nearestPaCity,
} = require('./addDemandVenues');
// The holdout list itself, not a copy: a city added to it is refused here too.
const { HOLDOUT_CITIES } = require('./train/export_training_data');
const { classifyHttpFailure, fetchJsonWithTimeout, NETWORK_ERR_RE } = require('./bestTimeService');
const { labelFor, describeError, describeDbError, safeText } = require('./logSafe');
const besttime = require('../../services/besttimeAccount');

if (!process.env.DATABASE_URL && process.env.PGHOST) {
  const host = process.env.PGHOST;
  const port = process.env.PGPORT || 5432;
  const user = process.env.PGUSER || 'postgres';
  const pass = process.env.PGPASSWORD || '';
  const db = process.env.PGDATABASE || 'railway';
  process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
}

const TAG = '[ML:Harvest]';
const FILTER_URL = 'https://besttime.app/api/v1/venues/filter';
const FILTER_PATH = '/api/v1/venues/filter';
const KEY_PATH_PREFIX = '/api/v1/keys/';

const FORBIDDEN_FILTER_PARAMS = ['live', 'live_refresh', 'live_limit', 'now', 'venue_name', 'venue_address'];

const BT_DAYS = [0, 1, 2, 3, 4, 5, 6]; // BestTime's Monday = 0 .. Sunday = 6
const BT_DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const DEFAULT_RESULT_CAP = 500;
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_TILE_KM = 20;
const DEFAULT_MAX_REQUESTS = 4000;
// The key that stands in for BESTTIME_API_KEY.
const OFFLINE_KEY = 'offline-no-key';
// Coordinates are sent with three decimals, the most the filter accepts, so
// tiles live on a grid of thousandths of a degree and their edges are exact.
const MIN_TILE_SPAN = 2; // thousandths of a degree, about 200 m
const START_INTERVAL_MS = 4000;
const REQUEST_TIMEOUT_MS = 60000;
const RETRY_WAITS_MS = [5000, 30000, 60000, 120000];
const THROTTLE_WAIT_MS = 60000;
const HARVEST_STATUS = 'harvested';
const KM_PER_DEG_LAT = 111.32;

// The circle discoverVenues.js searches (locationBias radius 20,000 m), so the corpus's
// own footprint.
const DEFAULT_RADIUS_KM = 20;

// THE RESULT BUDGET (see the header): the month's allowance, and the share of
// it one run may spend unless told otherwise.
const MONTHLY_RESULT_ALLOWANCE = 100000;
const DEFAULT_RESULT_BUDGET = 60000;

// The cities a run refuses by name, and why (EVERY TRAINING CITY).
const REFUSED_CITIES = Object.freeze({
  ...Object.fromEntries(HOLDOUT_CITIES.map((c) => [c, `${c} is a holdout city (train/export_training_data.js `
    + 'HOLDOUT_CITIES): its rows are the test set a retrain is scored on, and the harvest leaves them alone.'])),
  beijing: 'beijing is not harvested: Google has no usable data in mainland China, so no venue there has a '
    + 'Google place id the app could serve it under.',
});

// Every city's centroid and timezone. PA_CITIES wins for philly and lehigh, so
// a PA run asks what it always asked even if the two tables ever drift apart.
const CENTROIDS = Object.freeze({ ...CITIES, ...PA_CITIES });

// --city=all: every CITIES key but the refused ones, in config.js order.
const ALL_CITIES = Object.freeze(Object.keys(CITIES).filter((c) => !REFUSED_CITIES[c]));

// Two listings of one venue: closer than this, with names that normalise to nearly the
// same string.
const NEAR_DUP_METERS = 40;

// The axis proof (see the header).
const AXIS_MIN_OVERLAP = 24;
const AXIS_MIN_VENUES = 20;
const AXIS_MIN_WITHIN5 = 0.9;
const AXIS_MIN_VENUE_SHARE = 0.75;
// A --new-only commit writes nothing known, so the one question its gate asks is the hour
// origin of the NEW venues' curves.
const AXIS_NEW_ONLY_MIN_VENUE_SHARE = 0.9;
const AXIS_DAY_TIE_MAE = 1;
const AXIS_DAY_CONTRAST_MIN = 3;
const AXIS_NEW_ONLY_MIN_R_MARGIN = 0.05;
// The rotations printed, in hours on the 168-hour week. Six is the origin
// error the proof exists for, 24 a weekday mislabelled by one.
const AXIS_SHOWN_SHIFTS = [0, 1, -1, 2, -2, 3, -3, 6, -6, 12, -12, 24, -24];
const WEEK_HOURS = 168;

// BestTime broad venue types -> the model's thirteen categories.
const RESTAURANT_TYPES = [
  'RESTAURANT', 'FOOD_AND_DRINK', 'AMERICAN_RESTAURANT', 'ASIAN_RESTAURANT', 'BBQ_RESTAURANT',
  'BREAKFAST_RESTAURANT', 'CHICKEN_RESTAURANT', 'CHINESE_RESTAURANT', 'FRENCH_RESTAURANT',
  'INDIAN_RESTAURANT', 'ITALIAN_RESTAURANT', 'JAPANESE_RESTAURANT', 'MEDITERANEAN_RESTAURANT',
  'MEXICAN_RESTAURANT', 'PIZZA_RESTAURANT', 'RAMEN_RESTAURANT', 'SANDWICH_RESTAURANT',
  'SEAFOOD_RESTAURANT', 'STEAK_RESTAURANT', 'SUSHI_RESTAURANT', 'THAI_RESTAURANT',
  'VEGETERIAN_RESTAURANT', // sic: BestTime's spelling, as its catalog lists it
];
const TYPE_TO_CATEGORY = Object.freeze({
  ...Object.fromEntries(RESTAURANT_TYPES.map((t) => [t, 'restaurant'])),
  FAST_FOOD: 'fast_food',
  BURGER_RESTAURANT: 'fast_food',
  BAR: 'bar',
  CLUBS: 'nightclub',
  BREWERY: 'brewery',
  CAFE: 'cafe',
  COFFEE: 'cafe',
  TEA: 'cafe',
  BAKERY: 'dessert',
  DESSERT: 'dessert',
  FITNESS: 'gym',
  SHOPPING_CENTER: 'mall',
  MUSEUM: 'museum',
  MOVIE_THEATER: 'movie_theater',
  MOVIES: 'movie_theater',
  PARK: 'park',
  AMUSEMENT_PARK: 'entertainment',
  CASINO: 'entertainment',
});

function refusal(message) {
  const err = new Error(message);
  err.admissionRefused = true;
  err.abort = true;
  return err;
}

// Throws unless (url, method) is one of the two requests this script may make.
function assertAllowedRequest(url, method) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw refusal('REFUSED: a request to an unparseable URL.');
  }
  const verb = String(method || 'GET').toUpperCase();
  if (u.protocol !== 'https:' || u.hostname !== 'besttime.app') {
    throw refusal(`REFUSED: this harvest makes no request outside besttime.app (${u.hostname}).`);
  }
  if (verb !== 'GET') {
    throw refusal(`REFUSED: ${verb} ${u.pathname}. Every BestTime call that can admit a venue is a POST; this harvest only reads.`);
  }
  if (u.pathname === FILTER_PATH) {
    for (const p of FORBIDDEN_FILTER_PARAMS) {
      if (u.searchParams.has(p)) throw refusal(`REFUSED: the venue filter with "${p}", which calls or refreshes live data.`);
    }
    return;
  }
  if (u.pathname.startsWith(KEY_PATH_PREFIX) && u.pathname.length > KEY_PATH_PREFIX.length) return;
  throw refusal(`REFUSED: GET ${u.pathname}. This harvest calls the venue filter and the key status endpoint, nothing else.`);
}

// Every fetch made while fn runs goes through the guard, including any a
// helper makes on the harvest's behalf. Restored afterwards.
async function withAdmissionGuard(fn) {
  const inner = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input && input.url;
    const method = init.method || (input && typeof input === 'object' && input.method) || 'GET';
    try {
      assertAllowedRequest(url, method);
    } catch (err) {
      return Promise.reject(err);
    }
    return inner(input, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = inner;
  }
}

function intArg(argv, name, fallback, { min = 1, max = Infinity } = {}) {
  const arg = argv.find((a) => a.startsWith(`--${name}=`));
  if (!arg) return { value: fallback };
  const raw = arg.slice(name.length + 3);
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    return { error: `--${name} must be an integer from ${min} to ${max === Infinity ? 'up' : max}, got "${raw}".` };
  }
  return { value: Number(raw) };
}

function parseCities(argv) {
  const cityArg = argv.find((a) => a.startsWith('--city='));
  if (!cityArg) return { cities: Object.keys(PA_CITIES) };
  const names = [...new Set(cityArg.slice('--city='.length).split(',').map((s) => s.trim()).filter(Boolean))];
  if (names.includes('all')) {
    return names.length === 1 ? { cities: [...ALL_CITIES] } : { error: '--city=all stands alone; name cities, or all.' };
  }
  const refused = names.find((c) => REFUSED_CITIES[c]);
  if (refused) return { error: `--city=${refused} refused: ${REFUSED_CITIES[refused]}` };
  const unknownCity = names.find((c) => !CENTROIDS[c]);
  if (names.length === 0 || unknownCity) {
    return { error: `--city takes scripts/ml/config.js CITIES keys, comma separated, or all${unknownCity ? `; got "${unknownCity}"` : ''}.` };
  }
  return { cities: names };
}

function parseArgs(argv) {
  const known = ['--commit', '--all-types', '--no-place-id', '--new-only', '--day-share-over-voters', '--offline'];
  const valued = ['--city=', '--days=', '--tile-km=', '--page-size=', '--result-cap=', '--max-requests=', '--radius-km=',
    '--result-budget=', '--cache-dir=', '--expect-misses='];
  for (const a of argv.slice(2)) {
    if (!known.includes(a) && !valued.some((p) => a.startsWith(p))) {
      return { error: `Unknown argument "${a}".` };
    }
  }
  const parsedCities = parseCities(argv);
  if (parsedCities.error) return { error: parsedCities.error };
  const { cities } = parsedCities;
  const daysArg = argv.find((a) => a.startsWith('--days='));
  let days = BT_DAYS;
  if (daysArg) {
    const parts = daysArg.slice('--days='.length).split(',').map((s) => s.trim());
    if (parts.length === 0 || parts.some((p) => !/^[0-6]$/.test(p))) {
      return { error: '--days takes BestTime day numbers, 0 (Monday) to 6 (Sunday), comma separated.' };
    }
    days = [...new Set(parts.map(Number))].sort((a, b) => a - b);
  }
  const tileKm = intArg(argv, 'tile-km', DEFAULT_TILE_KM, { min: 1, max: 160 });
  const resultCap = intArg(argv, 'result-cap', DEFAULT_RESULT_CAP, { min: 2, max: 10000 });
  const pageSize = intArg(argv, 'page-size', DEFAULT_PAGE_SIZE, { min: 1, max: 10000 });
  const maxRequests = intArg(argv, 'max-requests', DEFAULT_MAX_REQUESTS, { min: 1 });
  // Past MAX_KM the market rule places nothing, so a wider circle only spends
  // requests on venues that are skipped.
  const radiusKm = intArg(argv, 'radius-km', DEFAULT_RADIUS_KM, { min: 1, max: MAX_KM });
  const resultBudget = intArg(argv, 'result-budget', DEFAULT_RESULT_BUDGET, { min: 1, max: MONTHLY_RESULT_ALLOWANCE });
  for (const r of [tileKm, resultCap, pageSize, maxRequests, radiusKm, resultBudget]) if (r.error) return { error: r.error };
  if (pageSize.value > resultCap.value) {
    return { error: `--page-size (${pageSize.value}) cannot exceed --result-cap (${resultCap.value}).` };
  }
  if (pageSize.value > resultBudget.value) {
    return { error: `--result-budget (${resultBudget.value}) is smaller than one page (--page-size=${pageSize.value}).` };
  }
  const cacheArg = argv.find((a) => a.startsWith('--cache-dir='));
  if (cacheArg !== undefined && !cacheArg.slice('--cache-dir='.length).trim()) {
    return { error: '--cache-dir takes a directory path (see THE CACHE).' };
  }
  if (argv.includes('--day-share-over-voters') && !argv.includes('--new-only')) {
    return { error: '--day-share-over-voters changes the --new-only rule only; pass --new-only with it.' };
  }
  // OFFLINE (beside THE CACHE).
  const offline = argv.includes('--offline');
  const expectMisses = intArg(argv, 'expect-misses', null, { min: 0 });
  if (expectMisses.error) return { error: expectMisses.error };
  if (offline && cacheArg === undefined) {
    return { error: '--offline answers every question from --cache-dir; pass --cache-dir=<dir> with it.' };
  }
  if (expectMisses.value !== null && !offline) {
    return { error: '--expect-misses counts the questions an --offline run finds no answer for; pass --offline with it.' };
  }
  if (offline && argv.includes('--commit') && expectMisses.value === null) {
    return {
      error: 'an --offline --commit needs --expect-misses=<n>: a question the cache lacks becomes an empty box, '
        + 'which is only true of a 404, so the number of misses must be the number of 404s the run that filled '
        + 'the cache recorded.',
    };
  }
  return {
    cacheDir: cacheArg ? path.resolve(cacheArg.slice('--cache-dir='.length).trim()) : null,
    offline,
    expectMisses: expectMisses.value,
    commit: argv.includes('--commit'),
    allTypes: argv.includes('--all-types'),
    askPlaceId: !argv.includes('--no-place-id'),
    newOnly: argv.includes('--new-only'),
    dayOverVoters: argv.includes('--day-share-over-voters'),
    cities,
    days,
    tileKm: tileKm.value,
    radiusKm: radiusKm.value,
    resultCap: resultCap.value,
    pageSize: pageSize.value,
    maxRequests: maxRequests.value,
    resultBudget: resultBudget.value,
  };
}

// A tile is { s, w, n, e } in integer thousandths of a degree.
const kmPerDegLng = (lat) => KM_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

// The distance from a city's centroid to the nearest point of the box.
function kmToTile(tile, key, centroids = CENTROIDS) {
  const c = centroids[key];
  const lat = Math.min(Math.max(c.lat, tile.s / 1000), tile.n / 1000);
  const lon = Math.min(Math.max(c.lon, tile.w / 1000), tile.e / 1000);
  return kmBetween(c.lat, c.lon, lat, lon);
}

// True when any point of the box is within radiusKm of a centroid of `cities`.
function tileIntersects(tile, cities, radiusKm = DEFAULT_RADIUS_KM, centroids = CENTROIDS) {
  return cities.some((key) => kmToTile(tile, key, centroids) <= radiusKm);
}

// One grid for each set of cities whose centroids lie within MAX_KM of one
// another (see EVERY TRAINING CITY), in the order the cities were asked for.
function gridGroups(cities, centroids = CENTROIDS) {
  const groups = [];
  for (const key of cities) {
    const c = centroids[key];
    const near = groups.filter((g) => g.some((k) => kmBetween(c.lat, c.lon, centroids[k].lat, centroids[k].lon) <= MAX_KM));
    const merged = [...near.flat(), key];
    for (const g of near) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  return groups.map((g) => cities.filter((k) => g.includes(k)))
    .sort((a, b) => cities.indexOf(a[0]) - cities.indexOf(b[0]));
}

// Pure, so a run's size can be read off it without a request; the run prints that sizing
// before its first one.
function planTiles(cities, tileKm, radiusKm = DEFAULT_RADIUS_KM, centroids = CENTROIDS) {
  const out = [];
  for (const area of gridGroups(cities, centroids)) {
    for (const tile of buildTiles(area, tileKm, radiusKm, centroids)) {
      let city = area[0];
      for (const key of area) if (kmToTile(tile, key, centroids) < kmToTile(tile, city, centroids)) city = key;
      out.push({ city, area, tile });
    }
  }
  return cities.flatMap((key) => out.filter((p) => p.city === key));
}

function buildTiles(cities, tileKm, radiusKm = DEFAULT_RADIUS_KM, centroids = CENTROIDS) {
  let s = Infinity; let n = -Infinity; let w = Infinity; let e = -Infinity;
  for (const key of cities) {
    const c = centroids[key];
    const dLat = radiusKm / KM_PER_DEG_LAT;
    const dLng = radiusKm / kmPerDegLng(c.lat);
    s = Math.min(s, Math.floor((c.lat - dLat) * 1000));
    n = Math.max(n, Math.ceil((c.lat + dLat) * 1000));
    w = Math.min(w, Math.floor((c.lon - dLng) * 1000));
    e = Math.max(e, Math.ceil((c.lon + dLng) * 1000));
  }
  const midLat = (s + n) / 2000;
  const latStep = Math.max(MIN_TILE_SPAN, Math.round((tileKm / KM_PER_DEG_LAT) * 1000));
  const lngStep = Math.max(MIN_TILE_SPAN, Math.round((tileKm / kmPerDegLng(midLat)) * 1000));
  const tiles = [];
  for (let ts = s; ts < n; ts += latStep) {
    for (let tw = w; tw < e; tw += lngStep) {
      const tile = { s: ts, w: tw, n: Math.min(ts + latStep, n), e: Math.min(tw + lngStep, e) };
      if (tileIntersects(tile, cities, radiusKm, centroids)) tiles.push(tile);
    }
  }
  return tiles;
}

// Four quarters (or two halves when one side is already at the minimum), or
// null when neither side can be halved again.
function splitTile(tile) {
  const canLat = tile.n - tile.s >= 2 * MIN_TILE_SPAN;
  const canLng = tile.e - tile.w >= 2 * MIN_TILE_SPAN;
  if (!canLat && !canLng) return null;
  const midLat = Math.floor((tile.s + tile.n) / 2);
  const midLng = Math.floor((tile.w + tile.e) / 2);
  const lats = canLat ? [[tile.s, midLat], [midLat, tile.n]] : [[tile.s, tile.n]];
  const lngs = canLng ? [[tile.w, midLng], [midLng, tile.e]] : [[tile.w, tile.e]];
  const out = [];
  for (const [ts, tn] of lats) for (const [tw, te] of lngs) out.push({ s: ts, w: tw, n: tn, e: te });
  return out;
}

const fmt = (t) => (t / 1000).toFixed(3);
const tileLabel = (t) => `${fmt(t.s)},${fmt(t.w)} to ${fmt(t.n)},${fmt(t.e)}`;

// One venue from a filter answer, read defensively.

// A Google place id, as opposed to nothing, a pseudo id this corpus once minted
// (`bt_...`), a BestTime venue id, or any other token of a plausible length.
const GOOGLE_PLACE_ID_RE = /^(?:ChIJ|GhIJ)[A-Za-z0-9_-]{16,251}$/;
function isRealGooglePlaceId(id) {
  return typeof id === 'string' && GOOGLE_PLACE_ID_RE.test(id);
}

const PLACE_ID_FIELDS = ['venue_place_id', 'place_id', 'google_place_id', 'venue_google_place_id'];

function readHours(raw) {
  if (!Array.isArray(raw) || raw.length !== 24) return null;
  return raw.map((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null));
}

function readFilterVenue(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const venueId = typeof raw.venue_id === 'string' && raw.venue_id.trim() ? raw.venue_id.trim() : null;
  if (!venueId) return null;
  const rawPlaceId = PLACE_ID_FIELDS.map((f) => raw[f]).find((v) => typeof v === 'string' && v.trim()) || null;
  const dayInt = Number.isInteger(raw.day_int) ? raw.day_int
    : (raw.day_info && Number.isInteger(raw.day_info.day_int) ? raw.day_info.day_int : null);
  const rating = Number(raw.rating);
  const reviews = Number(raw.reviews);
  return {
    venueId,
    name: typeof raw.venue_name === 'string' ? raw.venue_name : '',
    address: typeof raw.venue_address === 'string' ? raw.venue_address : '',
    lat: Number(raw.venue_lat),
    lng: Number(raw.venue_lng ?? raw.venue_lon),
    type: typeof raw.venue_type === 'string' ? raw.venue_type.toUpperCase() : null,
    dayInt,
    // The curve is day_raw_whole, AND ITS INDEX 0 IS 6 AM.
    hours: readHours(raw.day_raw_whole),
    curveField: readHours(raw.day_raw_whole) ? 'day_raw_whole' : null,
    hoursAlt: readHours(raw.day_raw_whole) ? readHours(raw.day_raw) : null,
    rawPlaceId: rawPlaceId ? rawPlaceId.trim() : null,
    placeId: rawPlaceId && isRealGooglePlaceId(rawPlaceId.trim()) ? rawPlaceId.trim() : null,
    rating: Number.isFinite(rating) && rating > 0 && rating <= 5 ? rating : null,
    reviews: Number.isInteger(reviews) && reviews > 0 ? reviews : null,
  };
}

// (BestTime day, 24 slots) for each day -> [{ dayOfWeek, hour, busyness }],
// venue-local, first occurrence of a cell kept. Same loop as collectWeekly's.
function weekCells(days) {
  const cells = [];
  const seen = new Set();
  for (const [btDay, hours] of days) {
    const jsDayOfWeek = bestTimeDayToJsDay(btDay);
    for (let slot = 0; slot < hours.length && slot < 24; slot++) {
      const busyness = hours[slot];
      if (busyness == null) continue;
      const local = bestTimeSlotToLocal(slot, jsDayOfWeek);
      const cell = `${local.dayOfWeek}:${local.hour}`;
      if (seen.has(cell)) continue;
      seen.add(cell);
      cells.push({ dayOfWeek: local.dayOfWeek, hour: local.hour, busyness: Math.max(0, Math.min(100, busyness)) });
    }
  }
  return cells;
}

// The axis proof and the peak-hour histogram (see the header).

// Cells -> a 168-slot week indexed day_of_week * 24 + hour, -1 where absent.
function weekCurve(cells) {
  const curve = new Int16Array(WEEK_HOURS).fill(-1);
  for (const c of cells) curve[c.dayOfWeek * 24 + c.hour] = c.busyness;
  return curve;
}

// Rotation k (0..167) -> hours, signed, in -83..84.
const signedShift = (k) => (k > WEEK_HOURS / 2 ? k - WEEK_HOURS : k);

// Every one of the week's 168 cells held.
const wholeWeek = (week) => week.length === WEEK_HOURS && week.every((v) => v >= 0);

// null when no such rotation shares a cell (a week held on one day only cannot tell days
// apart either).
function dayContrast(stored) {
  let least = Infinity;
  for (let d = 24; d < WEEK_HOURS; d += 24) {
    let n = 0;
    let abs = 0;
    for (let i = 0; i < WEEK_HOURS; i++) {
      const a = stored[i];
      const b = stored[(i + d) % WEEK_HOURS];
      if (a < 0 || b < 0) continue;
      n++;
      abs += Math.abs(a - b);
    }
    if (n > 0) least = Math.min(least, abs / n);
  }
  return least === Infinity ? null : least;
}

// pairs: [{ planned, stored }], both weekCurve()s.
function axisProof(pairs) {
  const pooled = Array.from({ length: WEEK_HOURS }, () => ({
    pairs: 0, abs: 0, exact: 0, within5: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0,
  }));
  const venueBest = new Array(WEEK_HOURS).fill(0);
  let venues = 0;
  let tied = 0;
  let hourAligned = 0;
  let dayInformative = 0;
  let dayAligned = 0;
  let thin = 0;
  let flat = 0;
  for (const { planned, stored } of pairs) {
    let overlap = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < WEEK_HOURS; i++) {
      if (stored[i] < 0) continue;
      lo = Math.min(lo, stored[i]);
      hi = Math.max(hi, stored[i]);
      if (planned[i] >= 0) overlap++;
    }
    if (overlap < AXIS_MIN_OVERLAP) { thin++; continue; }
    if (hi === lo) { flat++; continue; }
    venues++;
    let bestMae = Infinity;
    let bestAt = [];
    let mae0 = null;
    for (let k = 0; k < WEEK_HOURS; k++) {
      const p = pooled[k];
      let n = 0;
      let abs = 0;
      for (let i = 0; i < WEEK_HOURS; i++) {
        const y = stored[i];
        if (y < 0) continue;
        const x = planned[(i + k) % WEEK_HOURS];
        if (x < 0) continue;
        const d = Math.abs(x - y);
        n++;
        abs += d;
        p.pairs++;
        p.abs += d;
        if (d === 0) p.exact++;
        if (d <= 5) p.within5++;
        p.sx += x; p.sy += y; p.sxx += x * x; p.syy += y * y; p.sxy += x * y;
      }
      if (n === 0) continue;
      const mae = abs / n;
      if (k === 0) mae0 = mae;
      if (mae < bestMae - 1e-9) { bestMae = mae; bestAt = [k]; } else if (Math.abs(mae - bestMae) <= 1e-9) bestAt.push(k);
    }
    // A venue whose minimum is shared by two rotations votes for neither.
    if (bestAt.length === 1) venueBest[bestAt[0]]++; else tied++;
    // The hour and the day (see AXIS_NEW_ONLY_MIN_VENUE_SHARE).
    const wholeDays = bestAt.length > 0 && bestAt.every((k) => k % 24 === 0);
    if (wholeDays) hourAligned++;
    const contrast = wholeWeek(planned) && wholeWeek(stored) ? dayContrast(stored) : null;
    if (contrast !== null && contrast >= AXIS_DAY_CONTRAST_MIN - 1e-9) {
      dayInformative++;
      if (wholeDays && mae0 !== null && mae0 - bestMae <= AXIS_DAY_TIE_MAE + 1e-9) dayAligned++;
    }
  }
  const table = pooled.map((p, k) => {
    const cov = p.pairs * p.sxy - p.sx * p.sy;
    const den = Math.sqrt((p.pairs * p.sxx - p.sx * p.sx) * (p.pairs * p.syy - p.sy * p.sy));
    return {
      shift: signedShift(k),
      pairs: p.pairs,
      mae: p.pairs ? p.abs / p.pairs : null,
      exact: p.pairs ? p.exact / p.pairs : null,
      within5: p.pairs ? p.within5 / p.pairs : null,
      r: den > 0 ? cov / den : null,
      venuesBestHere: venueBest[k],
    };
  });
  let best = null;
  for (const row of table) if (row.mae !== null && (best === null || row.mae < best.mae)) best = row;
  return {
    venues, tied, hourAligned, dayInformative, dayAligned, thin, flat, table, bestShift: best ? best.shift : null,
  };
}

const AXIS_RULE_WITHIN5 = 'the within-five rule, because this commit would refresh known venues\' rows';
const AXIS_RULE_NEW_ONLY = 'the --new-only hour-origin rule, because nothing known is written and only the new venues\' '
  + 'hour origin is in question (within five points is reported, not required)';

const AXIS_RULE_DAY_OVER_VOTERS = ', with the day share taken over the venues that could vote (--day-share-over-voters)';

function axisVerdict(proof, { newOnly = false, dayOverVoters = false } = {}) {
  if (dayOverVoters && !newOnly) {
    return { pass: false, reason: '--day-share-over-voters applies to the --new-only rule only', rule: AXIS_RULE_WITHIN5 };
  }
  const rule = newOnly ? AXIS_RULE_NEW_ONLY + (dayOverVoters ? AXIS_RULE_DAY_OVER_VOTERS : '') : AXIS_RULE_WITHIN5;
  const refuse = (reason) => ({ pass: false, reason, rule });
  const at0 = proof.table.find((r) => r.shift === 0);
  if (proof.venues < AXIS_MIN_VENUES) {
    return refuse(`only ${proof.venues} known venues could be compared (at least ${AXIS_MIN_VENUES} are needed to prove the axis)`);
  }
  if (proof.bestShift !== 0) {
    return refuse(`the curves agree best with the stored rows at a rotation of ${proof.bestShift > 0 ? '+' : ''}${proof.bestShift} hours, not 0`);
  }
  const share = at0.venuesBestHere / proof.venues;
  if (newOnly) {
    if (![proof.hourAligned, proof.dayInformative, proof.dayAligned].every((x) => typeof x === 'number')) {
      return refuse('the proof did not count venues by hour and by day');
    }
    const needed = `(at least ${pct(AXIS_NEW_ONLY_MIN_VENUE_SHARE)} needed)`;
    const byHour = proof.hourAligned / proof.venues;
    const hourFit = `${proof.hourAligned} of ${proof.venues} venues (${pct(byHour)}) fit best at rotation 0 or a whole `
      + `number of days from it (${at0.venuesBestHere} at 0 itself)`;
    if (byHour < AXIS_NEW_ONLY_MIN_VENUE_SHARE) return refuse(`by hour, only ${hourFit} ${needed}`);
    const daysApart = `whole weeks on both sides whose days differ by at least ${AXIS_DAY_CONTRAST_MIN} points`;
    if (proof.dayInformative < AXIS_MIN_VENUES) {
      return refuse(`only ${proof.dayInformative} compared venues hold ${daysApart} `
        + `(at least ${AXIS_MIN_VENUES} are needed to prove the day)`);
    }
    // Over every compared venue: one that cannot vote counts against the day, so
    // non-voters and voters a day off share one allowance.
    const dayOver = dayOverVoters ? proof.dayInformative : proof.venues;
    const byDay = proof.dayAligned / dayOver;
    const dayFit = dayOverVoters
      ? `${proof.dayAligned} of the ${proof.dayInformative} venues that could vote (${pct(byDay)}; ${proof.venues} `
        + `compared) hold ${daysApart} and fit rotation 0 within ${AXIS_DAY_TIE_MAE} point of their best whole-day rotation`
      : `${proof.dayAligned} of ${proof.venues} venues (${pct(byDay)}) hold ${daysApart} and fit rotation 0 `
        + `within ${AXIS_DAY_TIE_MAE} point of their best whole-day rotation (${proof.dayInformative} could vote)`;
    if (byDay < AXIS_NEW_ONLY_MIN_VENUE_SHARE) return refuse(`by day, only ${dayFit} ${needed}`);
    const fit = `by hour, ${hourFit}; by day, ${dayFit}`;
    if (typeof at0.r !== 'number') return refuse('rotation 0 has no correlation to judge');
    let next = null;
    for (const row of proof.table) {
      if (row.shift !== 0 && typeof row.r === 'number' && (next === null || row.r > next.r)) next = row;
    }
    const sign = (k) => `${k > 0 ? '+' : ''}${k}`;
    if (next !== null && at0.r - next.r < AXIS_NEW_ONLY_MIN_R_MARGIN - 1e-9) {
      return refuse(`r ${at0.r.toFixed(3)} is only ${(at0.r - next.r).toFixed(3)} above rotation ${sign(next.shift)}'s `
        + `(${next.r.toFixed(3)}); at least ${AXIS_NEW_ONLY_MIN_R_MARGIN} needed`);
    }
    return {
      pass: true,
      rule,
      reason: `best rotation 0; ${fit}; r ${at0.r.toFixed(3)} is `
        + (next === null ? 'the only one' : `${(at0.r - next.r).toFixed(3)} above the next rotation's (${sign(next.shift)}, ${next.r.toFixed(3)})`)
        + `; ${pct(at0.within5)} of cells within five points`,
    };
  }
  if (at0.within5 < AXIS_MIN_WITHIN5) {
    return refuse(`at rotation 0 only ${pct(at0.within5)} of cells are within five points (at least ${pct(AXIS_MIN_WITHIN5)} needed)`);
  }
  if (share < AXIS_MIN_VENUE_SHARE) {
    return refuse(`only ${pct(share)} of compared venues agree best at rotation 0 (at least ${pct(AXIS_MIN_VENUE_SHARE)} needed)`);
  }
  return {
    pass: true,
    rule,
    reason: `best rotation 0; at 0, ${pct(at0.within5)} of cells within five points and ${pct(share)} of ${proof.venues} venues agree best`,
  };
}

const pct = (x) => (x === null || x === undefined ? 'n/a' : `${(100 * x).toFixed(1)}%`);

function formatAxisTable(proof) {
  const lines = ['  shift   pairs    MAE   exact  within5      r   venues best here'];
  const shown = new Set(AXIS_SHOWN_SHIFTS);
  if (proof.bestShift !== null) shown.add(proof.bestShift);
  const rows = proof.table.filter((r) => shown.has(r.shift))
    .sort((a, b) => Math.abs(a.shift) - Math.abs(b.shift) || b.shift - a.shift);
  for (const r of rows) {
    lines.push(`  ${(r.shift > 0 ? `+${r.shift}` : String(r.shift)).padStart(5)}  ${String(r.pairs).padStart(6)}  `
      + `${r.mae === null ? '   n/a' : r.mae.toFixed(2).padStart(5)}  ${pct(r.exact).padStart(6)}  ${pct(r.within5).padStart(7)}  `
      + `${r.r === null ? '   n/a' : r.r.toFixed(3).padStart(6)}  ${String(r.venuesBestHere).padStart(6)}`
      + `${r.shift === proof.bestShift ? '   <- best' : ''}`);
  }
  return lines;
}

// Category -> Int32Array(24): venues whose week-averaged busiest venue-local
// hour is that hour. A venue whose curve is zero everywhere has no peak.
function peakHourHistogram(plan) {
  const byCategory = new Map();
  for (const item of plan) {
    const category = item.category || (item.row && item.row.venue_category) || 'unknown';
    const sum = new Float64Array(24);
    const cnt = new Int32Array(24);
    for (const c of item.cells || []) { sum[c.hour] += c.busyness; cnt[c.hour]++; }
    let peak = -1;
    let peakValue = 0;
    for (let h = 0; h < 24; h++) {
      if (cnt[h] === 0) continue;
      const mean = sum[h] / cnt[h];
      if (mean > peakValue) { peakValue = mean; peak = h; }
    }
    if (peak < 0) continue;
    if (!byCategory.has(category)) byCategory.set(category, new Int32Array(24));
    byCategory.get(category)[peak]++;
  }
  return byCategory;
}

function formatPeakHistogram(byCategory) {
  const entries = [...byCategory.entries()]
    .map(([category, h]) => ({ category, h, n: h.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.n - a.n || a.category.localeCompare(b.category));
  const width = Math.max(3, ...entries.flatMap((e) => [...e.h].map((x) => String(x).length + 1)));
  const lines = [`  ${'category'.padEnd(14)}${'n'.padStart(6)}  mode `
    + Array.from({ length: 24 }, (_, h) => String(h).padStart(width)).join('')];
  for (const e of entries) {
    let mode = 0;
    for (let h = 1; h < 24; h++) if (e.h[h] > e.h[mode]) mode = h;
    lines.push(`  ${e.category.padEnd(14)}${String(e.n).padStart(6)}  ${String(mode).padStart(2, '0')}h  `
      + [...e.h].map((x) => String(x).padStart(width)).join(''));
  }
  return lines;
}

// Near-duplicate names (identity rule 4).
const NAME_STOPWORDS = new Set(['the', 'and', 'of', 'at', 'a', 'an', 'llc', 'inc', 'co', 'philadelphia', 'philly', 'pa']);

// Removed as whole words, a multi-word name only as the whole phrase ("Buenos Aires",
// never a lone "Aires").
const CITY_NAME_FORMS = Object.freeze({
  nyc: ['New York', 'NY'],
  mexico: ['CDMX'],
  delhi: ['New Delhi'],
  seoul: ['서울'],
  dubai: ['دبي'],
});
const CITY_KEYS_THAT_ARE_WORDS = new Set(['la']);
const cityPhraseCache = new Map();

// Marks stay because they are letters' parts outside Latin: a Thai vowel or tone mark, a
// Devanagari vowel sign.
function nameTokens(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').normalize('NFKC').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

function cityPhrases(cityKey) {
  if (!cityKey) return [];
  if (!cityPhraseCache.has(cityKey)) {
    const forms = [...(CITY_NAME_FORMS[cityKey] || [])];
    if (CITIES[cityKey] && CITIES[cityKey].name) forms.push(CITIES[cityKey].name);
    if (!CITY_KEYS_THAT_ARE_WORDS.has(cityKey)) forms.push(cityKey);
    const phrases = forms.map(nameTokens).filter((p) => p.length > 0);
    // Longest first, so "New York City" goes before "New York" can split it.
    cityPhraseCache.set(cityKey, phrases.sort((p, q) => q.length - p.length));
  }
  return cityPhraseCache.get(cityKey);
}

function withoutPhrases(tokens, phrases) {
  let out = tokens;
  for (const phrase of phrases) {
    const kept = [];
    for (let i = 0; i < out.length;) {
      if (i + phrase.length <= out.length && phrase.every((t, j) => out[i + j] === t)) { i += phrase.length; continue; }
      kept.push(out[i]);
      i++;
    }
    out = kept;
  }
  return out;
}

// `cityKey` is the CITIES key of the city the venue was placed in; without it
// only the PA words above are removed. `full` keeps every word.
function nameKey(name, cityKey = null, { full = false } = {}) {
  const tokens = nameTokens(name);
  if (full) return tokens.join('');
  return withoutPhrases(tokens, cityPhrases(cityKey)).filter((t) => !NAME_STOPWORDS.has(t)).join('');
}

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    out.set(b, (out.get(b) || 0) + 1);
  }
  return out;
}

// "Cafe" and "Cafe Lift" are not similar: four letters is a word, not a name.
function namesSimilar(a, b, cityKey = null) {
  const x = nameKey(a, cityKey);
  const y = nameKey(b, cityKey);
  if (x && x === y) return true;
  if (!x || !y) {
    // A name that is nothing but those words ("The London", "Philly"): only
    // the same whole name is the same name.
    const fx = nameKey(a, null, { full: true });
    return fx !== '' && fx === nameKey(b, null, { full: true });
  }
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 5 && short.length * 2 >= long.length && long.includes(short)) return true;
  const bx = bigrams(x);
  const by = bigrams(y);
  let shared = 0;
  for (const [g, n] of bx) shared += Math.min(n, by.get(g) || 0);
  const total = (x.length - 1) + (y.length - 1);
  return total > 0 && (2 * shared) / total >= 0.75;
}

// Grid searches (the twin rule and identity rule 4 here, the 2 km rule in
// train/importFilterCache.js).
const EARTH_KM = 6371;
function cellsWithin(lat, km, cellDeg) {
  const latDeg = ((km / EARTH_KM) * 180) / Math.PI;
  const poleward = (Math.min(90, Math.abs(lat) + latDeg) * Math.PI) / 180;
  const s = Math.sin(km / (2 * EARTH_KM)) / Math.cos(poleward);
  const lngDeg = s >= 1 ? 180 : (2 * Math.asin(s) * 180) / Math.PI;
  return { lat: Math.floor(latDeg / cellDeg) + 1, lng: Math.floor(lngDeg / cellDeg) + 1 };
}
// A longitude cell index on a circle of `around` cells, from -around/2.
const wrapCell = (cell, around) => ((((cell + around / 2) % around) + around) % around) - around / 2;
// The longitude cells within `reach` of `cell`, wrapped, each once.
function lngCellsAround(cell, reach, around) {
  const out = [];
  const n = Math.min(2 * reach + 1, around);
  for (let k = 0; k < n; k++) out.push(wrapCell(cell - reach + k, around));
  return out;
}
const NEAR_DUP_CELL_DEG = 0.001;
const NEAR_DUP_LNG_CELLS = 360000;
const nearDupLngCell = (lng) => wrapCell(Math.floor(lng * 1000), NEAR_DUP_LNG_CELLS);

// Rows by a ~110 m grid, so a lookup reads nine cells instead of the market
// (more toward the poles: GRID SEARCHES).
function nearIndex(rows) {
  const grid = new Map();
  for (const r of rows) {
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const key = `${Math.floor(lat * 1000)}_${nearDupLngCell(lng)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push({ row: r, lat, lng });
  }
  return (lat, lng) => {
    const out = [];
    const gx = Math.floor(lat * 1000);
    const reach = cellsWithin(lat, NEAR_DUP_METERS / 1000, NEAR_DUP_CELL_DEG);
    const lngCells = lngCellsAround(nearDupLngCell(lng), reach.lng, NEAR_DUP_LNG_CELLS);
    for (let dx = -reach.lat; dx <= reach.lat; dx++) {
      for (const gy of lngCells) {
        for (const c of grid.get(`${gx + dx}_${gy}`) || []) {
          const m = kmBetween(lat, lng, c.lat, c.lng) * 1000;
          if (m <= NEAR_DUP_METERS) out.push({ row: c.row, meters: m });
        }
      }
    }
    return out.sort((p, q) => p.meters - q.meters);
  };
}

function abortError(message, extra = null) {
  const err = new Error(message);
  err.abort = true;
  if (extra) Object.assign(err, extra);
  return err;
}

// Not an abort: the run keeps every week already whole and writes it.
function budgetStop(message) {
  const err = new Error(message);
  err.budgetStop = true;
  return err;
}

function makePacer(sleep, intervalMs) {
  let last = -Infinity;
  return async () => {
    const wait = last + intervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}

function buildFilterUrl(key, q, opts) {
  const params = new URLSearchParams({
    api_key_private: key,
    lat_min: fmt(q.tile.s),
    lng_min: fmt(q.tile.w),
    lat_max: fmt(q.tile.n),
    lng_max: fmt(q.tile.e),
    day_int: String(q.day),
    foot_traffic: 'day',
    // BestTime's own generated filter links spell booleans True/False.
    own_venues_only: 'False',
    limit: String(opts.pageSize),
    page: String(q.page),
  });
  if (!opts.allTypes) params.set('types', Object.keys(TYPE_TO_CATEGORY).join(','));
  if (opts.askPlaceId) params.set('place_id', 'True');
  return `${FILTER_URL}?${params}`;
}

// Every answer the filter gives, so a run that is refused or aborted after it fetched
// does not have to buy those results again.
function cacheKeyUrl(url) {
  const u = new URL(url);
  u.searchParams.delete('api_key_private');
  u.searchParams.delete('api_key_public');
  return u.toString();
}

const cacheFileName = (keyless) => `${crypto.createHash('sha256').update(keyless).digest('hex')}.json`;
const cacheFile = (dir, keyless) => path.join(dir, cacheFileName(keyless));

// The whole entry, { url, fetchedAt, data }, or null when the file is absent,
// unreadable or answers another question.
function readCacheEntry(dir, keyless) {
  let entry;
  try {
    entry = JSON.parse(fs.readFileSync(cacheFile(dir, keyless), 'utf8'));
  } catch {
    return null; // absent, or cut short by a crash mid-write: asked again
  }
  return entry && entry.url === keyless && entry.data && typeof entry.data === 'object' ? entry : null;
}

// OFFLINE: every fetch made while fn runs is refused before it can leave.
async function withNoNetwork(fn) {
  const inner = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(refusal('REFUSED: an --offline run makes no request; every answer comes from --cache-dir.'));
  try {
    return await fn();
  } finally {
    globalThis.fetch = inner;
  }
}

function writeCache(ctx, keyless, data) {
  let text = JSON.stringify({ url: keyless, fetchedAt: new Date().toISOString(), data });
  for (const secret of ctx.secrets) text = text.split(secret).join('[withheld]');
  const file = cacheFile(ctx.opts.cacheDir, keyless);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    ctx.stats.cacheWrites++;
  } catch (err) {
    // A cache that cannot be written costs the next run, not this one.
    const code = besttime.errorCode(err);
    if (ctx.stats.cacheWriteFailures++ === 0) {
      console.warn(`${TAG} WARNING: could not write to --cache-dir (${code}); the run goes on uncached.`);
    }
    try { fs.unlinkSync(tmp); } catch { /* never written */ }
  }
}

// What a filter answer says: { venues, total, credits }, or an abort.
function readFilterAnswer(data) {
  if (!data || typeof data !== 'object') throw abortError('the venue filter answered without a JSON object.');
  if (!Array.isArray(data.venues)) {
    const msg = typeof data.message === 'string' ? data.message : '';
    if (/no venues?|not found|none found/i.test(msg)) return { venues: [], total: 0, credits: null };
    // What the answer meant, never its text: status and message both came
    // back from BestTime and can echo the request, key included (logSafe.js).
    throw abortError(`the venue filter answered without a venue list (${labelFor(msg)}).`);
  }
  const total = Number.isInteger(data.venues_n) ? data.venues_n : null;
  const credits = typeof data.credits_charged === 'number' && Number.isFinite(data.credits_charged) ? data.credits_charged : null;
  return { venues: data.venues, total, credits };
}

// What the result budget has spent: the results counted from answers, and a
// page held for every request that may have been billed without one.
const budgetUsed = (s) => s.venuesReturned + s.resultsReserved;

const NEVER_SENT_RE = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/;
const CONNECT_ONLY_RE = /ENETUNREACH|EHOSTUNREACH|ENETDOWN|EHOSTDOWN/;
function neverSent(err, code) {
  const said = `${code} ${String((err && err.message) || '')}`;
  if (NEVER_SENT_RE.test(said)) return true;
  const cause = (err && err.cause) || {};
  return CONNECT_ONLY_RE.test(`${said} ${cause.code || ''}`) && cause.syscall === 'connect';
}

function reservePage(ctx) {
  ctx.stats.resultsReserved += ctx.opts.pageSize;
  return `${ctx.opts.pageSize} results reserved against the budget (${ctx.stats.resultsReserved} in all)`;
}

// Retries what BestTime asks to be retried, throws an abort for everything else.
async function requestPage(ctx, q) {
  const url = buildFilterUrl(ctx.key, q, ctx.opts);
  assertAllowedRequest(url, 'GET');
  const keyless = ctx.opts.cacheDir ? cacheKeyUrl(url) : null;
  if (keyless) {
    const entry = readCacheEntry(ctx.opts.cacheDir, keyless);
    if (entry) {
      const answer = readFilterAnswer(entry.data);
      ctx.stats.cachedPages++;
      if (ctx.city) ctx.city.cachedPages++;
      if (ctx.onCacheHit) ctx.onCacheHit(keyless, entry);
      if (ctx.opts.offline) checkOfflineCurves(ctx, keyless, answer.venues);
      return { ...answer, cached: true };
    }
  }
  if (ctx.opts.offline) {
    // OFFLINE (beside THE CACHE): an empty box, as a 404 is, counted apart,
    // and never a request.
    ctx.stats.cacheMisses++;
    if (ctx.city) ctx.city.cacheMisses++;
    return { venues: [], total: 0, credits: null, cached: true, miss: true };
  }
  for (let attempt = 0; ; attempt++) {
    // Asked again before every retry, with the pages earlier attempts may have been
    // billed for already held.
    const used = budgetUsed(ctx.stats);
    if (used + ctx.opts.pageSize > ctx.opts.resultBudget) {
      throw budgetStop(`the next page could take the run past --result-budget=${ctx.opts.resultBudget} `
        + `(${used} results used: ${ctx.stats.venuesReturned} counted from answers, ${ctx.stats.resultsReserved} reserved).`);
    }
    if (ctx.stats.requests >= ctx.opts.maxRequests) {
      throw abortError(`REFUSED: the request ceiling (--max-requests=${ctx.opts.maxRequests}) was reached. `
        + 'Raise it on purpose, or narrow the run with --city= or --days=.');
    }
    await ctx.pace();
    ctx.stats.requests++;
    if (ctx.city) ctx.city.requests++;
    let response;
    let data;
    try {
      ({ response, data } = await fetchJsonWithTimeout(url, { method: 'GET', redirect: 'manual' }, REQUEST_TIMEOUT_MS));
    } catch (err) {
      if (err && err.admissionRefused) throw err;
      const code = besttime.errorCode(err);
      if (!NETWORK_ERR_RE.test(String((err && err.message) || '')) && !(err instanceof SyntaxError)
        && !(err && err.notJson)) {
        throw abortError(`the venue filter request failed (${code}).`);
      }
      // Tested, never printed: the message can carry the URL.
      const held = neverSent(err, code) ? 'never sent, nothing reserved' : reservePage(ctx);
      if (attempt >= RETRY_WAITS_MS.length) throw abortError(`the venue filter kept failing (${code}); stopping.`);
      console.warn(`  network error (${code}); ${held}; retry ${attempt + 1}/${RETRY_WAITS_MS.length} in ${RETRY_WAITS_MS[attempt] / 1000}s`);
      await ctx.sleep(RETRY_WAITS_MS[attempt]);
      continue;
    }
    if (!response.ok) {
      const status = response.status;
      if (status >= 300 && status < 400) {
        throw abortError(`HTTP ${status} from the venue filter: a redirect, which is not followed. The admission guard approved only the address asked for.`);
      }
      if (status === 404) {
        // Documented as "resource not found".
        ctx.stats.notFound++;
        return { venues: [], total: 0, credits: null };
      }
      const err = classifyHttpFailure(status, 'venue filter');
      if (err && err.fatal) {
        throw abortError(`HTTP ${status} from the venue filter: the key or the account was refused. Nothing further can succeed.`);
      }
      if (err && err.transient) {
        // A 5xx came from a server that had the request and may have served
        // and billed it before failing; a 429 is BestTime declining to serve it.
        const held = status >= 500 ? reservePage(ctx) : 'throttled, nothing reserved';
        if (attempt >= RETRY_WAITS_MS.length) throw abortError(`HTTP ${status} from the venue filter after ${attempt + 1} tries; BestTime is not letting us in.`);
        const wait = status === 429 || status === 503 ? THROTTLE_WAIT_MS : RETRY_WAITS_MS[attempt];
        console.warn(`  HTTP ${status}; ${held}; retry ${attempt + 1}/${RETRY_WAITS_MS.length} in ${wait / 1000}s`);
        await ctx.sleep(wait);
        continue;
      }
      throw abortError(`HTTP ${status} from the venue filter: BestTime rejected the request parameters. `
        + 'The place_id flag and the types list are the two not yet confirmed against a live answer: '
        + '--no-place-id drops the first (refresh only, no new venues), --all-types the second.');
    }
    const answer = readFilterAnswer(data);
    if (keyless) writeCache(ctx, keyless, data);
    return { ...answer, cached: false };
  }
}

function checkOfflineCurves(ctx, keyless, records) {
  records.forEach((raw, record) => {
    const dayInt = raw && typeof raw === 'object' ? raw.day_int : undefined;
    const curve = raw && typeof raw === 'object' ? raw.day_raw_whole : undefined;
    if (!Array.isArray(curve) || curve.length !== 24) {
      ctx.stats.invalidCurveShapes++;
      if (ctx.onInvalidCurve) ctx.onInvalidCurve({ keyless, record, dayInt, slot: null, value: curve });
      return;
    }
    curve.forEach((value, slot) => {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100) return;
      ctx.stats.invalidCurveValues++;
      if (ctx.onInvalidCurve) ctx.onInvalidCurve({ keyless, record, dayInt, slot, value });
    });
  });
}

function noteOtherDays(ctx, day, records) {
  let n = 0;
  for (const raw of records) {
    const v = readFilterVenue(raw);
    if (v && v.dayInt !== null && v.dayInt !== day) n++;
  }
  if (n === 0) return;
  ctx.stats.otherDay += n;
  ctx.otherDays.set(day, (ctx.otherDays.get(day) || 0) + n);
}

// Pages one box for one day, up to the cap.
async function fetchTile(ctx, tile, day) {
  const splittable = splitTile(tile) !== null;
  const venues = [];
  let saturated = false;
  let pages = 0;
  // OFFLINE: the largest venues_n any page of this box declared, and whether
  // the page that ended it was a question with no answer (see below).
  let declared = null;
  let endedOnMiss = false;
  let page = 0;
  for (; ; page++) {
    const res = await requestPage(ctx, { tile, day, page });
    noteOtherDays(ctx, day, res.venues);
    pages++;
    const n = res.venues.length;
    if (ctx.opts.offline && res.total !== null && (declared === null || res.total > declared)) declared = res.total;
    endedOnMiss = res.miss === true;
    if (res.cached) {
      // Bought by an earlier run: not billed now, and not this run's budget.
      ctx.stats.cachedResults += n;
      if (ctx.city) ctx.city.cachedResults += n;
    } else {
      ctx.stats.venuesReturned += n;
      if (res.credits !== null) ctx.stats.creditsReported += res.credits;
      // BestTime bills about one query credit per ten venues returned.
      ctx.stats.creditsEstimated += Math.max(1, Math.ceil(n / 10));
      if (ctx.city) {
        ctx.city.results += n;
        ctx.city.credits += Math.max(1, Math.ceil(n / 10));
      }
    }
    venues.push(...res.venues);
    // venues_n is documented as "the total number of found venues", and the
    // documentation's own example has it equal to the page.
    const total = res.total !== null && res.total > n ? res.total : null;
    if (venues.length >= ctx.opts.resultCap || (splittable && total !== null && total >= ctx.opts.resultCap)) {
      saturated = true;
      break;
    }
    if (n < ctx.opts.pageSize) break;
    if (total !== null && venues.length >= total) break;
  }
  // Paging ended under the cap, on a short page, a question with no answer, or a page
  // that reached its own total.
  if (ctx.opts.offline && !saturated && declared !== null && declared > venues.length) {
    ctx.stats.shortOfTotal++;
    if (ctx.onShortOfTotal) {
      ctx.onShortOfTotal({ tile, day, page, collected: venues.length, total: declared, miss: endedOnMiss });
    }
  }
  return { venues, saturated, pages };
}

// One weekday across the tiles.
async function harvestDay(ctx, tiles, day, onLeaf = null) {
  const queue = tiles.slice();
  const leaves = [];
  const byVenue = new Map();
  let mismatched = 0;
  let unverifiable = 0;
  while (queue.length > 0) {
    const tile = queue.shift();
    const res = await fetchTile(ctx, tile, day);
    const own = new Map();
    for (const raw of res.venues) {
      const v = readFilterVenue(raw);
      if (!v) { ctx.stats.malformed++; continue; }
      if (v.dayInt === null) { unverifiable++; tallyDay(ctx, day, 0, 1); continue; }
      if (v.dayInt !== day) { mismatched++; continue; }
      tallyDay(ctx, day, 1, 0);
      if (!own.has(v.venueId)) own.set(v.venueId, v);
      if (!byVenue.has(v.venueId)) byVenue.set(v.venueId, v);
    }
    if (res.saturated) {
      const kids = splitTile(tile);
      const area = ctx.area || ctx.opts.cities;
      // ctx.centroids: the per-run override (see Tiles), CENTROIDS when unset.
      const inside = kids ? kids.filter((k) => tileIntersects(k, area, ctx.opts.radiusKm, ctx.centroids || CENTROIDS)) : null;
      if (inside) {
        ctx.stats.splits++;
        if (!ctx.quiet) console.log(`  ${BT_DAY_NAMES[day]}  ${tileLabel(tile)}  reached the ${ctx.opts.resultCap} cap, split into ${inside.length}`);
        queue.unshift(...inside);
        continue;
      }
      ctx.stats.truncatedTiles++;
      console.warn(`  ${BT_DAY_NAMES[day]}  ${tileLabel(tile)}  reached the cap at the minimum tile size; some venues here are missing`);
    } else if (!ctx.quiet) {
      // ctx.quiet: a caller replaying hundreds of cities keeps the counts and
      // drops the line per box.
      console.log(`  ${BT_DAY_NAMES[day]}  ${tileLabel(tile)}  ${res.venues.length} venues (${res.pages} page${res.pages === 1 ? '' : 's'})`);
    }
    leaves.push(tile);
    if (onLeaf) await onLeaf(tile, own);
  }
  // A record for another day is the filter ignoring day_int, and writing it
  // would file one weekday's curve under another. Refuse the whole day.
  if (mismatched > 0) {
    throw abortError(`BestTime answered ${mismatched} venues for a different day than ${BT_DAY_NAMES[day]} (day_int=${day}). `
      + 'The day parameter is not being honoured; nothing from this run is written.', { dayCheck: true });
  }
  if (unverifiable > 0) ctx.stats.unverifiable += unverifiable;
  return { leaves, byVenue };
}

// One market-day's records, every box and leaf of the city in progress for
// one weekday: those that named the day asked for, and those that named none.
function tallyDay(ctx, day, verified, unverifiable) {
  if (!ctx.dayTally) ctx.dayTally = new Map();
  const t = ctx.dayTally.get(day) || { verified: 0, unverifiable: 0 };
  t.verified += verified;
  t.unverifiable += unverifiable;
  ctx.dayTally.set(day, t);
}

// Judged when a city's boxes are all asked (or the budget stops it), then cleared for the
// next city.
function checkMarketDays(ctx, city) {
  if (ctx.stats.otherDay > 0) {
    const asked = [...ctx.otherDays.entries()].sort((a, b) => a[0] - b[0])
      .map(([day, n]) => `${n} when ${BT_DAY_NAMES[day]} was asked`).join(', ');
    throw abortError(`BestTime answered ${ctx.stats.otherDay} venues for a different day than the one asked (${asked}). `
      + 'The day parameter is not being honoured; nothing from this run is written.', { dayCheck: true });
  }
  const tally = ctx.dayTally || new Map();
  ctx.dayTally = new Map();
  for (const [day, t] of [...tally.entries()].sort((a, b) => a[0] - b[0])) {
    if (t.unverifiable > 0 && t.verified === 0) {
      throw abortError(`none of the ${t.unverifiable} venues for ${BT_DAY_NAMES[day]} in ${city} said which day they are for; `
        + 'nothing is written.', { dayCheck: true });
    }
  }
}

// The run's venues, one answer per (venue, day): the first to arrive, as the
// day-by-day order kept the first box's.
function mergeDay(ctx, venues, day, answers) {
  for (const v of answers.values()) {
    let merged = venues.get(v.venueId);
    if (!merged) {
      merged = { ...v, days: new Map(), altDays: new Map(), answered: new Set() };
      delete merged.hours;
      delete merged.hoursAlt;
      delete merged.curveField;
      delete merged.dayInt;
      venues.set(v.venueId, merged);
    }
    if (merged.answered.has(day)) continue;
    merged.answered.add(day);
    if (!merged.placeId && v.placeId) merged.placeId = v.placeId;
    if (!merged.rawPlaceId && v.rawPlaceId) merged.rawPlaceId = v.rawPlaceId;
    if (v.hours) merged.days.set(day, v.hours); else ctx.stats.malformed++;
    if (v.curveField === 'day_raw_whole') ctx.stats.fromWhole++;
    if (v.hours && v.hoursAlt) {
      merged.altDays.set(day, v.hoursAlt);
      if (v.hoursAlt.every((x, s) => x === v.hours[s])) ctx.stats.fieldsIdentical++; else ctx.stats.fieldsDiffer++;
    } else if (v.hours) ctx.stats.fieldAltAbsent++;
  }
}

// One first-pass box, leaf first (THE RESULT BUDGET).
async function harvestBox(ctx, tile, venues) {
  const [first, ...rest] = ctx.opts.days;
  const { byVenue } = await harvestDay(ctx, [tile], first, async (leaf, own) => {
    const week = [[first, own]];
    let current = [leaf];
    for (const day of rest) {
      const res = await harvestDay(ctx, current, day);
      current = res.leaves;
      week.push([day, res.byVenue]);
    }
    ctx.city.leaves += current.length;
    for (const [day, answers] of week) mergeDay(ctx, venues, day, answers);
  });
  mergeDay(ctx, venues, first, byVenue);
}

async function loadIdentities(pool, venueIds, placeIds) {
  const { rows } = await pool.query(
    `SELECT id, google_place_id, besttime_venue_id, city, is_active, venue_category,
            price_level, rating, review_count, timezone
       FROM ml_venues
      WHERE besttime_venue_id = ANY($1::text[]) OR google_place_id = ANY($2::text[])`,
    [venueIds, placeIds]
  );
  const byBtId = new Map();
  const byPlaceId = new Map();
  for (const r of rows) {
    if (r.besttime_venue_id) byBtId.set(r.besttime_venue_id, r);
    byPlaceId.set(r.google_place_id, r);
  }
  return { byBtId, byPlaceId };
}

// Every row inside the box the harvested venues span, padded by more than
// NEAR_DUP_METERS, for identity rule 4.
async function loadNearbyRows(pool, venues) {
  const pts = venues.filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lng));
  if (pts.length === 0) return [];
  const pad = 0.001;
  let s = Infinity; let n = -Infinity; let w = Infinity; let e = -Infinity;
  for (const v of pts) {
    s = Math.min(s, v.lat); n = Math.max(n, v.lat);
    w = Math.min(w, v.lng); e = Math.max(e, v.lng);
  }
  const { rows } = await pool.query(
    `SELECT id, google_place_id, besttime_venue_id, name, latitude, longitude, city, is_active, venue_category,
            price_level, rating, review_count, timezone
       FROM ml_venues
      WHERE latitude BETWEEN $1 AND $2 AND longitude BETWEEN $3 AND $4`,
    [s - pad, n + pad, w - pad, e + pad]
  );
  return rows;
}

// The stored weekly week of every row in `rowIds`, as weekCurve()s.
async function loadStoredWeeks(pool, rowIds) {
  const out = new Map();
  if (rowIds.length === 0) return out;
  const { rows } = await pool.query(
    `SELECT venue_id, day_of_week, hour, busyness_pct
       FROM ml_training_data
      WHERE venue_id = ANY($1::bigint[])
        AND collection_mode = 'weekly'
        AND hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'
        AND busyness_pct IS NOT NULL`,
    [rowIds]
  );
  for (const r of rows) {
    const id = Number(r.venue_id);
    if (!out.has(id)) out.set(id, new Int16Array(WEEK_HOURS).fill(-1));
    if (r.day_of_week >= 0 && r.day_of_week <= 6 && r.hour >= 0 && r.hour <= 23) {
      out.get(id)[r.day_of_week * 24 + r.hour] = Math.max(0, Math.min(100, Math.round(Number(r.busyness_pct))));
    }
  }
  return out;
}

// For the venues known by BestTime id: does the filter's place id agree with
// the one the row stores?
function placeIdAgreement(plan) {
  const out = { knownBt: 0, same: 0, differs: 0, storedPseudo: 0, filterUnusable: 0, filterNone: 0 };
  for (const item of plan) {
    if (item.kind !== 'known_bt') continue;
    out.knownBt++;
    const stored = item.row.google_place_id || '';
    if (!item.venue.placeId) {
      if (item.venue.rawPlaceId) out.filterUnusable++; else out.filterNone++;
    } else if (item.venue.placeId === stored) out.same++;
    else if (/^bt_/i.test(stored)) out.storedPseudo++;
    else out.differs++;
  }
  return out;
}

function otherMarkets(cities) {
  const keys = new Set([...cities, ...Object.keys(REFUSED_CITIES)].filter((k) => !PA_CITIES[k] && CENTROIDS[k]));
  return Object.fromEntries([...keys].map((k) => [k, CENTROIDS[k]]));
}

// WHERE A VENUE BELONGS (see the header): { cityKey, km }, cityKey null when
// no market is within MAX_KM. `markets` is otherMarkets(cities).
function placeVenue(lat, lng, markets) {
  const pa = nearestPaCity(lat, lng);
  if (pa.cityKey) return pa;
  const other = nearestMarket(lat, lng, markets);
  return other.cityKey ? other : { cityKey: null, km: Math.min(pa.km, other.km) };
}

// Decides, for every harvested venue, which row its week belongs to, or why it is
// skipped.
function planVenues(venues, identities, cities, {
  radiusKm = DEFAULT_RADIUS_KM,
  categoryOf = (v) => (v.type ? TYPE_TO_CATEGORY[v.type] : undefined),
  markets = null,
  insideRadius = null,
  onSkip = null,
} = {}) {
  const plan = [];
  const skipped = {
    outsideMarkets: 0, otherMarket: 0, outsideRadius: 0, noPlaceId: 0, unusablePlaceId: 0,
    placeHeldByOtherBtId: 0, placeClaimedTwice: 0, nearDupHeldByOtherBtId: 0, nearDupClaimed: 0,
    nearDuplicateInRun: 0, unmappedType: 0, noName: 0, noSignal: 0, noCoordinates: 0,
  };
  const skip = (v, reason) => {
    skipped[reason]++;
    if (onSkip) onSkip(v, reason);
  };
  const claimedPlaces = new Map(); // place id -> BestTime id that took it this run
  const claimedRows = new Set();
  const nearRows = nearIndex(identities.nearby || []);
  const placeAmong = markets || otherMarkets(cities);
  const placed = new Map();
  const rest = [];
  // Pass one: placement, and every venue this corpus already holds by its BestTime id.
  for (const v of venues) {
    if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) { skip(v, 'noCoordinates'); continue; }
    const where = placeVenue(v.lat, v.lng, placeAmong);
    if (!where.cityKey) { skip(v, 'outsideMarkets'); continue; }
    if (!cities.includes(where.cityKey)) { skip(v, 'otherMarket'); continue; }
    placed.set(where.cityKey, (placed.get(where.cityKey) || 0) + 1);
    const byBt = identities.byBtId.get(v.venueId);
    if (!byBt) { rest.push({ v, where }); continue; }
    plan.push({ kind: 'known_bt', venue: v, row: byBt, city: where.cityKey });
    claimedRows.add(byBt.id);
    if (v.placeId) claimedPlaces.set(v.placeId, v.venueId);
  }
  // Pass two: everything else, by Google place id, then by a nearby row with a similar
  // name.
  rest.sort((a, b) => (a.v.venueId < b.v.venueId ? -1 : a.v.venueId > b.v.venueId ? 1 : 0));
  // Every exact Google place id match claims its row BEFORE any near-duplicate is
  // considered.
  const unresolved = [];
  for (const { v, where } of rest) {
    if (!v.placeId) {
      skip(v, v.rawPlaceId ? 'unusablePlaceId' : 'noPlaceId');
      continue;
    }
    const claimedBy = claimedPlaces.get(v.placeId);
    if (claimedBy && claimedBy !== v.venueId) { skip(v, 'placeClaimedTwice'); continue; }
    const byPlace = identities.byPlaceId.get(v.placeId);
    if (byPlace) {
      if (byPlace.besttime_venue_id && byPlace.besttime_venue_id !== v.venueId) { skip(v, 'placeHeldByOtherBtId'); continue; }
      if (claimedRows.has(byPlace.id)) { skip(v, 'placeClaimedTwice'); continue; }
      claimedPlaces.set(v.placeId, v.venueId);
      claimedRows.add(byPlace.id);
      plan.push({ kind: 'known_place', venue: v, row: byPlace, city: where.cityKey });
      continue;
    }
    unresolved.push({ v, where });
  }
  const newGrid = new Map(); // new venues accepted so far, by ~110 m cell
  for (const { v, where } of unresolved) {
    // A second listing of the same place id, neither one known: the first
    // (lower BestTime id) holds it.
    const claimedBy = claimedPlaces.get(v.placeId);
    if (claimedBy && claimedBy !== v.venueId) { skip(v, 'placeClaimedTwice'); continue; }
    // Rule 4: the nearest row close enough with a similar name.
    const near = nearRows(v.lat, v.lng).find((c) => namesSimilar(v.name, c.row.name, where.cityKey));
    if (near) {
      const row = near.row;
      if (row.besttime_venue_id && row.besttime_venue_id !== v.venueId) { skip(v, 'nearDupHeldByOtherBtId'); continue; }
      if (claimedRows.has(row.id)) { skip(v, 'nearDupClaimed'); continue; }
      claimedPlaces.set(v.placeId, v.venueId);
      claimedRows.add(row.id);
      plan.push({ kind: 'known_near', venue: v, row, city: where.cityKey, meters: near.meters });
      continue;
    }
    if (insideRadius ? !insideRadius(v, where) : where.km > radiusKm) { skip(v, 'outsideRadius'); continue; }
    const category = categoryOf(v);
    if (!category) { skip(v, 'unmappedType'); continue; }
    if (!v.name) { skip(v, 'noName'); continue; }
    const hasSignal = [...v.days.values()].some((hours) => hours.some((x) => x != null && x > 0));
    if (!hasSignal) { skip(v, 'noSignal'); continue; }
    // Two new listings of one venue: the first (lower BestTime id) is kept.
    // The cells searched are GRID SEARCHES', wrapped at the antimeridian.
    const gx = Math.floor(v.lat * 1000);
    const gy = nearDupLngCell(v.lng);
    const reach = cellsWithin(v.lat, NEAR_DUP_METERS / 1000, NEAR_DUP_CELL_DEG);
    const lngCells = lngCellsAround(gy, reach.lng, NEAR_DUP_LNG_CELLS);
    let twin = false;
    for (let dx = -reach.lat; dx <= reach.lat && !twin; dx++) {
      for (let k = 0; k < lngCells.length && !twin; k++) {
        twin = (newGrid.get(`${gx + dx}_${lngCells[k]}`) || []).some((o) => (
          kmBetween(v.lat, v.lng, o.lat, o.lng) * 1000 <= NEAR_DUP_METERS && namesSimilar(v.name, o.name, where.cityKey)));
      }
    }
    if (twin) { skip(v, 'nearDuplicateInRun'); continue; }
    if (!newGrid.has(`${gx}_${gy}`)) newGrid.set(`${gx}_${gy}`, []);
    newGrid.get(`${gx}_${gy}`).push(v);
    claimedPlaces.set(v.placeId, v.venueId);
    plan.push({ kind: 'new', venue: v, row: null, city: where.cityKey, category });
  }
  return { plan, skipped, placed };
}

// Writes, one venue per transaction under the corpus write lock.
const WEEKLY_UPSERT_COLUMNS = `(venue_id, collection_mode, hour_axis, day_of_week, hour, month, season,
   venue_category, price_level, rating, review_count,
   temperature, humidity, wind_speed, weather_condition, weather_condition_code,
   is_raining, busyness_pct, besttime_epoch,
   events_observed, events_unavailable_reason,
   event_nearby, has_nearby_event, total_nearby_events, total_nearby_attendance,
   nearest_event_attendance, nearest_event_distance_km, nearest_event_type)`;

// Same arbiter and the same DO UPDATE list as collectWeekly.js: every non-key column of
// the INSERT appears below, so a refresh can leave nothing stale.
const WEEKLY_UPSERT_CONFLICT = `ON CONFLICT (venue_id, day_of_week, hour)
  WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local'
DO UPDATE SET
  hour_axis              = EXCLUDED.hour_axis,
  month                  = EXCLUDED.month,
  season                 = EXCLUDED.season,
  venue_category         = EXCLUDED.venue_category,
  price_level            = EXCLUDED.price_level,
  rating                 = EXCLUDED.rating,
  review_count           = EXCLUDED.review_count,
  temperature            = EXCLUDED.temperature,
  humidity               = EXCLUDED.humidity,
  wind_speed             = EXCLUDED.wind_speed,
  weather_condition      = EXCLUDED.weather_condition,
  weather_condition_code = EXCLUDED.weather_condition_code,
  is_raining             = EXCLUDED.is_raining,
  busyness_pct           = EXCLUDED.busyness_pct,
  besttime_epoch         = COALESCE(EXCLUDED.besttime_epoch, ml_training_data.besttime_epoch),
  events_observed        = EXCLUDED.events_observed,
  events_unavailable_reason = EXCLUDED.events_unavailable_reason,
  event_nearby           = EXCLUDED.event_nearby,
  has_nearby_event       = EXCLUDED.has_nearby_event,
  total_nearby_events    = EXCLUDED.total_nearby_events,
  total_nearby_attendance = EXCLUDED.total_nearby_attendance,
  nearest_event_attendance = EXCLUDED.nearest_event_attendance,
  nearest_event_distance_km = EXCLUDED.nearest_event_distance_km,
  nearest_event_type     = EXCLUDED.nearest_event_type,
  collected_at           = NOW()
RETURNING (xmax = 0) AS inserted`;

async function upsertWeek(client, row, cells) {
  const calendar = venueCalendar(row);
  const params = [];
  const values = [];
  for (const c of cells) {
    const rowParams = [
      row.id, c.dayOfWeek, c.hour, calendar.month, calendar.season,
      row.venue_category, row.price_level, row.rating, row.review_count,
      // A typical week has no weather (collectWeekly.js explains at length).
      null, null, null, null, null, null,
      // No analysis epoch: the filter does not say which analysis this is. A
      // refreshed row keeps the one it has (WEEKLY_UPSERT_CONFLICT).
      c.busyness, null,
      // Migration 045's stamp for a typical week, and the seven event columns
      // NULL so their SQL defaults cannot write a measured absence.
      false, 'no_observation_date',
      null, null, null, null, null, null, null,
    ];
    const base = params.length;
    params.push(...rowParams);
    values.push(`($${base + 1}, 'weekly', '${HOUR_AXIS_VENUE_LOCAL}', `
      + rowParams.slice(1).map((_, k) => `$${base + 2 + k}`).join(', ') + ')');
  }
  const res = await client.query(
    `INSERT INTO ml_training_data ${WEEKLY_UPSERT_COLUMNS} VALUES ${values.join(', ')} ${WEEKLY_UPSERT_CONFLICT}`,
    params
  );
  return { written: res.rows.length, inserted: res.rows.filter((r) => r.inserted).length };
}

// Returns { status: 'written' | 'vanished' | 'claimed', written, inserted, newVenue }.
async function writeOne(pool, item, cells) {
  const v = item.venue;
  return withCorpusWriteLock(pool, async (client) => {
    let row;
    let newVenue = false;
    if (item.kind === 'known_bt') {
      // Re-resolved inside the lock: the repair script may have retired or
      // unmapped the row since the plan was made.
      const { rows } = await client.query('SELECT * FROM ml_venues WHERE id = $1 AND besttime_venue_id = $2', [item.row.id, v.venueId]);
      if (!rows[0]) return { status: 'vanished' };
      row = rows[0];
    } else if (item.kind === 'known_place' || item.kind === 'known_near') {
      // A near-duplicate row was chosen by distance and name, not by this
      // place id, so only the BestTime half of the check applies to it.
      const { rows } = item.kind === 'known_place'
        ? await client.query(
          'SELECT * FROM ml_venues WHERE id = $1 AND google_place_id = $2 AND (besttime_venue_id IS NULL OR besttime_venue_id = $3)',
          [item.row.id, v.placeId, v.venueId]
        )
        : await client.query(
          'SELECT * FROM ml_venues WHERE id = $1 AND (besttime_venue_id IS NULL OR besttime_venue_id = $2)',
          [item.row.id, v.venueId]
        );
      if (!rows[0]) return { status: 'vanished' };
      const { rows: holder } = await client.query(
        'SELECT 1 FROM ml_venues WHERE besttime_venue_id = $1 AND id <> $2', [v.venueId, item.row.id]
      );
      if (holder[0]) return { status: 'claimed' };
      row = rows[0];
    } else {
      // Asked again under the lock, so a venue another writer admitted since
      // the plan was made is not given a second identity.
      const { rows: taken } = await client.query(
        'SELECT 1 FROM ml_venues WHERE besttime_venue_id = $1 OR google_place_id = $2', [v.venueId, v.placeId]
      );
      if (taken[0]) return { status: 'claimed' };
      // A box of about 45 m either way, then the planner's own distance and name test.
      const dLat = 0.0004;
      const dLng = 0.0004 / Math.max(0.2, Math.cos((v.lat * Math.PI) / 180));
      const { rows: around } = await client.query(
        `SELECT id, name, latitude, longitude FROM ml_venues
          WHERE latitude BETWEEN $1 AND $2 AND longitude BETWEEN $3 AND $4`,
        [v.lat - dLat, v.lat + dLat, v.lng - dLng, v.lng + dLng]
      );
      if (around.some((r) => kmBetween(v.lat, v.lng, Number(r.latitude), Number(r.longitude)) * 1000 <= NEAR_DUP_METERS
        && namesSimilar(v.name, r.name, item.city))) {
        return { status: 'claimed' };
      }
      const { rows } = await client.query(
        `INSERT INTO ml_venues
           (google_place_id, besttime_venue_id, name, address, city, latitude, longitude,
            venue_category, google_types, price_level, rating, review_count, timezone,
            is_active, besttime_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, NULL, $9, $10, $11, false, $12)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          v.placeId, v.venueId, v.name, v.address, item.city, v.lat, v.lng,
          item.category, v.rating, v.reviews, CENTROIDS[item.city].tz, HARVEST_STATUS,
        ]
      );
      if (!rows[0]) return { status: 'claimed' };
      row = rows[0];
      newVenue = true;
    }
    const res = await upsertWeek(client, row, cells);
    if (res.written > 0) {
      // A claim about data, made only when data landed (collectWeekly's rule).
      await client.query('UPDATE ml_venues SET last_collected_at = NOW() WHERE id = $1', [row.id]);
    }
    return { status: 'written', ...res, newVenue };
  });
}

// Account status, before and after.
async function readAccount(key, label) {
  const answer = await besttime.fetchKeyStatus(key, { timeoutMs: 20000 });
  if (!answer.ok) {
    const why = answer.kind === 'network' ? `request failed (${answer.code})`
      : answer.kind === 'http' ? `HTTP ${answer.httpStatus}` : 'not JSON';
    console.log(`${TAG} Account ${label}: could not be read (${why}).`);
    return { ok: false };
  }
  const status = besttime.readKeyStatus(answer.body, { secrets: [key, process.env.BESTTIME_API_KEY_PUBLIC].filter(Boolean) });
  const shown = (v) => (v === null ? 'not reported' : v);
  const extra = status.reported.map((f) => `${f.name}=${f.withheld ? '[withheld]' : String(f.value).slice(0, 40)}`);
  console.log(`${TAG} Account ${label}: key ${status.healthy ? 'OK (valid, active)' : 'NOT OK'}, `
    + `credits_forecast=${shown(status.creditsForecast)}, credits_query=${shown(status.creditsQuery)}`
    + `${extra.length ? `, ${extra.join(', ')}` : ''}`);
  return { ok: true, status };
}

function emptyStats() {
  return {
    requests: 0, venuesReturned: 0, creditsReported: 0, creditsEstimated: 0, notFound: 0,
    // THE RESULT BUDGET: a page held for each request that may have been
    // billed without an answer, beside venuesReturned, counted from answers.
    resultsReserved: 0,
    splits: 0, truncatedTiles: 0, malformed: 0, unverifiable: 0,
    // Records naming a day other than the one asked, counted as each page
    // arrives (checkMarketDays refuses the run on any).
    otherDay: 0,
    // THE CACHE: pages answered from it and their results, and pages written.
    cachedPages: 0, cachedResults: 0, cacheWrites: 0, cacheWriteFailures: 0,
    cacheMisses: 0, invalidCurveShapes: 0, invalidCurveValues: 0, shortOfTotal: 0,
    // Which field each venue-day's curve came from, and how the other compared.
    fromWhole: 0, fieldsIdentical: 0, fieldsDiffer: 0, fieldAltAbsent: 0,
  };
}

// One city's line of the BY CITY table. `state`: planned, done, stopped (the
// result budget ended the run inside it) or not reached.
function emptyCityStats(tiles) {
  return {
    state: 'planned', tiles, leaves: 0, requests: 0, results: 0, credits: 0, venues: 0,
    cachedPages: 0, cachedResults: 0, cacheMisses: 0,
    newPlanned: 0, knownPlanned: 0, knownSkipped: 0, rowsPlanned: 0,
    newWritten: 0, knownWritten: 0, rowsWritten: 0,
  };
}

const duration = (requests) => {
  const min = Math.ceil((requests * START_INTERVAL_MS) / 60000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

function formatCityTable(summary, opts) {
  const head = ['city', 'tiles', 'requests', 'results', 'venues', 'new', 'known', 'known skipped', 'weekly rows'];
  const pick = (c) => (opts.commit ? [c.newWritten, c.knownWritten, c.knownSkipped, c.rowsWritten]
    : [c.newPlanned, c.knownPlanned, c.knownSkipped, c.rowsPlanned]);
  const rows = opts.cities.map((city) => {
    const c = summary.byCity[city];
    const label = c.state === 'stopped' || c.state === 'not reached' ? `${city} (${c.state})` : city;
    return [label, c.tiles, c.requests, c.results, c.venues, ...pick(c)];
  });
  if (rows.length > 1) rows.push(['all', ...rows.reduce((sum, r) => sum.map((x, i) => x + r[i + 1]), new Array(8).fill(0))]);
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => `  ${String(r[0]).padEnd(width[0])}${r.slice(1).map((x, i) => `  ${String(x).padStart(width[i + 1])}`).join('')}`;
  return [line(head), ...rows.map(line)];
}

// Cached against fetched, for a run with --cache-dir (THE CACHE).
function logCache(opts, s) {
  if (opts.offline) {
    console.log(`${TAG} CACHE (--offline): answered ${s.cachedPages} filter pages from ${opts.cacheDir} `
      + `(${s.cachedResults} results); ${s.cacheMisses} questions had no answer there and were taken as empty boxes, `
      + `as a 404 is${opts.expectMisses === null ? '' : ` (--expect-misses=${opts.expectMisses})`}. No request was made.`);
    return;
  }
  console.log(`${TAG} CACHE: answered ${s.cachedPages} filter pages from the cache (${s.cachedResults} results, not billed `
    + `and not counted against the budget); fetched ${s.requests} (${s.venuesReturned} results) and wrote ${s.cacheWrites} `
    + `new answers to ${opts.cacheDir}${s.cacheWriteFailures ? ` (${s.cacheWriteFailures} could not be written)` : ''}. `
    + 'A rerun of the same scope with this --cache-dir buys none of them again.');
}

async function harvest({ argv = process.argv, pool, sleep = realSleep } = {}) {
  const summary = {
    exitCode: 1, aborted: false, abortReason: null, commit: false, newOnly: false, dayOverVoters: false,
    tiles: 0, leaves: 0, venuesFound: 0, plan: { known_bt: 0, known_place: 0, known_near: 0, new: 0 },
    skipped: null, rowsPlanned: 0, rowsWritten: 0, rowsInserted: 0, rowsRefreshed: 0,
    venuesInserted: 0, venuesWritten: 0, vanished: 0, claimed: 0, writeFailures: 0,
    incompleteWeeks: 0, knownSkipped: 0, stats: emptyStats(), byCity: {},
    budget: { limit: null, used: 0, reserved: 0, stopped: false, cutShort: null, unfinished: [] },
    axis: null, axisAlt: null, axisVerdict: null, placeIds: null, nearDuplicates: null, peakHours: null,
    offline: null,
  };

  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(`${TAG} ${opts.error}`);
    summary.aborted = true;
    summary.abortReason = opts.error;
    return summary;
  }
  summary.commit = opts.commit;
  summary.newOnly = opts.newOnly;
  summary.dayOverVoters = opts.dayOverVoters;
  summary.budget.limit = opts.resultBudget;
  // OFFLINE needs no key: the cache is keyed on the URL without one. Nor does
  // it read one to screen what it prints (logSafe.js: [] for the keys).
  const key = opts.offline ? OFFLINE_KEY : besttime.configuredKey();
  const screen = opts.offline ? [] : undefined;
  if (!key) {
    summary.aborted = true;
    summary.abortReason = 'BESTTIME_API_KEY is not set';
    console.error(`${TAG} BESTTIME_API_KEY is not set in backend/.env; nothing to harvest.`);
    return summary;
  }

  console.log(`${TAG} ${opts.commit ? 'COMMIT' : 'DRY RUN (nothing is written; --commit writes)'}: `
    + `${opts.cities.join(' + ')}, days ${opts.days.map((d) => BT_DAY_NAMES[d]).join(',')}, `
    + `${opts.allTypes ? 'all venue types' : `${Object.keys(TYPE_TO_CATEGORY).length} mapped venue types`}, `
    + `within ${opts.radiusKm} km, cap ${opts.resultCap}, page ${opts.pageSize}, result budget ${opts.resultBudget}`
    + `${opts.newOnly ? ', NEW VENUES ONLY (nothing is written for a venue the corpus holds)' : ''}`
    + `${opts.dayOverVoters ? ', DAY SHARE OVER THE VOTERS ALONE (--day-share-over-voters)' : ''}`
    + `${opts.offline ? ', OFFLINE (every answer from --cache-dir; no request to BestTime)' : ''}.`);
  let heldNames = [];
  if (opts.cacheDir) {
    // Made, and its holdings counted, before any request (THE CACHE). An
    // --offline run makes nothing: a directory that is not there is a mistake.
    try {
      if (opts.offline) {
        if (!fs.statSync(opts.cacheDir).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      } else {
        fs.mkdirSync(opts.cacheDir, { recursive: true });
      }
      heldNames = fs.readdirSync(opts.cacheDir).filter((f) => /^[0-9a-f]{64}\.json$/.test(f));
    } catch (err) {
      // A file system code (ENOENT, ENOTDIR, EACCES) says which; anything else
      // as besttime.errorCode reads it.
      const code = err && typeof err.code === 'string' && /^E[A-Z]{2,15}$/.test(err.code) ? err.code : besttime.errorCode(err);
      const reason = `--cache-dir could not be ${opts.offline ? 'read' : 'made or read'} (${code}).`;
      console.error(`${TAG} REFUSED: ${reason}`);
      summary.aborted = true;
      summary.abortReason = reason;
      return summary;
    }
    console.log(opts.offline
      ? `${TAG} CACHE (--offline): ${opts.cacheDir} holds ${heldNames.length} filter answers; every question is answered `
        + 'from it, and one it lacks is an empty box, counted.'
      : `${TAG} CACHE: ${opts.cacheDir} holds ${heldNames.length} filter answers; a question already there is answered `
        + 'from it, with no request and nothing counted against the result budget, and every new answer is added.');
  }

  // The size of the run, before any request: each first-pass box is asked once
  // a day at least, and splits and pages only add to that.
  const tilePlan = planTiles(opts.cities, opts.tileKm, opts.radiusKm);
  summary.tiles = tilePlan.length;
  for (const city of opts.cities) summary.byCity[city] = emptyCityStats(tilePlan.filter((p) => p.city === city).length);
  const minRequests = tilePlan.length * opts.days.length;
  console.log(`${TAG} ${tilePlan.length} tiles of about ${opts.tileKm} km cover ${opts.cities.join(' + ')} `
    + `(within ${opts.radiusKm} km of each centroid). At least ${minRequests} requests, one every `
    + `${START_INTERVAL_MS / 1000}s: ${duration(minRequests)} at least. Query credits: about one per ten venues returned, `
    + `per day asked, and the run stops before its results could pass ${opts.resultBudget}. `
    + 'New-venue admissions: none; this script cannot call an endpoint that makes one.');
  if (opts.cities.length > 1) {
    for (const city of opts.cities) {
      const n = summary.byCity[city].tiles;
      console.log(`  ${city.padEnd(12)} ${String(n).padStart(3)} tiles, at least ${n * opts.days.length} requests`);
    }
  }
  if (minRequests > opts.maxRequests) {
    // Refused now, because reaching the ceiling later aborts and writes nothing.
    const reason = `--max-requests=${opts.maxRequests} is below the ${minRequests} requests this run needs at least. `
      + 'Raise it on purpose, or narrow the run with --city= or --days=.';
    console.error(`${TAG} REFUSED: ${reason}`);
    summary.aborted = true;
    summary.abortReason = reason;
    return summary;
  }

  try {
    await requireVenueIdIndex(pool);
    await requireSlotIndex(pool, WEEKLY_SLOT_INDEX);

    // OFFLINE: no request at all, so no guard to pass either, and no key status
    // read before or after.
    return await (opts.offline ? withNoNetwork : withAdmissionGuard)(async () => {
      if (!opts.offline) {
        const before = await readAccount(key, 'before');
        if (!before.ok || !before.status.healthy) {
          throw abortError('the key status endpoint did not report a healthy key; not starting.');
        }
      }

      // OFFLINE: which answer files a question read.
      const readFiles = new Set();
      const ctx = {
        key, opts, stats: summary.stats, sleep, pace: makePacer(sleep, START_INTERVAL_MS), city: null, area: null,
        dayTally: new Map(),
        // Asked day -> records that named another, for the whole run.
        otherDays: new Map(),
        // Never written into the cache (THE CACHE). OFFLINE writes nothing
        // there and reads no key variable, so it has none to keep out.
        secrets: opts.offline ? []
          : [key, process.env.BESTTIME_API_KEY_PUBLIC].filter((x) => typeof x === 'string' && x.length > 0),
        onCacheHit: opts.offline ? (keyless) => readFiles.add(cacheFileName(keyless)) : null,
      };
      const s = ctx.stats;

      // venueId -> merged venue with a Map of BestTime day -> 24 slots, and the
      // other curve field's slots for the axis proof. Whole leaves only.
      const venues = new Map();
      let current = null;
      try {
        for (const city of opts.cities) {
          current = city;
          ctx.city = summary.byCity[city];
          for (const { area, tile } of tilePlan.filter((p) => p.city === city)) {
            ctx.area = area;
            await harvestBox(ctx, tile, venues);
          }
          checkMarketDays(ctx, city);
          ctx.city.state = 'done';
          console.log(`${TAG} ${city}: ${ctx.city.tiles} tiles (${ctx.city.leaves} leaves), ${ctx.city.requests} requests, `
            + `${ctx.city.results} results (~${ctx.city.credits} query credits)`
            + `${opts.cacheDir ? `, and ${ctx.city.cachedPages} pages (${ctx.city.cachedResults} results) from the cache` : ''}`
            + `${opts.offline ? `, ${ctx.city.cacheMisses} questions with no answer there` : ''}. `
            + `Run so far: ${budgetUsed(s)} of the ${opts.resultBudget}-result budget`
            + `${s.resultsReserved ? ` (${s.resultsReserved} of them reserved for requests that may have been billed without an answer)` : ''}.`);
        }
      } catch (err) {
        if (!err.budgetStop) throw err;
        summary.budget.stopped = true;
        summary.budget.cutShort = current;
        summary.budget.unfinished = opts.cities.slice(opts.cities.indexOf(current));
        summary.byCity[current].state = 'stopped';
        for (const city of summary.budget.unfinished.slice(1)) summary.byCity[city].state = 'not reached';
        console.log(`${TAG} RESULT BUDGET: stopped in ${current} with ${budgetUsed(s)} of ${opts.resultBudget} results `
          + `used (${s.venuesReturned} counted from answers, ${s.resultsReserved} reserved for requests that may have been `
          + 'billed without one); the next page could have passed --result-budget. The leaf in progress and its box were dropped '
          + 'whole, so no venue is written with part of the week this run asked for. '
          + `Unfinished: ${summary.budget.unfinished.join(', ')}. To continue, with what the month has left: `
          + `--city=${summary.budget.unfinished.join(',')} (${current} starts again from its first box).`);
        checkMarketDays(ctx, current);
      }
      summary.budget.used = budgetUsed(s);
      summary.budget.reserved = s.resultsReserved;
      summary.leaves = opts.cities.reduce((n, city) => n + summary.byCity[city].leaves, 0);
      summary.venuesFound = venues.size;

      // OFFLINE: what the directory answered and what it lacked, judged before
      // anything is planned (see OFFLINE, beside THE CACHE).
      if (opts.offline) {
        const unread = heldNames.filter((f) => !readFiles.has(f)).length;
        summary.offline = {
          misses: s.cacheMisses, expectedMisses: opts.expectMisses, filesHeld: heldNames.length, filesRead: readFiles.size, filesUnread: unread,
          invalidCurveShapes: s.invalidCurveShapes, invalidCurveValues: s.invalidCurveValues, shortOfTotal: s.shortOfTotal,
          unverifiable: s.unverifiable, malformed: s.malformed,
        };
        console.log(`${TAG} OFFLINE: ${readFiles.size} of the ${heldNames.length} answers in --cache-dir answered a question `
          + `and ${unread} answered none (expected only when the directory holds more than this run asks); `
          + `${s.cacheMisses} questions had no answer and were taken as empty boxes.`);
        if (opts.expectMisses !== null && s.cacheMisses !== opts.expectMisses) {
          throw abortError(`REFUSED: ${s.cacheMisses} questions had no answer in --cache-dir, and --expect-misses=`
            + `${opts.expectMisses} says ${opts.expectMisses} were 404s. A miss that was not a 404 is a box whose venues `
            + 'would be left out, or written with part of their week. Nothing is written.');
        }
        if (s.malformed > 0 || s.invalidCurveShapes > 0 || s.invalidCurveValues > 0 || s.shortOfTotal > 0 || s.unverifiable > 0) {
          throw abortError(`REFUSED: ${s.malformed} records in --cache-dir were malformed (no venue id, or no curve), `
            + `${s.invalidCurveShapes} had no 24-slot curve, `
            + `${s.unverifiable} named no day, ${s.invalidCurveValues} curve slots were no number from 0 to 100, and `
            + `${s.shortOfTotal} boxes ended below the venues_n a page of theirs declared: a damaged answer, whose `
            + 'venue-hours would be left out unseen. Nothing is written.');
        }
      }

      const all = [...venues.values()].filter((v) => v.days.size > 0);
      const withPlaceId = all.filter((v) => v.placeId).length;
      if (opts.askPlaceId && all.length > 0 && withPlaceId === 0) {
        console.warn(`${TAG} WARNING: place ids were asked for and none of ${all.length} venues carried one. `
          + 'No new venue can be added; known venues are still refreshed. Check the place_id parameter name.');
      }

      const identities = await loadIdentities(
        pool, all.map((v) => v.venueId), all.map((v) => v.placeId).filter(Boolean)
      );
      identities.nearby = await loadNearbyRows(pool, all);
      const { plan, skipped, placed } = planVenues(all, identities, opts.cities, { radiusKm: opts.radiusKm });
      summary.skipped = skipped;
      for (const [city, n] of placed) summary.byCity[city].venues = n;
      // Under --new-only a known venue stays in the plan, for the axis proof and
      // the identity checks, and is never written (see the header).
      const writes = [];
      for (const item of plan) {
        summary.plan[item.kind]++;
        item.cells = weekCells([...item.venue.days.entries()].sort((a, b) => a[0] - b[0]));
        const c = summary.byCity[item.city];
        if (opts.newOnly && item.kind !== 'new') {
          summary.knownSkipped++;
          c.knownSkipped++;
          continue;
        }
        writes.push(item);
        summary.rowsPlanned += item.cells.length;
        c.rowsPlanned += item.cells.length;
        if (item.kind === 'new') c.newPlanned++; else c.knownPlanned++;
        if (item.venue.days.size < 7) summary.incompleteWeeks++;
      }
      console.log(`${TAG} Venues found: ${venues.size}. Known by BestTime id: ${summary.plan.known_bt}. `
        + `Known by Google place id: ${summary.plan.known_place}. Known as a near-duplicate of an existing row: `
        + `${summary.plan.known_near}. New with a Google place id: ${summary.plan.new}.`);
      console.log(`${TAG} Skipped: ${Object.entries(skipped).map(([k, n]) => `${k} ${n}`).join(', ')}.`);
      if (opts.newOnly) {
        console.log(`${TAG} --new-only: ${summary.knownSkipped} known venues skipped (${summary.plan.known_bt} by BestTime `
          + `id, ${summary.plan.known_place} by Google place id, ${summary.plan.known_near} as near-duplicates). Nothing `
          + 'is written for them; they still feed the axis proof, which only reads.');
      } else if (summary.plan.known_place + summary.plan.known_near > 0) {
        console.log(`${TAG} ${summary.plan.known_place + summary.plan.known_near} known venues have no BestTime id stored; `
          + 'their curves are filed, and no id is stamped (stamping would put them in the hourly live sweep).');
      }

      // IDENTITY CHECKS.
      const agree = placeIdAgreement(plan);
      summary.placeIds = agree;
      console.log(`${TAG} PLACE IDS, venues known by BestTime id: ${agree.same} of ${agree.knownBt} carry the stored `
        + `google_place_id; ${agree.differs} carry a different real one; ${agree.storedPseudo} are stored under a bt_ `
        + `pseudo id; ${agree.filterUnusable} carry an id of no Google shape; ${agree.filterNone} carry none.`);
      const near = {
        filed: summary.plan.known_near,
        heldByOtherBtId: skipped.nearDupHeldByOtherBtId,
        claimed: skipped.nearDupClaimed,
        inRun: skipped.nearDuplicateInRun,
      };
      summary.nearDuplicates = near;
      console.log(`${TAG} NEAR-DUPLICATES: ${near.filed + near.heldByOtherBtId + near.claimed} venues with no row by `
        + `either id sit within ${NEAR_DUP_METERS} m of an existing ml_venues row with a similar name: ${near.filed} filed `
        + `under that row (no new row), ${near.heldByOtherBtId} skipped (the row holds another BestTime id), `
        + `${near.claimed} skipped (the row was already claimed this run). ${near.inRun} more were a second listing `
        + 'of a new venue in this run and were skipped.');
      const heads = new Map();
      for (const v of all) {
        if (v.rawPlaceId && !v.placeId) heads.set(v.rawPlaceId.slice(0, 4), (heads.get(v.rawPlaceId.slice(0, 4)) || 0) + 1);
      }
      if (heads.size > 0) {
        console.log(`${TAG} Place ids refused as no Google shape, by first four characters: `
          + [...heads.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([h, n]) => `${h}.. ${n}`).join(', ') + '.');
      }

      // THE AXIS PROOF, before a single row can be written.
      const knownBt = plan.filter((item) => item.kind === 'known_bt');
      const stored = await loadStoredWeeks(pool, knownBt.map((item) => Number(item.row.id)));
      const pairsFor = (daysKey) => knownBt
        .filter((item) => stored.has(Number(item.row.id)) && item.venue[daysKey].size > 0)
        .map((item) => ({
          planned: weekCurve(weekCells([...item.venue[daysKey].entries()].sort((a, b) => a[0] - b[0]))),
          stored: stored.get(Number(item.row.id)),
        }));
      const proof = axisProof(pairsFor('days'));
      const verdict = axisVerdict(proof, { newOnly: opts.newOnly, dayOverVoters: opts.dayOverVoters });
      summary.axis = proof;
      summary.axisVerdict = verdict;
      console.log(`${TAG} AXIS PROOF: ${knownBt.length} venues known by BestTime id, ${stored.size} with stored weekly `
        + `rows; ${proof.venues} compared (${proof.thin} with fewer than ${AXIS_MIN_OVERLAP} shared cells and ${proof.flat} `
        + `with a flat stored curve left out). Curves read from day_raw_whole on ${s.fromWhole} venue-days; day_raw `
        + `beside it identical on ${s.fieldsIdentical}, different on ${s.fieldsDiffer}, absent on ${s.fieldAltAbsent}. `
        + 'Shift +k: the harvested curve sits k hours later on the venue clock than the stored rows.');
      for (const line of formatAxisTable(proof)) console.log(line);
      console.log(`${TAG} By hour: ${proof.hourAligned} of ${proof.venues} venues best at rotation 0 or a whole number `
        + `of days from it. By day: ${proof.dayAligned} of the ${proof.dayInformative} with whole weeks on both sides whose `
        + `days differ by at least ${AXIS_DAY_CONTRAST_MIN} points fit rotation 0 within ${AXIS_DAY_TIE_MAE} point of their `
        + `best. ${proof.tied} tied in all.`);
      if (s.fieldsDiffer > 0) {
        const alt = axisProof(pairsFor('altDays'));
        summary.axisAlt = alt;
        const alt0 = alt.table.find((r) => r.shift === 0);
        console.log(`${TAG} Read from day_raw instead: best rotation ${alt.bestShift}, at rotation 0 MAE `
          + `${alt0.mae === null ? 'n/a' : alt0.mae.toFixed(2)}, within five ${pct(alt0.within5)}, r `
          + `${alt0.r === null ? 'n/a' : alt0.r.toFixed(3)}, over ${alt.venues} venues.`);
      }
      console.log(`${TAG} COMMIT GATE: ${verdict.pass ? 'PASS' : 'REFUSED'} (${verdict.reason}). Judged by ${verdict.rule}.`);

      const peaks = peakHourHistogram(plan);
      summary.peakHours = peaks;
      console.log(`${TAG} PEAK HOUR by category, venue-local: venues whose week-averaged busiest hour is that hour.`);
      for (const line of formatPeakHistogram(peaks)) console.log(line);

      const skippedNote = opts.newOnly ? ` ${summary.knownSkipped} known venues skipped (--new-only).` : '';
      if (!opts.commit) {
        console.log(`${TAG} Would write ${summary.rowsPlanned} weekly rows for ${writes.length} venues `
          + `and add ${summary.plan.new} ml_venues rows (inactive, besttime_status '${HARVEST_STATUS}').${skippedNote}`);
        summary.exitCode = summary.rowsPlanned > 0 && verdict.pass ? 0 : 1;
      } else {
        if (!verdict.pass) {
          throw abortError(`REFUSED: the axis proof failed, so the curves' hour origin is not established: ${verdict.reason}. `
            + 'Nothing was written.');
        }
        for (const item of writes) {
          if (item.cells.length === 0) continue;
          try {
            const res = await writeOne(pool, item, item.cells);
            if (res.status === 'vanished') { summary.vanished++; continue; }
            if (res.status === 'claimed') { summary.claimed++; continue; }
            const c = summary.byCity[item.city];
            summary.venuesWritten++;
            if (res.newVenue) { summary.venuesInserted++; c.newWritten++; } else c.knownWritten++;
            summary.rowsWritten += res.written;
            c.rowsWritten += res.written;
            summary.rowsInserted += res.inserted;
            summary.rowsRefreshed += res.written - res.inserted;
          } catch (err) {
            summary.writeFailures++;
            console.error(`  write failed for ${safeText(item.venue.venueId, screen)} (${err.code || 'no code'}): `
              + `${describeDbError(err, screen)}`);
          }
        }
        console.log(`${TAG} Wrote ${summary.rowsWritten} weekly rows (${summary.rowsInserted} new, `
          + `${summary.rowsRefreshed} refreshed in place) for ${summary.venuesWritten} venues; `
          + `added ${summary.venuesInserted} ml_venues rows. ${summary.vanished} venues changed under the run, `
          + `${summary.claimed} were claimed by another writer, ${summary.writeFailures} writes failed.${skippedNote}`);
        summary.exitCode = summary.rowsWritten > 0 && summary.writeFailures === 0 ? 0 : 1;
      }
      if (summary.incompleteWeeks > 0) {
        console.log(`${TAG} ${summary.incompleteWeeks} venues have fewer than seven days in this run; their other days are left as they were.`);
      }

      console.log(`${TAG} ${s.requests} filter requests over ${summary.leaves} leaf tiles (${s.splits} splits, `
        + `${s.truncatedTiles} tiles still at the cap at minimum size, ${s.notFound} answered 404). Results: `
        + `${s.venuesReturned} counted from answers and ${s.resultsReserved} reserved for requests that may have been billed `
        + `without one, ${budgetUsed(s)} of the ${opts.resultBudget} budget. Query credits: `
        + `${s.creditsReported > 0 ? `${s.creditsReported} reported by BestTime, ` : ''}~${s.creditsEstimated} estimated.`
        + `${opts.commit ? '' : ' A --commit run of the same scope asks the same questions and should cost the same.'}`);
      if (opts.cacheDir) logCache(opts, s);
      console.log(`${TAG} BY CITY${opts.commit ? '' : ' (dry run: new, known and weekly rows are what --commit would write)'}: `
        + 'results are the venues the filter returned, billed one query credit per ten; venues are the distinct ones placed '
        + `in the city${opts.newOnly ? '' : '; known are refreshed in place'}.`);
      for (const line of formatCityTable(summary, opts)) console.log(line);
      if (opts.offline) {
        console.log(`${TAG} New-venue admissions this run: none (--offline made no request to BestTime at all).`);
      } else {
        await readAccount(key, 'after');
        console.log(`${TAG} New-venue admissions this run: none attempted (only the venue filter and the key `
          + 'status endpoint were called). The besttime.app dashboard shows the month\'s admission count.');
      }
      if (summary.exitCode !== 0) {
        const why = opts.commit ? 'Nothing written, or a write failed'
          : summary.rowsPlanned === 0 ? 'Nothing to write' : 'The axis proof would refuse --commit';
        console.error(`${TAG} ${why}: exiting nonzero.`);
      }
      return summary;
    });
  } catch (err) {
    summary.aborted = true;
    summary.exitCode = 1;
    summary.abortReason = err.message;
    console.error(`${TAG} ABORTED: ${describeError(err, screen)}`);
    if (opts.cacheDir) logCache(opts, summary.stats);
    if (err.abort && !opts.offline) {
      // The run is over; the after-read still shows what was spent. Outside the
      // guard only because the guard is gone by now; it is the same allowed call.
      await withAdmissionGuard(() => readAccount(key, 'after')).catch(() => {});
    }
    return summary;
  }
}

function makePool() {
  return new Pool({
    connectionString: process.env.DATABASE_URL,
    // An explicit PGSSLMODE wins, as in collectWeekly.js; otherwise the
    // Railway default (TLS, self-signed tolerated).
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  });
}

async function main(argv = process.argv, deps = {}) {
  const pool = deps.pool || makePool();
  try {
    const summary = await harvest({ argv, pool, sleep: deps.sleep });
    process.exitCode = summary.exitCode;
    return summary;
  } finally {
    if (!deps.pool) await pool.end();
  }
}

module.exports = {
  main,
  harvest,
  parseArgs,
  assertAllowedRequest,
  withAdmissionGuard,
  buildTiles,
  planTiles,
  gridGroups,
  splitTile,
  tileIntersects,
  placeVenue,
  otherMarkets,
  buildFilterUrl,
  readFilterVenue,
  isRealGooglePlaceId,
  weekCells,
  weekCurve,
  planVenues,
  writeOne,
  placeIdAgreement,
  axisProof,
  axisVerdict,
  formatAxisTable,
  peakHourHistogram,
  formatPeakHistogram,
  namesSimilar,
  // harvestVenueSearch.js plans and writes the venues a venue search found
  // through these same readers, so both paths decide identity the same way.
  loadIdentities,
  loadNearbyRows,
  // train/importFilterCache.js replays the cache through the harvest's own
  // question order and merge (OFFLINE, beside THE CACHE), city by city.
  fetchTile,
  harvestDay,
  harvestBox,
  mergeDay,
  checkMarketDays,
  emptyStats,
  emptyCityStats,
  cacheKeyUrl,
  cacheFileName,
  readCacheEntry,
  withNoNetwork,
  kmToTile,
  OFFLINE_KEY,
  DEFAULT_TILE_KM,
  TYPE_TO_CATEGORY,
  FILTER_URL,
  HARVEST_STATUS,
  DEFAULT_RESULT_CAP,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RADIUS_KM,
  DEFAULT_RESULT_BUDGET,
  MONTHLY_RESULT_ALLOWANCE,
  ALL_CITIES,
  REFUSED_CITIES,
  CENTROIDS,
  NEAR_DUP_METERS,
  // GRID SEARCHES, which train/importFilterCache.js's 2 km rule shares.
  cellsWithin,
  wrapCell,
  lngCellsAround,
  EARTH_KM,
  AXIS_MIN_VENUES,
  AXIS_MIN_OVERLAP,
  AXIS_MIN_WITHIN5,
  AXIS_MIN_VENUE_SHARE,
  MIN_TILE_SPAN,
};

// Only when run directly: a require from a test must not call BestTime.
if (require.main === module) {
  main().catch((err) => {
    // --offline reads no key variable, even to screen an error for one.
    console.error(`${TAG} Fatal (${(err && err.name) || 'unknown error'}): `
      + `${describeError(err, process.argv.includes('--offline') ? [] : undefined)}`);
    process.exitCode = 1;
  });
}
