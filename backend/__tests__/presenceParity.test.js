// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'presence-parity-test-secret';
// Captured at module load by both routers.
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.WEATHER_API_KEY = 'test-weather-key';
delete process.env.PAYWALL_ENABLED;
delete process.env.VENUE_BILLING_ENABLED;

// --- scripted pg fake -------------------------------------------------------
const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, raw: String(sql), params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${flat.slice(0, 140)}`));
}
pool.query = (sql, params) => dispatch(sql, params);

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

// Destructured at load by both routers.
const weatherService = require('../services/weatherService');
weatherService.getWeather = async () => null;
weatherService.getForecast = async () => [];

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
    utcOffsetMinutes: null,
  };
}

let NEARBY = [];
let fetched = [];
// How the neighbour search answers. The default is a real, successful search.
let SEARCH_RESPONSE = null;
// 'details' | 'search' — makes that Google call REJECT, the way an
// upstreamSignal timeout or a dropped socket does.
let FETCH_THROWS = null;
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/')) fetched.push(u);
  if (u.startsWith('https://places.googleapis.com/v1/places:searchText')
   || u.startsWith('https://places.googleapis.com/v1/places:searchNearby')) {
    if (FETCH_THROWS === 'search') {
      const e = new Error('The operation was aborted due to timeout');
      e.name = 'TimeoutError';
      return Promise.reject(e);
    }
    if (SEARCH_RESPONSE) return Promise.resolve(SEARCH_RESPONSE);
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ places: NEARBY }) });
  }
  if (FETCH_THROWS === 'details' && u.startsWith('https://places.googleapis.com/')) {
    const e = new Error('The operation was aborted due to timeout');
    e.name = 'TimeoutError';
    return Promise.reject(e);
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

// Called through the module object by the routes, so they can be stubbed here.
mlPredictor.predictBusyness = async () => ({
  score: 45,
  label: crowdEngine.getLabel(45),
  confidence: 60,
  factors: {},
  dataSourcesUsed: ['ml_model'],
  predictionMethod: 'ml',
  modelVersion: 'test',
});
mlPredictor.predictHourlyForecast = async (_v, _w, startHour, count) =>
  Array.from({ length: count || 12 }, (_, i) => {
    const h = ((startHour + i) % 24 + 24) % 24;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const score = i === 0 ? 30 : 30 + i;
    return { hour: `${h12} ${h < 12 ? 'AM' : 'PM'}`, score, label: crowdEngine.getLabel(score) };
  });

const crowdRouter = require('../routes/crowd');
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
  fetched = [];
  SEARCH_RESPONSE = null;
  FETCH_THROWS = null;
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  delete process.env.PAYWALL_ENABLED;
  // The neighbour search is cached across requests, keyed on type and centre, and every
  // venue faked here shares one address and one type.
  crowdRouter.__test.clearCache();
});

async function call(method, path_, body) {
  const res = await realFetch(base + path_, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

const ran = (re) => log.filter((q) => re.test(q.sql));


const FEEDBACK_SOURCE = fs.readFileSync(require.resolve('../routes/feedback'), 'utf8');
const FEEDBACK_PRESENCE_SQL = (() => {
  const start = FEEDBACK_SOURCE.indexOf('const VERIFIED_PRESENCE_SQL = `');
  assert.ok(start >= 0, 'routes/feedback.js no longer defines VERIFIED_PRESENCE_SQL');
  const open = FEEDBACK_SOURCE.indexOf('`', start);
  const close = FEEDBACK_SOURCE.indexOf('`', open + 1);
  return FEEDBACK_SOURCE.slice(open + 1, close).replace(/\s+/g, ' ').trim();
})();

const REVIEW_BODY = { googlePlaceId: 'PLACE_PARITY', rating: 5 };
function scriptReview(visited) {
  handlers = [
    [/AS visited/, () => ({ rows: [{ visited }] })],
    [/INSERT INTO venue_reviews/, () => ({ rows: [{ id: 1, rating: 5 }] })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}

async function reviewPresenceSql() {
  scriptReview(true);
  log = [];
  const res = await call('POST', '/api/venue-dashboard/submit-review', REVIEW_BODY);
  assert.strictEqual(res.status, 201, res.text);
  const q = ran(/AS visited/)[0];
  assert.ok(q, 'submit-review no longer runs a presence check at all');
  return q.sql;
}

const { FREE_MONTHLY_FORECASTS, recordView } = require('../services/forecastUsage');
test('a review needs a flock somebody else accepted, exactly as feedback does', async () => {
  const sql = await reviewPresenceSql();

  const twoMembers = /SELECT COUNT\(\*\) FROM flock_members m WHERE m\.flock_id = f\.id AND m\.status = 'accepted' \) >= 2/;
  assert.match(
    sql.replace(/\s+/g, ' '),
    twoMembers,
    'a solo flock self-certifies a review: the two-accepted-members clause is gone'
  );
  assert.match(
    FEEDBACK_PRESENCE_SQL,
    twoMembers,
    'routes/feedback.js lost the clause this file exists to keep in step with it'
  );

  // The rest of the conditions, asserted on BOTH statements in the same
  // assertion so neither can drift alone.
  for (const [name, re] of [
    ['signed taps only (migration 004 stores unsigned visits as nfc_unverified)', /checkin_source = 'nfc'/],
    ['an invitation nobody accepted is not attendance', /fm\.status = 'accepted'/],
    ['the flock must name the venue in question', /f\.venue_id = \$2/],
    ['a cancelled flock is an explicit "we did not go"', /f\.status IS DISTINCT FROM 'cancelled'/],
  ]) {
    assert.match(sql, re, `submit-review: ${name}`);
    assert.match(FEEDBACK_PRESENCE_SQL, re, `feedback.js: ${name}`);
  }
  // A blocklist would trust 'nfc_unverified' and 'gps', both self-asserted.
  assert.ok(!/<>\s*'manual'/.test(sql), 'the check-in signal became a blocklist');
});

test('the windows are still deliberately different, and in the documented direction', async () => {
  const sql = await reviewPresenceSql();

  const NOW_UTC = "(?:NOW\\(\\)|\\(NOW\\(\\) AT TIME ZONE '[Uu][Tt][Cc]'\\))";
  assert.match(sql, new RegExp(`created_at > ${NOW_UTC} - INTERVAL '30 days'`), 'the check-in window is no longer the review window');
  assert.match(sql, new RegExp(`f\\.event_time BETWEEN ${NOW_UTC} - INTERVAL '30 days'`), 'the flock window is no longer the review window');
  // ...and reviewing while you are still there works: feedback's 12-hour lead
  // is kept on the forward edge.
  assert.match(sql, new RegExp(`${NOW_UTC} \\+ INTERVAL '12 hours'`));

  // Feedback is a LIVE crowd report and keeps the tight windows.
  assert.match(FEEDBACK_PRESENCE_SQL, /created_at > NOW\(\) - INTERVAL '3 hours'/,
    'feedback.js widened its check-in window to match reviews; a live report is not a review');
  assert.ok(!/INTERVAL '30 days'/.test(FEEDBACK_PRESENCE_SQL),
    'feedback.js adopted the review windows');
});

test('the upsert escape hatch is review-only, and stays', async () => {
  const sql = await reviewPresenceSql();
  // feedback.js INSERTs, so it has no equivalent and must not grow one.
  assert.match(sql, /FROM venue_reviews WHERE user_id = \$1 AND google_place_id = \$2/,
    'you can no longer edit a review you already wrote');
  assert.ok(!/FROM venue_feedback/.test(FEEDBACK_PRESENCE_SQL),
    'feedback.js presence now trusts a previous report, which is circular');
});

test('a presence check that says no still refuses the review', async () => {
  scriptReview(false);
  const res = await call('POST', '/api/venue-dashboard/submit-review', REVIEW_BODY);
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.code, 'VISIT_REQUIRED');
  assert.strictEqual(ran(/INSERT INTO venue_reviews/).length, 0, 'the review was written anyway');
});


function scriptFeedback(rows) {
  handlers = [
    [/FROM venue_feedback/, () => ({ rows })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}
const feedbackSql = () => log.find((q) => /FROM venue_feedback/.test(q.sql))?.sql;

const CALIBRATION_PATHS = [
  {
    name: 'GET /api/crowd/:placeId',
    budgeted: true, // carries LIMIT 50
    run: (suffix) => call('GET', `/api/crowd/SINGLE_${suffix}?localHour=20&localDay=5`),
  },
  {
    name: 'POST /api/crowd/batch',
    budgeted: false,
    run: (suffix) => call('POST', '/api/crowd/batch', {
      venues: [{ place_id: `BATCH_${suffix}`, location: { latitude: 39.74, longitude: -104.98 } }],
      localHour: 20,
      localDay: 5,
    }),
  },
  {
    name: 'GET /api/crowd/:placeId/alternatives',
    budgeted: false,
    run: (suffix) => call('GET', `/api/crowd/ALT_${suffix}/alternatives?localHour=20&localDay=5`),
  },
];

test('a calibration read with a row budget must spend it on distinct reporters', async () => {
  // The rule, not the three current answers.
  let i = 0;
  for (const p of CALIBRATION_PATHS) {
    scriptFeedback([]);
    log = [];
    const res = await p.run(`BUDGET${i++}`);
    assert.strictEqual(res.status, 200, res.text);

    const sql = feedbackSql();
    assert.ok(sql, `${p.name} did not query venue_feedback at all`);
    const hasLimit = /\bLIMIT\b/.test(sql);
    const hasDedupe = /DISTINCT ON \(\s*user_id\s*\)/.test(sql);
    if (hasLimit) {
      assert.ok(hasDedupe,
        `${p.name}: this query caps its rows but does not dedupe reporters in SQL, so the cap can be filled by one account`);
      assert.match(sql, /ORDER BY user_id, created_at DESC/,
        `${p.name}: the row kept per account must be that account's newest report`);
    }
    // And the current shape, so a LIMIT appearing on an un-deduped read is a
    // failure here rather than a silent regression somewhere downstream.
    assert.strictEqual(hasLimit, p.budgeted,
      `${p.name}: the row budget changed — re-read the invariant note in routes/crowd.js before updating this`);
  }
});

test('no calibration row can arrive without an account attached to it', () => {
  // The other leg the batch/alternatives reasoning stands on.
  const sqlDir = path.join(__dirname, '..', 'migrations');
  const files = [
    ...fs.readdirSync(sqlDir).filter((f) => f.endsWith('.sql')).map((f) => path.join(sqlDir, f)),
    path.join(__dirname, '..', 'database', 'schema.sql'),
  ].filter((f) => fs.existsSync(f));

  let sawDefinition = false;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');

    const create = text.match(/CREATE TABLE IF NOT EXISTS venue_feedback\s*\(([\s\S]*?)\n\s*\);/);
    if (create) {
      sawDefinition = true;
      assert.match(
        create[1].replace(/\s+/g, ' '),
        /user_id INTEGER REFERENCES users\(id\) ON DELETE CASCADE/,
        `${path.basename(file)}: venue_feedback.user_id must CASCADE, or deleted accounts become unattributable voters`
      );
    }

    // Nothing may re-point the column later either.
    for (const alter of text.match(/ALTER TABLE\s+venue_feedback[^;]*/gi) || []) {
      assert.ok(!/user_id/i.test(alter),
        `${path.basename(file)}: a migration alters venue_feedback.user_id — re-check the NULL-reporter argument in routes/crowd.js`);
    }
  }
  assert.ok(sawDefinition, 'venue_feedback is no longer created by any migration; this guard is looking at nothing');
});


// The fields the meter sells.
const PREMIUM_FIELDS = ['bestTime', 'hourly', 'peak', 'bestHour', 'bestIndex', 'bestIsNow'];
// CROWD_FIELDS must be null or absent on it; FACT_FIELDS are the venue's own facts and
// must survive, or the card would lose its name and hours.
const CROWD_FIELDS = ['score', 'label', 'capacity', 'waitEstimate', 'confidence', 'rawEngineScore',
  'confidenceMeasurement', 'calibration', 'baselineData', 'ownerReport', 'factors', 'supported',
  'confidenceBasis', 'confidenceMeans', 'predictionMethod'];
const FACT_FIELDS = ['name', 'isOpen', 'hoursToday'];

function scriptMeter({ premium }) {
  handlers = [
    [/SELECT is_premium\b[\s\S]*?\bFROM users\b/, () => ({ rows: [{ is_premium: premium }] })],
    [/FROM venue_feedback/, () => ({ rows: [] })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}

// A fresh user id per test: forecastUsage is a process-wide in-memory meter.
let nextMeterUser = 90000;
const meterUser = () => { CURRENT_USER = { id: ++nextMeterUser, name: 'Meter', role: 'user' }; };

test('with the paywall dormant nothing is metered and nothing is stripped', async () => {
  meterUser();
  scriptMeter({ premium: false });
  const res = await call('GET', '/api/crowd/PW_OFF?localHour=20&localDay=5');
  assert.strictEqual(res.status, 200, res.text);
  assert.ok(!('forecastAccess' in res.body), 'the dormant paywall announced itself to the client');
  assert.strictEqual(typeof res.body.bestIsNow, 'boolean');
  assert.ok(res.body.hourly.length > 0);
});

test('a spent allowance covers the whole card for a new venue, and an opened venue stays open', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  scriptMeter({ premium: false });

  // Burn the month's allowance on distinct venues.
  let open = null;
  for (let i = 1; i <= 3; i++) {
    const res = await call('GET', `/api/crowd/PW_METER_${i}?localHour=20&localDay=5`);
    assert.strictEqual(res.status, 200, res.text);
    assert.strictEqual(res.body.forecastAccess.locked, false);
    assert.strictEqual(res.body.forecastAccess.remaining, FREE_MONTHLY_FORECASTS - i, `view ${i} did not consume the meter`);
    if (i === 1) open = res.body;
  }
  const again = await call('GET', '/api/crowd/PW_METER_1?localHour=20&localDay=5');
  assert.strictEqual(again.body.forecastAccess.remaining, FREE_MONTHLY_FORECASTS - 3, 're-opening a venue spent the allowance');
  for (let i = 4; i <= FREE_MONTHLY_FORECASTS; i++) recordView(CURRENT_USER.id, `PW_METER_${i}`);

  // The test only means something if the open response HAD the answer.
  assert.ok(open.bestTime, 'the unlocked card named no best time; this comparison proves nothing');
  assert.ok(open.hourly.length > 0);
  assert.strictEqual(typeof open.bestIsNow, 'boolean');

  const lockedRes = await call('GET', `/api/crowd/PW_METER_${FREE_MONTHLY_FORECASTS + 1}?localHour=20&localDay=5`);
  assert.strictEqual(lockedRes.status, 200, lockedRes.text);
  const locked = lockedRes.body;
  assert.strictEqual(locked.forecastAccess.locked, true);
  assert.strictEqual(locked.forecastAccess.remaining, 0);

  for (const field of PREMIUM_FIELDS) {
    const v = locked[field];
    const emptied = v === null || (Array.isArray(v) && v.length === 0);
    assert.ok(emptied,
      `a locked forecast still ships \`${field}\` = ${JSON.stringify(v)} — frontend gating is cosmetic, so this is sold and given away`);
  }
  // ...and so is every reading of the live half. The dial is covered too: a
  // spent month shows no crowd number for a venue it has not opened.
  for (const field of CROWD_FIELDS) {
    const v = locked[field];
    assert.ok(v === null || v === undefined, `a locked card still ships \`${field}\` = ${JSON.stringify(v)}`);
  }
  // The venue's own facts stay, so the card is still a card.
  for (const field of FACT_FIELDS) {
    assert.ok(locked[field] !== undefined && locked[field] !== null, `the locked card lost the fact \`${field}\``);
  }
  assert.ok(Number.isFinite(open.score), 'the open card had no score; this comparison proves nothing');

  // A venue this account opened before the month ran out is not covered.
  const reopened = (await call('GET', '/api/crowd/PW_METER_1?localHour=20&localDay=5')).body;
  assert.strictEqual(reopened.forecastAccess.locked, false);
  assert.strictEqual(reopened.score, open.score);
  assert.ok(reopened.bestTime, 'an opened venue lost its forecast when the month ran out');
});

test('a Pro subscriber is never metered', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  scriptMeter({ premium: true });

  for (let i = 0; i < 12; i++) {
    const res = await call('GET', '/api/crowd/PW_PRO?localHour=20&localDay=5');
    assert.strictEqual(res.status, 200, res.text);
    assert.deepStrictEqual(res.body.forecastAccess, { locked: false, remaining: null, limit: null });
    assert.ok(res.body.bestTime, 'a paying subscriber lost the forecast');
  }
});

test('list previews do not spend the single-venue allowance', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  scriptMeter({ premium: false });
  NEARBY = [place('PW_NEIGHBOUR')];

  // The batch list and the alternatives strip both run the same predictor, but neither is
  // the detail view the meter is denominated in, and neither returns a best time.
  const batch = await call('POST', '/api/crowd/batch', {
    venues: [{ place_id: 'PW_BATCH', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 20,
    localDay: 5,
  });
  assert.strictEqual(batch.status, 200, batch.text);
  const alts = await call('GET', '/api/crowd/PW_ALT/alternatives?localHour=20&localDay=5');
  assert.strictEqual(alts.status, 200, alts.text);

  const first = await call('GET', '/api/crowd/PW_FIRST?localHour=20&localDay=5');
  assert.strictEqual(first.body.forecastAccess.remaining, FREE_MONTHLY_FORECASTS - 1,
    'a preview consumed the forecast meter');
});

// Express percent-decodes a path parameter before the route sees it, so
// `/api/crowd/x%2F..%2Fy` arrives as the string `x/../y`.

const placesPathOf = (url) => new URL(url).pathname;

// Shaped per utils/places.PLACE_ID_RE, so it gets through to Google.
const LEGIT_PLACE_ID = 'ChIJN1t_tDeuEmsRUsoyG83frY4';

const placeDetailsCache = require('../services/placeDetailsCache');

test('a place id cannot walk out of /v1/places/ on the crowd card', async () => {
  placeDetailsCache.__test.reset();
  scriptFeedback([]);
  // Encoded on the wire, decoded by Express into a traversal.
  const res = await call('GET', '/api/crowd/AAAAAA%2F..%2F..%2Fv1%3Aescape?localHour=20&localDay=5');
  assert.strictEqual(res.status, 400, res.text);
  assert.strictEqual(fetched.filter((u) => u.includes('/v1/places/')).length, 0,
    'a paid Google call was spent on an id that cannot be real');

  // And an id that IS shaped still becomes exactly one segment.
  fetched.length = 0;
  placeDetailsCache.__test.reset();
  scriptFeedback([]);
  const ok = await call('GET', `/api/crowd/${LEGIT_PLACE_ID}?localHour=20&localDay=5`);
  assert.ok(ok.status === 200 || ok.status === 502, ok.text);
  const details = fetched.filter((u) => u.includes('/v1/places/'));
  assert.ok(details.length > 0, 'the route never called Google, so this proves nothing');
  for (const u of details) {
    const segments = placesPathOf(u).split('/').filter(Boolean);
    // /v1/places/<id> and nothing more.
    assert.deepStrictEqual(segments.slice(0, 2), ['v1', 'places']);
    assert.strictEqual(segments.length, 3, `a place id became extra path segments: ${placesPathOf(u)}`);
  }
});

test('a place id cannot walk out of /v1/places/ on the alternatives list', async () => {
  placeDetailsCache.__test.reset();
  scriptFeedback([]);
  // Two `..` segments, so an unencoded id escapes /v1/places/ entirely.
  const res = await call('GET', '/api/crowd/BBBBBB%2F..%2F..%2Fv1%3Aescape/alternatives?localHour=20&localDay=5');
  assert.strictEqual(res.status, 400, res.text);
  assert.strictEqual(fetched.filter((x) => x.includes('/v1/places/')).length, 0,
    'a paid Google call was spent on an id that cannot be real');

  fetched.length = 0;
  placeDetailsCache.__test.reset();
  scriptFeedback([]);
  const ok = await call('GET', `/api/crowd/${LEGIT_PLACE_ID}/alternatives?localHour=20&localDay=5`);
  assert.ok(ok.status === 200 || ok.status === 502, ok.text);
  const details = fetched.filter((x) => x.includes('/v1/places/'));
  assert.ok(details.length > 0, 'the route never called Google, so this proves nothing');
  for (const u of details) {
    assert.strictEqual(placesPathOf(u).split('/').filter(Boolean).length, 3, u);
    assert.strictEqual(new URL(u).search, '', `a place id injected a query string: ${u}`);
  }
});


function scriptStripCtx(placeId) {
  handlers = [
    [/FROM venue_profiles WHERE user_id/, () => ({ rows: [{ id: 5, google_place_id: placeId, verified: true }] })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
}

for (const [name, response] of [
  ['a non-2xx carrying no error envelope', { ok: false, status: 503, json: async () => ({}) }],
  ['a body that is not JSON at all', { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } }],
]) {
  test(`${name} is not "the street is empty"`, async () => {
    SEARCH_RESPONSE = response;
    const placeId = `STRIP_${response.status}`;
    scriptStripCtx(placeId);

    const res = await call('GET', '/api/venue-dashboard/strip');
    assert.strictEqual(res.status, 200, res.text);
    assert.strictEqual(res.body.available, false, 'an outage was served as "no competitors nearby"');
    assert.ok(!('competitors' in res.body));

    SEARCH_RESPONSE = null;
    NEARBY = [];
    scriptStripCtx(placeId);
    const retry = await call('GET', '/api/venue-dashboard/strip');
    assert.strictEqual(retry.body.available, true, 'the failure was cached; the retry never reached Google');
  });
}

test('a venue owner cannot point the dashboard at another Google endpoint', async () => {
  // google_place_id is whatever the owner typed into Edit Profile; nothing on
  // that write path constrains it to utils/places.isPlaceIdShaped.
  handlers = [
    [/FROM venue_profiles WHERE user_id/, () => ({ rows: [{ id: 5, google_place_id: 'CCCCCC/../../escape', verified: true }] })],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
  const res = await call('GET', '/api/venue-dashboard/intelligence');
  assert.strictEqual(res.status, 200, res.text);

  const details = fetched.filter((u) => u.includes('/v1/places/'));
  assert.ok(details.length > 0, 'the route never called Google, so this proves nothing');
  for (const u of details) {
    assert.strictEqual(placesPathOf(u).split('/').filter(Boolean).length, 3, u);
  }
});

// utils/upstream.js puts a deadline on every Places call, so an abort REJECTING the fetch
// is a designed outcome, not a freak one.

test('a timed-out Place Details is a 502, not "this server is broken"', async () => {
  scriptFeedback([]);
  FETCH_THROWS = 'details';
  const res = await call('GET', '/api/crowd/TIMEOUT_CARD?localHour=20&localDay=5');
  assert.strictEqual(res.status, 502, res.text);
});

test('a timed-out neighbour search is a 502, and never an empty alternatives list', async () => {
  scriptFeedback([]);
  FETCH_THROWS = 'search';
  const res = await call('GET', '/api/crowd/TIMEOUT_ALTS/alternatives?localHour=20&localDay=5');
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.unavailable, true);
  // An empty `alternatives` array is a claim about a real place ("we looked,
  // nothing near you is quieter"). A timeout is not that claim.
  assert.ok(!('alternatives' in res.body));
});

// The two are cached separately now, and these pin both halves.

test('two people asking the same neighbourhood buy one Google search', async () => {
  scriptFeedback([]);
  NEARBY = [{ ...place('ALT_NEIGHBOUR') }];

  const first = await call('GET', '/api/crowd/ALT_COSTED/alternatives?localHour=20&localDay=5');
  assert.strictEqual(first.status, 200, first.text);
  const searches = () => fetched.filter((u) => u.includes(':searchText')).length;
  assert.strictEqual(searches(), 1, 'the first request never searched; this would prove nothing');

  const second = await call('GET', '/api/crowd/ALT_COSTED/alternatives?localHour=20&localDay=5');
  assert.strictEqual(second.status, 200, second.text);
  assert.strictEqual(searches(), 1,
    'the same neighbourhood was bought from Google twice; an owner with a live reading makes this happen all day');
});

test('a refused neighbour search is never cached as a list of venues', async () => {
  // The distinction that matters: a zero-result search is an answer and may be
  // remembered, a 429 is not and must not be.
  scriptFeedback([]);
  SEARCH_RESPONSE = { ok: false, status: 429, json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED' } }) };
  const down = await call('GET', '/api/crowd/ALT_REFUSED/alternatives?localHour=20&localDay=5');
  assert.strictEqual(down.status, 502, down.text);

  SEARCH_RESPONSE = null;
  NEARBY = [];
  const retry = await call('GET', '/api/crowd/ALT_REFUSED/alternatives?localHour=20&localDay=5');
  assert.strictEqual(retry.status, 200, 'the refusal was cached and outlived the outage');
});


const spendMonthExcept = (uid, kept) => {
  for (const id of kept) recordView(uid, id);
  for (let i = kept.length; i < FREE_MONTHLY_FORECASTS; i++) recordView(uid, `SPENT_${uid}_${i}`);
};
const batchBody = (ids) => ({
  venues: ids.map((id) => (id
    ? { place_id: id, name: id, location: { latitude: 39.74, longitude: -104.98 } }
    : { name: 'No id', location: { latitude: 39.74, longitude: -104.98 } })),
  localHour: 20,
  localDay: 5,
});
const WITHHELD = ['score', 'label', 'confidence', 'confidenceMeasurement', 'ownerReport',
  'calibration', 'baselineData', 'rawEngineScore'];

test('a spent month withholds list numbers for every venue it has not opened, and records no serve for them', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  scriptMeter({ premium: false });
  spendMonthExcept(CURRENT_USER.id, ['PW_SEEN']);

  const res = await call('POST', '/api/crowd/batch', batchBody(['PW_SEEN', 'PW_NEW', null]));
  assert.strictEqual(res.status, 200, res.text);
  const byId = Object.fromEntries(res.body.predictions.map((p) => [p.placeId || 'none', p]));
  assert.ok(Number.isFinite(byId.PW_SEEN.score), 'a venue opened this month lost its number on the list');
  assert.ok(byId.PW_SEEN.label);
  for (const key of ['PW_NEW', 'none']) {
    const row = byId[key];
    assert.ok(row, `the ${key} row vanished instead of being withheld`);
    assert.strictEqual(row.crowdLocked, true);
    for (const field of WITHHELD) {
      assert.ok(row[field] === null || row[field] === undefined, `a withheld ${key} row still ships ${field}`);
    }
  }
  const served = ran(/INSERT INTO served_predictions/).map((q) => JSON.stringify(q.params));
  assert.ok(served.some((p) => p.includes('PW_SEEN')), 'the shown number was not recorded; this check proves nothing');
  assert.ok(!served.some((p) => p.includes('PW_NEW')), 'a withheld number was recorded as served');
});

test('a month not yet spent, a Pro subscriber and a dormant paywall all see every list number', async () => {
  const cases = [
    ['free, month not spent', () => { process.env.PAYWALL_ENABLED = 'true'; meterUser(); scriptMeter({ premium: false }); }],
    ['Pro, month spent', () => {
      process.env.PAYWALL_ENABLED = 'true'; meterUser(); scriptMeter({ premium: true });
      spendMonthExcept(CURRENT_USER.id, []);
    }],
    ['paywall off, month spent', () => {
      delete process.env.PAYWALL_ENABLED; meterUser(); scriptMeter({ premium: false });
      spendMonthExcept(CURRENT_USER.id, []);
    }],
  ];
  for (const [name, setup] of cases) {
    setup();
    const res = await call('POST', '/api/crowd/batch', batchBody(['PW_ANY']));
    assert.strictEqual(res.status, 200, `${name}: ${res.text}`);
    const row = res.body.predictions[0];
    assert.ok(Number.isFinite(row.score), `${name}: a list number was withheld`);
    assert.ok(!row.crowdLocked, `${name}: the row was marked withheld`);
  }
});

test('a plan lookup that fails withholds list numbers for that request instead of failing open or erroring', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  handlers = [
    [/SELECT is_premium\b[\s\S]*?\bFROM users\b/, () => { throw new Error('connection terminated unexpectedly'); }],
    [/[\s\S]*/, () => ({ rows: [] })],
  ];
  const batch = await call('POST', '/api/crowd/batch', batchBody(['PW_BLIP']));
  assert.strictEqual(batch.status, 200, 'the map behind a background refresh must not get an error');
  assert.strictEqual(batch.body.predictions[0].crowdLocked, true);
  assert.strictEqual(batch.body.predictions[0].score, null, 'an unknown plan was shown the number');

  const alts = await call('GET', '/api/crowd/PW_BLIP/alternatives?localHour=20&localDay=5');
  assert.strictEqual(alts.status, 200, alts.text);
  assert.deepStrictEqual(alts.body.alternatives, []);
});

test('a covered venue lists nothing quieter and buys no search; an opened one lists only opened neighbours', async (t) => {
  // The server's clock is held still for the whole case.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  process.env.PAYWALL_ENABLED = 'true';
  meterUser();
  scriptMeter({ premium: false });
  NEARBY = [place('PW_NEAR_NEW')];
  spendMonthExcept(CURRENT_USER.id, ['PW_ALT_SEEN', 'PW_NEAR_SEEN']);

  fetched = [];
  const covered = await call('GET', '/api/crowd/PW_ALT_NEW/alternatives?localHour=20&localDay=5');
  assert.strictEqual(covered.status, 200, covered.text);
  assert.deepStrictEqual(covered.body.alternatives, []);
  assert.strictEqual(covered.body.crowdLocked, true);
  assert.strictEqual(fetched.length, 0, 'a covered venue still paid Google for a neighbour search');

  // A cached list holding one opened and one unopened quieter neighbour.
  const serverNow = new Date();
  crowdRouter.__test.seedCache(`alt:PW_ALT_SEEN:${serverNow.getHours()}:${serverNow.getDay()}`, {
    currentVenue: { name: 'PW_ALT_SEEN', score: 60, label: 'Usually busy' },
    alternatives: [
      { placeId: 'PW_NEAR_NEW', name: 'PW_NEAR_NEW', score: 20, label: 'Usually quiet' },
      { placeId: 'PW_NEAR_SEEN', name: 'PW_NEAR_SEEN', score: 25, label: 'Usually quiet' },
    ],
  });
  const open = await call('GET', '/api/crowd/PW_ALT_SEEN/alternatives?localHour=20&localDay=5');
  assert.strictEqual(open.status, 200, open.text);
  assert.deepStrictEqual(open.body.alternatives.map((a) => a.placeId), ['PW_NEAR_SEEN'],
    'an unopened neighbour was listed with its number');

  // A Pro subscriber reading the same cached list sees all of it.
  meterUser();
  scriptMeter({ premium: true });
  const pro = await call('GET', '/api/crowd/PW_ALT_SEEN/alternatives?localHour=20&localDay=5');
  assert.strictEqual(pro.body.alternatives.length, 2);
});

// The public demo's whole cost story is its cache (see the header of
// routes/publicCrowd.js: "area searches 20 min").

const publicCrowdRouter = require('../routes/publicCrowd');
app.use('/api/public', publicCrowdRouter);

test('an empty area search is not re-bought from Google on every request', async () => {
  // No places at all — a real, successful, zero-result search.
  SEARCH_RESPONSE = { ok: true, status: 200, json: async () => ({ places: [] }) };
  const first = await call('GET', '/api/public/demo/venues?lat=1.11&lng=2.22&localHour=20&localDay=5');
  assert.strictEqual(first.status, 200, first.text);
  assert.deepStrictEqual(first.body, { venues: [] });
  const afterFirst = fetched.length;
  assert.ok(afterFirst > 0, 'the first request never reached Google, so this proves nothing');

  const second = await call('GET', '/api/public/demo/venues?lat=1.11&lng=2.22&localHour=20&localDay=5');
  assert.deepStrictEqual(second.body, { venues: [] });
  assert.strictEqual(fetched.length, afterFirst,
    'an empty area was bought from Google a second time; the cache is the demo\'s only cost control');
});

test('an upstream failure is still never cached', async () => {
  SEARCH_RESPONSE = { ok: false, status: 503, json: async () => ({}) };
  const down = await call('GET', '/api/public/demo/venues?lat=3.33&lng=4.44&localHour=20&localDay=5');
  assert.strictEqual(down.status, 503, down.text);

  SEARCH_RESPONSE = { ok: true, status: 200, json: async () => ({ places: [] }) };
  const retry = await call('GET', '/api/public/demo/venues?lat=3.33&lng=4.44&localHour=20&localDay=5');
  assert.strictEqual(retry.status, 200, 'the outage was cached');
});
