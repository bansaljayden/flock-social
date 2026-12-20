// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'place-details-shared-cache-test-secret';
// Captured at module load by the routers; the shared cache reads it per call.
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.WEATHER_API_KEY = 'test-weather-key';
delete process.env.TICKETMASTER_API_KEY;
delete process.env.PAYWALL_ENABLED;

// The clock is pinned to the middle of a UTC day (helpers/pinnedClock.js) before the
// ledger is loaded.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 6, 15, 12, 0, 0));
test.after(() => pinnedClock.restore());

const placesBudget = require('../utils/placesBudget');
const { placesBudgetStatus, __resetPlacesBudget } = placesBudget;
const { placesHealthStatus, __resetPlacesHealth } = require('../utils/placesHealth');

// --- scripted pg ------------------------------------------------------------
const pool = require('../config/database');
pool.query = () => Promise.resolve({ rows: [], rowCount: 0 });

// --- stubbed collaborators (destructured at load, so patch before requiring) --
const weatherService = require('../services/weatherService');
weatherService.getWeather = async () => ({
  temp: 61, conditions: 'clear sky', humidity: 40, windSpeed: 3,
  isRaining: false, conditionId: 800, fetchedAt: Date.now(),
});
weatherService.getForecast = async () => [];

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => { req.user = { id: 7, name: 'Ava' }; next(); };

const mlPredictor = require('../services/mlPredictor');
// buildFeatureMap is NOT stubbed — it is the thing under test in part 3. Only
// the two entry points that would reach ONNX and Postgres are.
const { buildFeatureMap } = mlPredictor._internals;
let venuesHandedToTheModel = [];
mlPredictor.predictBusyness = async (venue) => {
  venuesHandedToTheModel.push(venue);
  return {
    score: 55, label: 'Moderate', confidence: 60, factors: {},
    dataSourcesUsed: ['ml_model'], predictionMethod: 'ml', modelVersion: 'test',
  };
};
mlPredictor.predictHourlyForecast = async (_v, _w, startHour, count) =>
  Array.from({ length: count || 12 }, (_, i) => ({ hour: `${(startHour + i) % 24}`, score: 55, label: 'Moderate' }));

const PLACE = {
  id: 'ChIJshared_detail_0001',
  displayName: { text: 'The Shared Payload' },
  formattedAddress: '77 One Call Street',
  nationalPhoneNumber: '+1 555 0100',
  websiteUri: 'https://example.com/venue',
  rating: 4.4,
  userRatingCount: 913,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  photos: [{ name: 'places/ChIJshared_detail_0001/photos/aaa' }],
  currentOpeningHours: {
    openNow: true,
    periods: [
      { open: { day: 0, hour: 17, minute: 0 }, close: { day: 0, hour: 23, minute: 0 } },
      { open: { day: 1, hour: 17, minute: 0 }, close: { day: 1, hour: 23, minute: 0 } },
      { open: { day: 2, hour: 17, minute: 0 }, close: { day: 2, hour: 23, minute: 0 } },
      { open: { day: 3, hour: 17, minute: 0 }, close: { day: 3, hour: 23, minute: 0 } },
      { open: { day: 4, hour: 17, minute: 0 }, close: { day: 4, hour: 23, minute: 0 } },
      { open: { day: 5, hour: 17, minute: 0 }, close: { day: 5, hour: 23, minute: 0 } },
      { open: { day: 6, hour: 17, minute: 0 }, close: { day: 6, hour: 23, minute: 0 } },
    ],
  },
  types: ['bar', 'restaurant', 'point_of_interest'],
  location: { latitude: 40.62, longitude: -75.37 },
  googleMapsUri: 'https://maps.google.com/?cid=1',
  utcOffsetMinutes: -300,
};

// THE MASK routes/crowd.js used to send, kept verbatim so the "strict subset"
// claim is checked rather than asserted in a comment.
const OLD_CROWD_MASK = 'id,displayName,formattedAddress,rating,userRatingCount,priceLevel,types,location,currentOpeningHours,utcOffsetMinutes';

let detailCalls = [];   // every https://places.googleapis.com/v1/places/<id> GET
let failNextWith = null; // { body } to return instead of PLACE
let failNextStatus = 200; // the HTTP status failNextWith arrives under
// Place ids Google has retired. Every request for one answers the way Places
// (New) does: HTTP 404 with a NOT_FOUND error body.
let goneIds = new Set();
// Every in-flight assertion in this file would then pass with the coalescing deleted.
let detailGate = null;
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/v1/places/')) {
    detailCalls.push({ url: u, mask: opts?.headers?.['X-Goog-FieldMask'] || '' });
    const gate = detailGate;
    const askedFor = decodeURIComponent(u.slice('https://places.googleapis.com/v1/places/'.length).split('?')[0]);
    if (goneIds.has(askedFor)) {
      const notFound = { error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } };
      return Promise.resolve({ ok: false, status: 404, json: async () => notFound });
    }
    const body = failNextWith || PLACE;
    const status = failNextWith ? failNextStatus : 200;
    if (failNextWith) { failNextWith = null; failNextStatus = 200; }
    const respond = () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    if (gate) return gate.then(respond);
    return Promise.resolve(respond());
  }
  if (u.startsWith('https://places.googleapis.com/')) {
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ places: [] }) });
  }
  return realFetch(url, opts);
};
test.after(() => { global.fetch = realFetch; });

// --- routers (required AFTER every stub above) ------------------------------
const venueSearchRouter = require('../routes/venueSearch');
const crowdRouter = require('../routes/crowd');
const placeDetailsCache = require('../services/placeDetailsCache');
const { fetchVenueFromGoogle } = crowdRouter.__testables;

const app = express();
app.use(express.json());
app.use('/api/venues', venueSearchRouter);
app.use('/api/crowd', crowdRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  __resetPlacesBudget();
  placeDetailsCache.__test.reset();
  venueSearchRouter.__test.clearVenueCache();
  detailCalls = [];
  failNextWith = null;
  failNextStatus = 200;
  goneIds = new Set();
  detailGate = null;
  venuesHandedToTheModel = [];
  __resetPlacesHealth();
});

// A promise plus the handle that settles it, so a test can decide when the
// upstream comes back.
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path) {
  const res = await fetch(`${base}${path}`);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body, text };
}

let n = 0;
const uniqueId = () => `ChIJshared_detail_${String(++n).padStart(4, '0')}`;

const charged = () => placesBudgetStatus(7).globalUsed;


test('the pair the client actually fires costs ONE Place Details call and ONE ledger unit', async () => {
  const placeId = uniqueId();

  // The upstream is held open for the whole overlap, so neither request can be answered
  // out of a cache the other one already filled.
  const gate = deferred();
  detailGate = gate.promise;

  // Exactly what App.js openVenueDetail does: both requests in flight at once.
  const pair = Promise.all([
    get(`/api/venues/details?place_id=${placeId}`),
    get(`/api/crowd/${placeId}?localHour=20&localDay=5`),
  ]);
  await sleep(40);
  gate.resolve();
  const [details, crowd] = await pair;

  assert.strictEqual(details.status, 200, details.text);
  assert.strictEqual(crowd.status, 200, crowd.text);

  assert.strictEqual(detailCalls.length, 1,
    'the venue detail screen made two paid Enterprise Place Details calls for one place id; ' +
    `this is the whole point of services/placeDetailsCache.js. Calls: ${detailCalls.length}`);
  assert.strictEqual(charged(), 1,
    'a follower riding the leader\'s in-flight fetch must not charge the Places ledger — ' +
    'utils/placesBudget.js: charging for a call you did not make masks the real burn rate');
});

test('a cache alone would not have done it — the deduplication has to be on the FLIGHT', async () => {
  // The route-level test above is the product case; this is the same property asserted
  // where nothing can be timing-lucky.
  const placeId = uniqueId();
  const gate = deferred();
  detailGate = gate.promise;

  const leader = placeDetailsCache.fetchPlaceDetails(placeId);
  assert.strictEqual(placeDetailsCache.__test.inflightSize(), 1, 'the leader must register a flight synchronously');
  assert.strictEqual(placeDetailsCache.willCostUpstreamCall(placeId), false,
    'a caller arriving during a flight must be told it costs nothing, or it charges for a call it will not make');
  const follower = placeDetailsCache.fetchPlaceDetails(placeId);

  gate.resolve();
  const [a, b] = await Promise.all([leader, follower]);

  assert.strictEqual(detailCalls.length, 1, 'concurrent requests for one place id must share one flight');
  assert.ok(a.ok && b.ok);
  assert.strictEqual(a.place, b.place, 'both callers must be handed the same payload object');
  assert.strictEqual(placeDetailsCache.__test.inflightSize(), 0, 'the flight must drain on settle');
});

test('re-opening the same venue inside the TTL costs nothing at all', async () => {
  const placeId = uniqueId();

  await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(detailCalls.length, 1, 'the first open is a real miss and must fetch');
  assert.strictEqual(charged(), 1, 'a cache MISS still charges exactly once');

  // Second open: same id, well inside the 10-minute TTL.
  const again = await get(`/api/venues/details?place_id=${placeId}`);
  const crowdNextHour = await get(`/api/crowd/${placeId}?localHour=22&localDay=5`);

  assert.strictEqual(again.status, 200, again.text);
  assert.strictEqual(crowdNextHour.status, 200, crowdNextHour.text);
  assert.strictEqual(detailCalls.length, 1,
    'the hour belongs to the PREDICTION cache, not to the Places payload — a venue\'s ' +
    'rating, price level and posted hours do not change because the clock rolled');
  assert.strictEqual(charged(), 1, 'a cache hit must not charge');
});

test('the one call that is made asks for the SUPERSET mask, so nothing was traded away', async () => {
  const placeId = uniqueId();
  await get(`/api/crowd/${placeId}?localHour=20&localDay=5`);
  assert.strictEqual(detailCalls.length, 1);

  const sent = detailCalls[0].mask.split(',').map((s) => s.trim()).filter(Boolean);
  for (const field of OLD_CROWD_MASK.split(',')) {
    assert.ok(sent.includes(field),
      `the shared mask dropped '${field}', which routes/crowd.js used to ask for itself`);
  }
  // And the four the detail card needs on top of it.
  for (const field of ['nationalPhoneNumber', 'websiteUri', 'photos', 'googleMapsUri']) {
    assert.ok(sent.includes(field), `the shared mask dropped '${field}', which GET /details needs`);
  }
});

// PART 2 — both consumers still receive complete data.

test('the detail card keeps the fields the crowd mask never asked for', async () => {
  const placeId = uniqueId();
  // If the shared fetch ever narrows to whoever asked first, this is where it shows.
  await get(`/api/crowd/${placeId}?localHour=20&localDay=5`);
  const details = await get(`/api/venues/details?place_id=${placeId}`);

  assert.strictEqual(details.status, 200, details.text);
  const v = details.body.venue;
  assert.strictEqual(v.formatted_phone_number, '+1 555 0100');
  assert.strictEqual(v.website, 'https://example.com/venue');
  assert.strictEqual(v.google_maps_url, 'https://maps.google.com/?cid=1');
  assert.strictEqual(v.photos.length, 1, 'the photo proxy URLs are built from the shared payload');
  assert.ok(v.photos[0].startsWith('/api/venues/photo?ref='));
  assert.strictEqual(v.rating, 4.4);
  assert.strictEqual(v.user_ratings_total, 913);
  assert.strictEqual(v.price_level, 2);
  assert.strictEqual(v.utcOffsetMinutes, -300);
  assert.ok(v.opening_hours, 'the hours block must survive');
  assert.strictEqual(detailCalls.length, 1);
});

test('the crowd card is complete when the DETAIL card led the fetch', async () => {
  const placeId = uniqueId();
  await get(`/api/venues/details?place_id=${placeId}`);
  const crowd = await get(`/api/crowd/${placeId}?localHour=20&localDay=5`);

  assert.strictEqual(crowd.status, 200, crowd.text);
  assert.strictEqual(crowd.body.priceLevel, 2, 'price level reached the card through the shared payload');
  assert.deepStrictEqual(crowd.body.venueTypes, ['bar', 'restaurant', 'point_of_interest']);
  assert.strictEqual(crowd.body.isOpen, true, 'currentOpeningHours.openNow still drives the Now bar');
  assert.strictEqual(crowd.body.venueClock.utcOffsetMinutes, -300,
    'the venue clock comes off the same payload; losing it scores an out-of-zone venue on the viewer\'s hour');
  assert.strictEqual(detailCalls.length, 1);
});

// PART 3 — the model's inputs, proved rather than eyeballed.

// This is the reference the new path is compared against.
function oldCrowdVenueShape(p, clientDay) {
  const crowdEngine = require('../services/crowdEngine');
  const priceLevelToNum = (priceLevel) => ({
    PRICE_LEVEL_FREE: 0,
    PRICE_LEVEL_INEXPENSIVE: 1,
    PRICE_LEVEL_MODERATE: 2,
    PRICE_LEVEL_EXPENSIVE: 3,
    PRICE_LEVEL_VERY_EXPENSIVE: 4,
  }[priceLevel] ?? null);

  const periods = p.currentOpeningHours?.periods;
  const hoursByDay = crowdEngine.buildHoursByDay(periods);
  const venueDay = crowdEngine.venueLocalNow(p.utcOffsetMinutes)?.day;
  const today = venueDay != null ? venueDay : (clientDay != null ? clientDay : new Date().getDay());
  const hoursToday = hoursByDay ? (hoursByDay[today] || []) : [];
  const todayWindow = hoursToday[0] || null;

  return {
    hoursByDay,
    hoursToday,
    closeMinute: todayWindow ? todayWindow.closeMinute : 0,
    place_id: p.id,
    name: p.displayName?.text || '',
    formatted_address: p.formattedAddress || '',
    rating: p.rating || null,
    user_ratings_total: p.userRatingCount || 0,
    price_level: priceLevelToNum(p.priceLevel),
    types: p.types || [],
    location: p.location || null,
    isOpen: p.currentOpeningHours?.openNow ?? null,
    openHour: todayWindow ? todayWindow.open : null,
    closeHour: todayWindow ? todayWindow.close : null,
    utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
  };
}

// Fixed everywhere, so the only thing that can differ between the two feature maps is the
// venue.
test.before(async () => {
  const ok = await mlPredictor.init();
  assert.ok(ok, 'model_metadata.json must load — the corpus medians are what a dropped input falls back TO');
});

const AT = new Date('2026-08-21T01:00:00Z');
const WEATHER = { temp: 61, humidity: 40, windSpeed: 3, isRaining: false, conditionId: 800 };
const FEATURE_ARGS = [WEATHER, AT, null, null, null, null];

test('the feature map from the NEW venue shape is identical to the pre-change one', async () => {
  const placeId = uniqueId();

  const fresh = await fetchVenueFromGoogle(placeId, 5);
  assert.ok(fresh, 'the shared cache must still shape a venue for the crowd path');

  const before = buildFeatureMap(oldCrowdVenueShape(PLACE, 5), ...FEATURE_ARGS);
  const after = buildFeatureMap(fresh, ...FEATURE_ARGS);

  // Key by key, with the differing key named — `deepStrictEqual` on a
  // ~200-column object reports "objects differ" and nothing a reader can act on.
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const drift = [...keys].filter((k) => before[k] !== after[k]);
  assert.deepStrictEqual(drift, [],
    'the crowd model is being fed a different vector than it was before the shared cache. ' +
    'buildFeatureMap SUBSTITUTES THE CORPUS MEDIAN for a missing input rather than throwing, ' +
    'so this is silent in production: every venue scores as 4.0-star, mid-priced and zero-review.');
});

test('the three trained columns hold the REAL Google values, not the corpus median', async () => {
  // Part of the same argument as the test above and not redundant with it: a regression
  // that hit BOTH shapings equally would leave them identical and still be wrong.
  const placeId = uniqueId();
  const venue = await fetchVenueFromGoogle(placeId, 5);
  const f = buildFeatureMap(venue, ...FEATURE_ARGS);

  assert.strictEqual(f.rating, 4.4, 'rating fell back to metadata.median_rating');
  assert.strictEqual(f.price_level, 2, 'price_level fell back to metadata.median_price_level');
  assert.strictEqual(f.review_count, 913, 'review_count fell back to 0');
  assert.strictEqual(f.log_review_count, Math.log1p(913),
    'log_review_count collapsed from a real spread to a constant — the tell for a dropped userRatingCount');
});

test('the venue the SERVING PATH hands the model carries all three inputs', async () => {
  // The unit test above proves the shaping. This proves the wiring: what
  // routes/crowd.js actually passes to predictBusyness on a live request.
  const placeId = uniqueId();
  const res = await get(`/api/crowd/${placeId}?localHour=20&localDay=5`);
  assert.strictEqual(res.status, 200, res.text);

  assert.ok(venuesHandedToTheModel.length >= 1, 'the card never reached the predictor');
  const venue = venuesHandedToTheModel[0];
  assert.strictEqual(venue.rating, 4.4);
  assert.strictEqual(venue.user_ratings_total, 913);
  assert.strictEqual(venue.price_level, 2);
  assert.deepStrictEqual(venue.location, { latitude: 40.62, longitude: -75.37 },
    'coordinates too: buildFeatureMap reads venue.location and a miss puts the venue at 0,0');
});

// PART 4 — the ledger, and failures.

test('a cache miss charges exactly once, and the charge is refused when the budget is gone', async () => {
  const placeId = uniqueId();
  await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(charged(), 1);

  // Spend the caller's whole rolling hour, then ask for a venue nobody has fetched.
  const other = uniqueId();
  while (placesBudgetStatus(7).userRemaining > 0) placesBudget.allowPlacesSearch(7, 1);
  const refused = await get(`/api/venues/details?place_id=${other}`);
  assert.strictEqual(refused.status, 429, 'an uncached id must still be gated by the Places budget');
  assert.strictEqual(detailCalls.length, 1, 'a refused request must not reach Google');
});

test('a served-from-cache request is answered even when the budget is exhausted', async () => {
  // The other half of the same rule. The entry is already bought; refusing to
  // serve it would spend nothing and help nobody.
  const placeId = uniqueId();
  await get(`/api/venues/details?place_id=${placeId}`);
  while (placesBudgetStatus(7).userRemaining > 0) placesBudget.allowPlacesSearch(7, 1);

  const again = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(again.status, 200, again.text);
  assert.strictEqual(detailCalls.length, 1);
});

test('a Google error body is a 502 and is NOT cached — the next request retries', async () => {
  const placeId = uniqueId();
  failNextWith = { error: { code: 503, status: 'UNAVAILABLE', message: 'The service is currently unavailable.' } };
  failNextStatus = 503;

  const failed = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(failed.status, 502, failed.text);
  // for a key problem, because App.js renders the server's message verbatim rather than
  // dressing a failure as an empty result.
  assert.strictEqual(failed.body.error, 'That venue is not loading right now. Try again in a moment.');
  assert.ok(!/NOT_FOUND|Places API|googleapis/i.test(failed.text),
    'Google\'s own error text reached the client');
  assert.strictEqual(detailCalls.length, 1);

  // A poisoned cache would serve the 502 again for the whole TTL and never
  // reach Google. A healthy retry is the proof it wrote nothing.
  const recovered = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(recovered.status, 200, recovered.text);
  assert.strictEqual(recovered.body.venue.rating, 4.4);
  assert.strictEqual(detailCalls.length, 2, 'a failed fetch must not be pinned as a cache entry');
  assert.strictEqual(charged(), 2, 'two real upstream attempts are two real charges');
});

test('an unreachable upstream says real words on the detail card, and stays off the retry path', async () => {
  // This answered 'Failed to get venue details', which is a stack frame wearing display
  // copy, on a route whose strings frontend/src/App.js renders.
  const placeId = uniqueId();
  const stashed = global.fetch;
  global.fetch = (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://places.googleapis.com/v1/places/')) {
      detailCalls.push({ url: u, mask: opts?.headers?.['X-Goog-FieldMask'] || '' });
      return Promise.reject(new Error('socket hang up'));
    }
    return stashed(url, opts);
  };
  try {
    const details = await get(`/api/venues/details?place_id=${placeId}`);
    assert.strictEqual(details.status, 500, details.text);
    assert.strictEqual(details.body.error, 'That venue is not loading right now. Try again in a moment.');
    assert.ok(!/Failed to get venue details/i.test(details.text),
      'an upstream that never answered is still reported as a failed lookup');

    const crowdId = uniqueId();
    const crowd = await get(`/api/crowd/${crowdId}?localHour=20&localDay=5`);
    assert.strictEqual(crowd.status, 502, crowd.text);
  } finally {
    global.fetch = stashed;
  }

  // And neither failure was cached.
  const healthy = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(healthy.status, 200, healthy.text);
});

// PART 6 — a place id Google has retired is an answer, not an outage.

test('a retired place id is a 404 on both cards, counts as Places answering, and is not bought again', async () => {
  const placeId = uniqueId();
  goneIds.add(placeId);

  const details = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(details.status, 404, details.text);
  assert.strictEqual(details.body.error, 'This venue is no longer listed on Google, so its details cannot load.');
  assert.ok(!/try again/i.test(details.text), 'a retry cannot succeed, so the words must not suggest one');
  assert.strictEqual(detailCalls.length, 1);
  assert.strictEqual(charged(), 1);

  // The crowd card, opened in the same tap, and the client's retries of it.
  for (let i = 0; i < 3; i += 1) {
    const crowd = await get(`/api/crowd/${placeId}?localHour=20&localDay=5`);
    assert.strictEqual(crowd.status, 404, `a 502 here is retried by the client: ${crowd.text}`);
  }
  // And the detail sheet opened again later in the session.
  assert.strictEqual((await get(`/api/venues/details?place_id=${placeId}`)).status, 404);

  assert.strictEqual(detailCalls.length, 1, 'Google already said this id names nothing; asking again bought the same answer');
  assert.strictEqual(charged(), 1, 'a remembered answer costs the user none of their hourly venue lookups');

  const health = placesHealthStatus();
  assert.strictEqual(health.consecutiveFailures, 0,
    'NOT_FOUND is Google answering; counted as a failure it built the streak that mailed "Places is down"');
  assert.strictEqual(health.unhealthy, false);
  assert.ok(health.totalOk >= 1, 'the one real answer was recorded as health');
});

test('a remembered NOT_FOUND expires, so an id Google answered in error comes back', async () => {
  const placeId = uniqueId();
  goneIds.add(placeId);
  assert.strictEqual((await get(`/api/venues/details?place_id=${placeId}`)).status, 404);
  assert.strictEqual(placeDetailsCache.isGonePlace(placeId), true);

  goneIds.delete(placeId);
  placeDetailsCache.__test.ageGone(placeId, placeDetailsCache.GONE_PLACE_TTL);
  assert.strictEqual(placeDetailsCache.willCostUpstreamCall(placeId), true, 'an expired entry is a real call again, and is charged');
  const back = await get(`/api/venues/details?place_id=${placeId}`);
  assert.strictEqual(back.status, 200, back.text);
  assert.strictEqual(detailCalls.length, 2);
});

test('INVALID_ARGUMENT still counts as a Places failure and is never remembered, because a dead key looks like that', async () => {
  // Google answers a bad or rotated API key with 400 INVALID_ARGUMENT.
  for (let i = 0; i < 3; i += 1) {
    const placeId = uniqueId();
    failNextWith = { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } };
    failNextStatus = 400;
    const out = await get(`/api/venues/details?place_id=${placeId}`);
    assert.strictEqual(out.status, 502, out.text);
    assert.strictEqual(placeDetailsCache.isGonePlace(placeId), false);
  }
  assert.strictEqual(placeDetailsCache.__test.goneSize(), 0);
  const health = placesHealthStatus();
  assert.strictEqual(health.consecutiveFailures, 3);
  assert.strictEqual(health.unhealthy, true, 'three key refusals in a row is the outage, and must still alarm');
});

test('Birdie asking about a retired id is told the venue is not found, and that is recorded as health', async () => {
  const { executeTool } = require('../routes/ai').__testables;
  const placeId = uniqueId();
  goneIds.add(placeId);
  for (let i = 0; i < 3; i += 1) {
    const out = await executeTool('get_crowd_prediction', { place_id: placeId }, 7, {});
    assert.deepStrictEqual(out, { error: 'Venue not found' });
  }
  const health = placesHealthStatus();
  assert.strictEqual(health.consecutiveFailures, 0,
    'an id the model carried from an old conversation is not Places being down');
  assert.strictEqual(health.unhealthy, false);
});

const notAPlaceId = (placeId) => ({ error: { code: 400, status: 'INVALID_ARGUMENT', message: `Not a valid Place ID: ${placeId}` } });

test('an id Google says is not a valid place id is answered like a retired one, and is not an outage', async () => {
  for (let i = 0; i < 3; i += 1) {
    const placeId = uniqueId();
    failNextWith = notAPlaceId(placeId);
    failNextStatus = 400;
    const out = await get(`/api/venues/details?place_id=${placeId}`);
    assert.strictEqual(out.status, 404, `a 502 invites a retry that cannot succeed: ${out.text}`);
    assert.strictEqual(placeDetailsCache.isGonePlace(placeId), true,
      'an id that does not decode will not decode on the next tap either');
  }
  const health = placesHealthStatus();
  assert.strictEqual(health.consecutiveFailures, 0);
  assert.strictEqual(health.unhealthy, false);
});

test('Birdie refuses an id no place id could be before it charges or calls anything', async () => {
  const { executeTool } = require('../routes/ai').__testables;
  for (const bad of ['The Shared Payload', '', 'abc', 'x/../../places:searchText', 42, null, undefined]) {
    const out = await executeTool('get_crowd_prediction', { place_id: bad }, 7, {});
    assert.deepStrictEqual(out, { error: 'That venue id is not usable.' }, String(bad));
  }
  assert.strictEqual(detailCalls.length, 0, 'a venue name is not a place id, and Google can only refuse it');
  assert.strictEqual(charged(), 0, 'a refusal that made no call cost an hourly venue lookup');
  assert.strictEqual(placesHealthStatus().totalFailed, 0, 'a call never made was recorded as Places failing');
});

test('Birdie shares the retired-id memory with the venue cards, in both directions', async () => {
  const { executeTool } = require('../routes/ai').__testables;

  // Birdie is told first. One call and one charge, then the rest of the
  // conversation, and the card opened from it, cost nothing.
  const fromBirdie = uniqueId();
  goneIds.add(fromBirdie);
  for (let i = 0; i < 3; i += 1) {
    assert.deepStrictEqual(await executeTool('get_crowd_prediction', { place_id: fromBirdie }, 7, {}),
      { error: 'Venue not found' });
  }
  assert.strictEqual(detailCalls.length, 1, 'every Birdie turn about a retired id bought the same NOT_FOUND again');
  assert.strictEqual(charged(), 1);
  assert.strictEqual((await get(`/api/venues/details?place_id=${fromBirdie}`)).status, 404);
  assert.strictEqual(detailCalls.length, 1, 'the card asked Google about an id Birdie had just been told names nothing');
  assert.strictEqual(charged(), 1);

  // The card is told first, and Birdie never asks.
  const fromCard = uniqueId();
  goneIds.add(fromCard);
  assert.strictEqual((await get(`/api/crowd/${fromCard}?localHour=20&localDay=5`)).status, 404);
  assert.strictEqual(detailCalls.length, 2);
  assert.strictEqual(charged(), 2);
  assert.deepStrictEqual(await executeTool('get_crowd_prediction', { place_id: fromCard }, 7, {}),
    { error: 'Venue not found' });
  assert.strictEqual(detailCalls.length, 2, 'Birdie asked Google about an id the card had just been told names nothing');
  assert.strictEqual(charged(), 2, 'an answer from memory cost an hourly venue lookup');
});

test('Birdie inventing ids that do not decode is not a Places outage, and a dead key through it still is', async () => {
  const { executeTool } = require('../routes/ai').__testables;
  const ids = [uniqueId(), uniqueId(), uniqueId()];
  for (const placeId of ids) {
    failNextWith = notAPlaceId(placeId);
    failNextStatus = 400;
    assert.deepStrictEqual(await executeTool('get_crowd_prediction', { place_id: placeId }, 7, {}),
      { error: 'Venue not found' });
  }
  const health = placesHealthStatus();
  assert.strictEqual(health.consecutiveFailures, 0, 'three made-up ids in a row mailed "Places is down"');
  assert.strictEqual(health.unhealthy, false);
  for (const placeId of ids) assert.strictEqual(placeDetailsCache.isGonePlace(placeId), true);

  for (let i = 0; i < 3; i += 1) {
    failNextWith = {
      error: {
        code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
      },
    };
    failNextStatus = 400;
    const placeId = uniqueId();
    await executeTool('get_crowd_prediction', { place_id: placeId }, 7, {});
    assert.strictEqual(placeDetailsCache.isGonePlace(placeId), false, 'a dead key says nothing about the id');
  }
  assert.strictEqual(placesHealthStatus().unhealthy, true, 'a dead key through Birdie must still alarm');
});
