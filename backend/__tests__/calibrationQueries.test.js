// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'calibration-queries-test-secret';
// Captured at module load by routes/crowd.js.
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.WEATHER_API_KEY = 'test-weather-key';
delete process.env.PAYWALL_ENABLED;

// --- scripted pg fake -------------------------------------------------------
const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).slice(0, 120)}`));
}
pool.query = (sql, params) => dispatch(sql, params);

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => { req.user = { id: 1, name: 'Ava', role: 'user' }; next(); };

const weatherService = require('../services/weatherService');
weatherService.getWeather = async () => null;
weatherService.getForecast = async () => [];

// Per-place Google offset, so a venue can be put in another time zone.
let OFFSETS = {};

function place(id) {
  return {
    id,
    displayName: { text: id },
    formattedAddress: '1 Main St',
    rating: 4.2,
    userRatingCount: 300,
    priceLevel: 'PRICE_LEVEL_MODERATE',
    types: ['bar'],
    location: { latitude: 39.74, longitude: -104.98 },
    currentOpeningHours: { openNow: true, periods: [] },
    utcOffsetMinutes: OFFSETS[id] != null ? OFFSETS[id] : null,
  };
}

// What the neighbour searches return. `null` means the search failed the way
// Google actually fails: a non-2xx carrying an { error } body.
let NEARBY = [];
let NEARBY_FAILS = false;
const SEARCH_FAILURE = {
  ok: false,
  status: 429,
  json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
};

const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/v1/places:searchText')
   || u.startsWith('https://places.googleapis.com/v1/places:searchNearby')) {
    if (NEARBY_FAILS) return Promise.resolve(SEARCH_FAILURE);
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ places: NEARBY }) });
  }
  if (u.startsWith('https://places.googleapis.com/')) {
    const id = decodeURIComponent(u.split('/places/')[1] || '').split('?')[0];
    return Promise.resolve({ ok: true, status: 200, json: async () => place(id || 'PLACE_X') });
  }
  return realFetch(url, opts);
};
test.after(() => { global.fetch = realFetch; });

const crowdEngine = require('../services/crowdEngine');
const mlPredictor = require('../services/mlPredictor');
const { CALIBRATION_MAX_AGE_MS, MIN_CALIBRATION_REPORTERS } = crowdEngine;

// The model's answer, per place id, so the alternatives ranking can be set up
// as a tie that only calibration can break.
let SCORES = {};
const scoreFor = (v) => (SCORES[v?.place_id] != null ? SCORES[v.place_id] : 50);

mlPredictor.predictBusyness = async (v) => ({
  score: scoreFor(v),
  label: crowdEngine.getLabel(scoreFor(v)),
  confidence: 60,
  factors: {},
  dataSourcesUsed: ['ml_model'],
  predictionMethod: 'ml',
  modelVersion: 'test',
});
mlPredictor.predictHourlyForecast = async (v, _w, startHour, count) =>
  Array.from({ length: count || 12 }, (_, i) => {
    const h = ((startHour + i) % 24 + 24) % 24;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return { hour: `${h12} ${h < 12 ? 'AM' : 'PM'}`, score: scoreFor(v), label: 'Quiet' };
  });

const crowdRouter = require('../routes/crowd');
// Same round, same class of bug one file over — see PART 4.
delete process.env.VENUE_BILLING_ENABLED;
const venueDashboardRouter = require('../routes/venueDashboard');

const app = express();
app.use(express.json());
app.use('/api/crowd', crowdRouter);
app.use('/api/venue-dashboard', venueDashboardRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  NEARBY = [];
  NEARBY_FAILS = false;
  SCORES = {};
  OFFSETS = {};
  // The neighbour search is cached across requests, keyed on type and centre, and every
  // venue faked here shares one address and one type.
  crowdRouter.__test.clearCache();
});

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

function scriptFeedback(rows) {
  handlers = [
    [/FROM venue_feedback/, () => ({ rows })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}

const feedbackSql = () => log.find((q) => /FROM venue_feedback/.test(q.sql))?.sql;

// A verified report row as Postgres hands it back.
const DAY = 24 * 60 * 60 * 1000;
function report(level, userId, ageDays = 0) {
  return {
    crowd_level: level,
    predicted_score: 50,
    user_id: userId,
    created_at: new Date(Date.now() - ageDays * DAY),
  };
}

// Every calibration path in the file, driven end to end. Each entry runs the
// real route and returns the feedback SQL it issued.
const PATHS = [
  {
    name: 'GET /api/crowd/:placeId',
    run: async (suffix) => {
      const res = await call('GET', `/api/crowd/SINGLE_${suffix}?localHour=20&localDay=5`);
      assert.strictEqual(res.status, 200, res.text);
      return res;
    },
  },
  {
    name: 'POST /api/crowd/batch',
    run: async (suffix) => {
      const res = await call('POST', '/api/crowd/batch', {
        venues: [{ place_id: `BATCH_${suffix}`, location: { latitude: 39.74, longitude: -104.98 } }],
        localHour: 20,
        localDay: 5,
      });
      assert.strictEqual(res.status, 200, res.text);
      return res;
    },
  },
  {
    name: 'GET /api/crowd/:placeId/alternatives',
    run: async (suffix) => {
      const res = await call('GET', `/api/crowd/ALT_${suffix}/alternatives?localHour=20&localDay=5`);
      assert.strictEqual(res.status, 200, res.text);
      return res;
    },
  },
];


test('every calibration query selects the account and the age of the report', async () => {
  let i = 0;
  for (const path of PATHS) {
    scriptFeedback([]);
    log = [];
    await path.run(`COLS${i++}`);

    const sql = feedbackSql();
    assert.ok(sql, `${path.name} did not query venue_feedback at all`);
    const projection = sql.slice(0, sql.indexOf(' FROM '));
    // Without user_id every row is its own reporter, so one account clears the
    // three-reporter floor by itself. Without created_at nothing ages out.
    assert.match(projection, /\buser_id\b/, `${path.name}: no user_id in the projection — the per-account dedupe is a no-op`);
    assert.match(projection, /\bcreated_at\b/, `${path.name}: no created_at in the projection — the recency window is a no-op`);
    // The presence filter this all sits downstream of.
    assert.match(sql, /verified = true/, `${path.name}: unverified reports must not reach calibration`);
  }
});

test('every calibration query bounds the age in SQL, at the window the engine enforces', async () => {
  let i = 0;
  for (const path of PATHS) {
    scriptFeedback([]);
    log = [];
    await path.run(`AGE${i++}`);

    const sql = feedbackSql();
    const m = sql.match(/created_at > NOW\(\) - INTERVAL '(\d+) days'/);
    assert.ok(m, `${path.name}: the age bound must be in the WHERE clause, not only in JavaScript`);
    // One window, two languages. A SQL literal and a JS constant that mean the
    // same thing are the pair most likely to drift, so they are compared.
    assert.strictEqual(
      Number(m[1]) * DAY,
      CALIBRATION_MAX_AGE_MS,
      `${path.name}: SQL asks for ${m[1]} days, crowdEngine enforces ${CALIBRATION_MAX_AGE_MS / DAY}`
    );
  }
});

test('bounding the age in SQL did not cost the (day, hour) window its parameters', async () => {
  // The interval is a literal rather than a bind parameter on purpose: the window pairs
  // are $2..$7 on every one of these queries and other tests read them positionally.
  scriptFeedback([]);
  await PATHS[0].run('PARAMS');
  const fb = log.find((q) => /FROM venue_feedback/.test(q.sql));
  assert.strictEqual(fb.params.length, 7);
  assert.match(fb.sql, /\(day_of_week, hour\) IN/);
});


test('the single-venue read spends its 50-row budget on 50 different reporters', async () => {
  scriptFeedback([]);
  await PATHS[0].run('LIMIT');
  const sql = feedbackSql();

  // buildCalibrationAdjustment keeps exactly one report per account, so any extra row
  // from an account already in the result is a row the caller will throw away.
  assert.match(sql, /DISTINCT ON \(user_id\)/,
    'LIMIT 50 must be 50 reporters, not 50 rows one account can own');
  assert.match(sql, /ORDER BY user_id, created_at DESC/,
    'the row kept per account must be that account\'s newest report');
  assert.match(sql, /LIMIT 50/);
});


test('one account filing repeatedly is one reporter on the batch list too', async () => {
  // The batch list is the score printed beside every venue in a vote list, so it is the
  // surface a determined account would actually aim at.
  SCORES.BATCH_SYBIL = 20;
  scriptFeedback([
    { venue_place_id: 'BATCH_SYBIL', ...report(3, 777, 0) },
    { venue_place_id: 'BATCH_SYBIL', ...report(3, 777, 1) },
    { venue_place_id: 'BATCH_SYBIL', ...report(3, 777, 2) },
    { venue_place_id: 'BATCH_SYBIL', ...report(3, 777, 3) },
  ]);

  const res = await call('POST', '/api/crowd/batch', {
    venues: [{ place_id: 'BATCH_SYBIL', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 20,
    localDay: 5,
  });

  assert.strictEqual(res.status, 200, res.text);
  const p = res.body.predictions[0];
  assert.strictEqual(p.calibration.reportCount, 1, 'four rows from one account are one opinion');
  assert.strictEqual(p.calibration.feedbackUsed, false);
  assert.strictEqual(p.score, 20, 'one account must not move a venue in the list');
});

test('three real reporters still move the batch list', async () => {
  // The floor is a floor, not an off switch: the same four rows from three
  // accounts do move the number.
  SCORES.BATCH_REAL = 20;
  scriptFeedback([
    { venue_place_id: 'BATCH_REAL', ...report(3, 801) },
    { venue_place_id: 'BATCH_REAL', ...report(3, 802) },
    { venue_place_id: 'BATCH_REAL', ...report(3, 803) },
  ]);

  const res = await call('POST', '/api/crowd/batch', {
    venues: [{ place_id: 'BATCH_REAL', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 20,
    localDay: 5,
  });

  const p = res.body.predictions[0];
  assert.strictEqual(p.calibration.reportCount, MIN_CALIBRATION_REPORTERS);
  assert.strictEqual(p.calibration.feedbackUsed, true);
  assert.ok(p.score > 20, 'three verified reporters are evidence');
});

test('a stale report does not vote on the batch list', async () => {
  // The SQL would not have returned this row; the engine drops it anyway, so
  // the two halves of the window agree.
  SCORES.BATCH_STALE = 20;
  scriptFeedback([
    { venue_place_id: 'BATCH_STALE', ...report(3, 811, 400) },
    { venue_place_id: 'BATCH_STALE', ...report(3, 812, 400) },
    { venue_place_id: 'BATCH_STALE', ...report(3, 813, 400) },
  ]);

  const res = await call('POST', '/api/crowd/batch', {
    venues: [{ place_id: 'BATCH_STALE', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 20,
    localDay: 5,
  });

  const p = res.body.predictions[0];
  assert.strictEqual(p.calibration.reportCount, 0);
  assert.strictEqual(p.score, 20);
});

test('one account cannot promote a neighbour into "less crowded nearby"', async () => {
  // The alternatives list compares the target's CALIBRATED score against each
  // neighbour's.
  SCORES.ALT_TARGET = 50;
  SCORES.ALT_NEIGHBOUR = 50;
  NEARBY = [{
    ...place('ALT_NEIGHBOUR'),
    displayName: { text: 'Next Door' },
  }];
  scriptFeedback(Array.from({ length: 6 }, (_, i) => ({
    venue_place_id: 'ALT_TARGET',
    ...report(3, 777, i),
  })));

  const res = await call('GET', '/api/crowd/ALT_TARGET/alternatives?localHour=20&localDay=5');

  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.currentVenue.score, 50, 'six rows from one account are one opinion');
  assert.deepStrictEqual(res.body.alternatives, []);
});

test('the alternatives list looks up reports on the venue\'s clock, not the viewer\'s', async () => {
  // The reports that calibrate a venue are stored per (day_of_week, hour), so the clock
  // this route reads decides which bucket it asks for.
  const now = new Date();
  // Put the venue at 2 AM whatever the viewer says, and the viewer says 8 PM.
  const wrapped = (((2 - now.getUTCHours()) * 60) + 1440) % 1440;
  const offset = wrapped > 840 ? wrapped - 1440 : wrapped;
  OFFSETS.ALT_ABROAD = offset;
  scriptFeedback([]);

  const res = await call('GET', '/api/crowd/ALT_ABROAD/alternatives?localHour=20&localDay=5');
  assert.strictEqual(res.status, 200, res.text);

  const fb = log.find((q) => /FROM venue_feedback/.test(q.sql));
  const hours = [fb.params[2], fb.params[4], fb.params[6]];
  // ±1 for a UTC hour that ticks over mid-test; the point is that 20 is gone.
  assert.ok(hours.includes(2) || hours.includes(3),
    `expected the venue's own hour in the window, got ${hours.join(',')}`);
  assert.ok(!hours.includes(20),
    'the viewer\'s hour must not decide which reports calibrate a venue abroad');
});

// Found by re-auditing the same three files for the same shape of mistake: a result that
// looks like an answer but is really a swallowed failure.

test('a failed neighbour search is not published as "nothing quieter nearby"', async () => {
  SCORES.ALT_UPSTREAM = 90;
  NEARBY_FAILS = true;
  scriptFeedback([]);

  const res = await call('GET', '/api/crowd/ALT_UPSTREAM/alternatives?localHour=20&localDay=5');

  // An empty alternatives array is this endpoint's way of saying "we looked and
  // everywhere near you is busier", which is a real claim about a real place.
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.unavailable, true);
  assert.ok(!('alternatives' in res.body));
});

// --- the competitive strip, same shape ---------------------------------------

const VERIFIED_CTX = { id: 5, google_place_id: 'STRIP_PLACE', verified: true };
function scriptVenueCtx() {
  handlers = [
    [/FROM venue_profiles WHERE user_id/, () => ({ rows: [VERIFIED_CTX] })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}

test('a failed competitor search does not tell an owner the street is empty', async () => {
  NEARBY_FAILS = true;
  scriptVenueCtx();

  const res = await call('GET', '/api/venue-dashboard/strip');

  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.available, false, 'an outage was served as "no competitors nearby"');
  assert.ok(!('competitors' in res.body));

  // And it must not be remembered.
  NEARBY_FAILS = false;
  NEARBY = [];
  scriptVenueCtx();
  const retry = await call('GET', '/api/venue-dashboard/strip');
  assert.strictEqual(retry.body.available, true, 'the failure was cached; the retry never reached Google');
});
