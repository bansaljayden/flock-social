// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { NO_MODEL } = require('./helpers/trainedModel');

process.env.JWT_SECRET = 'paid-call-budgets-test-secret';
// Captured at module load by badge / publicCrowd / venueSearch / crowd / ai.
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.WEATHER_API_KEY = 'test-weather-key';
// No live upstreams: predictions must never reach Ticketmaster.
delete process.env.TICKETMASTER_API_KEY;
delete process.env.PAYWALL_ENABLED;

// The clock is pinned to the middle of a UTC day (helpers/pinnedClock.js) before the
// ledger is loaded.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 6, 15, 12, 0, 0));
test.after(() => pinnedClock.restore());

// --- the real spending ledger ----------------------------------------------
const placesBudget = require('../utils/placesBudget');
const {
  allowPlacesSearch, allowGlobalPlacesCall, placesBudgetStatus, __resetPlacesBudget,
  GLOBAL_DAILY, PER_USER_HOURLY,
} = placesBudget;

// Spend the whole day the way ~200 real accounts would.
function exhaustGlobalBudget() {
  while (placesBudgetStatus(1).unauthRemaining > 0) {
    allowGlobalPlacesCall(Math.min(30, placesBudgetStatus(1).unauthRemaining));
  }
  let id = 900000;
  while (placesBudgetStatus(1).globalRemaining > 0) {
    const cost = Math.min(PER_USER_HOURLY, placesBudgetStatus(1).globalRemaining);
    assert.strictEqual(allowPlacesSearch(id++, cost), true, 'the reserve must be spendable by accounts');
  }
  assert.strictEqual(placesBudgetStatus(1).globalRemaining, 0);
}

// --- scripted pg ------------------------------------------------------------
const pool = require('../config/database');
let queries = [];
let handlers = [];
pool.query = (sql, params) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  queries.push({ sql: flat, params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) return Promise.resolve(fn(params || [], flat) || { rows: [], rowCount: 0 });
  }
  const stubbed = photoStoreStub(flat);
  return Promise.resolve(stubbed || { rows: [], rowCount: 0 });
};
function photoStoreStub(sql) {
  if (/DELETE FROM places_photo_cache/i.test(sql)) return { rows: [], rowCount: 0 };
  if (/FROM places_photo_cache/i.test(sql)) return { rows: [], rowCount: 0 };
  if (/INTO places_photo_cache/i.test(sql)) return { rows: [], rowCount: 1 };
  if (/INTO places_photo_spend/i.test(sql)) return { rows: [{ fetches: 1 }], rowCount: 1 };
  if (/FROM places_photo_spend/i.test(sql)) return { rows: [{ month_used: 0, day_used: 0 }], rowCount: 1 };
  return null;
}

// --- stubbed collaborators (all destructured at load, so patch first) --------
const weatherService = require('../services/weatherService');
let weatherCalls = [];
weatherService.getWeather = async (lat, lon, opts) => {
  weatherCalls.push({ fn: 'getWeather', lat, lon, opts });
  return { temp: 61, conditions: 'clear sky', humidity: 40, windSpeed: 3, isRaining: false, conditionId: 800, fetchedAt: Date.now() };
};
weatherService.getForecast = async (lat, lon, opts) => {
  weatherCalls.push({ fn: 'getForecast', lat, lon, opts });
  return [{ date: '2026-08-15', temp: 70 }];
};

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 7, name: 'Ava' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const mlPredictor = require('../services/mlPredictor');
const mlInternals = mlPredictor._internals;
const realPredictBusyness = mlPredictor.predictBusyness;
let predictorCalls = [];
mlPredictor.predictBusyness = async (venue, _w, _ts, options) => {
  predictorCalls.push({ fn: 'predictBusyness', placeId: venue && venue.place_id, options });
  return {
    score: 55, label: 'Moderate', confidence: 60, factors: {},
    dataSourcesUsed: ['ml_model'], predictionMethod: 'ml', modelVersion: 'test',
  };
};
mlPredictor.predictHourlyForecast = async (venue, _w, startHour, count, _base, options) => {
  predictorCalls.push({ fn: 'predictHourlyForecast', placeId: venue && venue.place_id, options });
  return Array.from({ length: count || 12 }, (_, i) => ({ hour: `${(startHour + i) % 24}`, score: 55, label: 'Moderate' }));
};

// Gemini, faked ai.js destructures GoogleGenAI at load, so the class is replaced on the
// module object before the router is required.
const genaiMod = require('@google/genai');
let chatCreates = [];
let sendCalls = [];
let sendImpl = null;
const fakeChat = {
  sendMessage: async (params) => {
    sendCalls.push(params);
    if (sendImpl) return sendImpl(params, sendCalls.length);
    return { candidates: [{ content: { parts: [{ text: 'oakwood, chill till 9' }] } }] };
  },
};
genaiMod.GoogleGenAI = function FakeGenAI() {
  return { chats: { create: (p) => { chatCreates.push(p); return fakeChat; } } };
};

// --- Google, faked ----------------------------------------------------------
const PLACE = {
  id: 'PLACE_A',
  displayName: { text: 'The Bar' },
  formattedAddress: '1 Main St',
  rating: 4.4,
  userRatingCount: 120,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  types: ['bar'],
  location: { latitude: 39.74, longitude: -104.98 },
  currentOpeningHours: { openNow: true, periods: [] },
  utcOffsetMinutes: -360,
};
let googleCalls = [];
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/')) {
    googleCalls.push(u);
    if (u.includes('/media')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ photoUri: 'https://cdn.example/photo.jpg' }) });
    }
    if (u.includes(':searchText')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ places: [PLACE] }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => PLACE });
  }
  if (u.startsWith('https://cdn.example/')) {
    googleCalls.push(u);
    return Promise.resolve({
      ok: true, status: 200,
      headers: { get: () => 'image/jpeg' },
      arrayBuffer: async () => new ArrayBuffer(4),
    });
  }
  return realFetch(url, opts);
};
test.after(() => { global.fetch = realFetch; });

// --- routers (required AFTER every stub above) ------------------------------
const badgeRouter = require('../routes/badge');
const publicCrowdRouter = require('../routes/publicCrowd');
const venueSearchRouter = require('../routes/venueSearch');
const crowdRouter = require('../routes/crowd');
const weatherRouter = require('../routes/weather');
const aiRouter = require('../routes/ai');
const { feedbackWindow } = crowdRouter.__testables;
const { executeTool } = aiRouter.__testables;

const app = express();
app.use(express.json());
app.use('/api/badge', badgeRouter);
app.use('/api/public', publicCrowdRouter);
app.use('/api/venues', venueSearchRouter);
app.use('/api/crowd', crowdRouter);
app.use('/api/weather', weatherRouter);
app.use('/api/ai', aiRouter);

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
  // The crowd route's own response and neighbour-search caches.
  crowdRouter.__test.clearCache();
  queries = [];
  handlers = [];
  weatherCalls = [];
  predictorCalls = [];
  googleCalls = [];
  chatCreates = [];
  sendCalls = [];
  sendImpl = null;
  CURRENT_USER = { id: 7, name: 'Ava' };
});

async function get(pathname, opts) {
  const res = await realFetch(`${base}${pathname}`, opts);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

async function post(pathname, payload) {
  return get(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}


test('the venue badge charges the shared ceiling and stops when it is spent', async () => {
  handlers.push([/FROM venue_profiles/, () => ({ rows: [{ '?column?': 1 }], rowCount: 1 })]);

  const ok = await get('/api/badge/PLACE_BADGE_1.svg');
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 1,
    'a Place Details call on the public badge is a real Google invoice line');

  exhaustGlobalBudget();
  googleCalls = [];
  const refused = await get('/api/badge/PLACE_BADGE_2.svg');
  assert.strictEqual(refused.status, 503);
  assert.strictEqual(googleCalls.length, 0, 'a refused badge must not reach Google anyway');
});

test('the public demo charges the shared ceiling on both endpoints', async () => {
  const area = await get('/api/public/demo/venues?lat=39.74&lng=-104.98&localHour=20&localDay=5');
  assert.strictEqual(area.status, 200);
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 1, 'the demo Text Search is paid');

  const venue = await get('/api/public/demo/venue/PLACE_A?localHour=20&localDay=5');
  assert.strictEqual(venue.status, 200);
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 2, 'the demo Place Details is paid too');
});

test('the public demo is refused once the day is spent, before it calls Google', async () => {
  exhaustGlobalBudget();
  googleCalls = [];
  const area = await get('/api/public/demo/venues?lat=1.5&lng=2.5&localHour=20&localDay=5');
  assert.strictEqual(area.status, 429);
  const venue = await get('/api/public/demo/venue/PLACE_UNSEEN?localHour=20&localDay=5');
  assert.strictEqual(venue.status, 429);
  assert.strictEqual(googleCalls.length, 0);
});

test('the photo proxy charges the shared ceiling per cache miss', async () => {
  const first = await get('/api/venues/photo?ref=places/X/photos/ABC&maxwidth=400');
  assert.strictEqual(first.status, 200);
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 1,
    'the /media metadata leg is a paid Places request');

  // A cache hit is free, and must stay free — charging for a call we did not
  // make would mask the real burn rate.
  await get('/api/venues/photo?ref=places/X/photos/ABC&maxwidth=400');
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 1, 'cache hits cost nothing');

  exhaustGlobalBudget();
  googleCalls = [];
  const refused = await get('/api/venues/photo?ref=places/X/photos/NEW&maxwidth=400');
  assert.strictEqual(refused.status, 429);
  assert.strictEqual(googleCalls.length, 0);
});

test('an unauthenticated surface and a logged-in user draw down one ledger', async () => {
  handlers.push([/FROM venue_profiles/, () => ({ rows: [{ ok: 1 }], rowCount: 1 })]);
  await get('/api/badge/PLACE_SHARED.svg');
  const afterBadge = placesBudgetStatus(1).globalUsed;
  await get('/api/crowd/PLACE_A');
  assert.strictEqual(placesBudgetStatus(1).globalUsed, afterBadge + 1,
    'both doors must count into the same daily total');
});


// Each alternatives test uses a place id of its own, and beforeEach clears the route's
// module-level caches as well.
test('alternatives charges two units for its two paid Google calls', async () => {
  const res = await get('/api/crowd/PLACE_ALT_COST/alternatives?localHour=20&localDay=5');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2,
    'Place Details + Text Search is two invoice lines, so it is two units');
  assert.strictEqual(placesBudgetStatus(7).userRemaining, 28,
    'and both come out of the caller‘s hourly allowance');
});

test('a second identical alternatives request costs nothing and never reaches Google', async () => {
  const first = await get('/api/crowd/PLACE_ALT_CACHE/alternatives?localHour=20&localDay=5');
  assert.strictEqual(first.status, 200);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2);

  googleCalls = [];
  const second = await get('/api/crowd/PLACE_ALT_CACHE/alternatives?localHour=20&localDay=5');
  assert.strictEqual(second.status, 200);
  assert.deepStrictEqual(second.body, first.body, 'a cache hit must be the same answer, not a stub');
  assert.strictEqual(googleCalls.length, 0, 'the repeat request reached Google anyway');
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2, 'a call we did not make was charged');
});

test('an alternatives request served from warm caches charges nothing', async () => {
  // The defect, stated as a number.
  const first = await get('/api/crowd/PLACE_ALT_WARM/alternatives?localHour=20&localDay=5');
  assert.strictEqual(first.status, 200);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2, 'the cold request buys both calls');

  // Evict only the PAYLOAD entry, the way an owner's live reading does, and
  // leave the details and search caches warm.
  crowdRouter.__test.evictPayload('PLACE_ALT_WARM');
  googleCalls = [];
  const second = await get('/api/crowd/PLACE_ALT_WARM/alternatives?localHour=20&localDay=5');
  assert.strictEqual(second.status, 200);
  assert.strictEqual(googleCalls.length, 0, 'both caches were warm, so no call was made');
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2,
    'a request that made no Google call was charged for one');
});

test('the alternatives cache key holds nothing the caller chooses', async (t) => {
  // The venue's own clock overrides the caller's localHour and localDay before anything
  // is scored, so every (hour, day) a client sends asks the same question.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const first = await get('/api/crowd/PLACE_ALT_KEY/alternatives?localHour=1&localDay=1');
  assert.strictEqual(first.status, 200);
  const scoredOnce = predictorCalls.length;
  assert.ok(scoredOnce > 0, 'the first request scored the venue');

  googleCalls = [];
  for (const [hour, day] of [[2, 2], [13, 4], [23, 6], [0, 0]]) {
    const again = await get(`/api/crowd/PLACE_ALT_KEY/alternatives?localHour=${hour}&localDay=${day}`);
    assert.strictEqual(again.status, 200);
    assert.deepStrictEqual(again.body, first.body, `hour ${hour} day ${day} answered differently`);
  }
  assert.strictEqual(predictorCalls.length, scoredOnce,
    'a new caller-chosen hour or day minted a fresh cache entry and re-ran the predictor');
  assert.strictEqual(googleCalls.length, 0);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2, 'only the first request bought anything');
});

test('a caller with one unit left cannot start a two-call request', async () => {
  // Burn 29 of 30 so the request needs a unit it does not have. All-or-nothing:
  // the refusal must cost nothing.
  for (let i = 0; i < 29; i++) assert.strictEqual(placesBudget.allowPlacesSearch(7), true);
  const before = placesBudgetStatus(7).globalUsed;
  googleCalls = [];
  const res = await get('/api/crowd/PLACE_ALT_BUDGET/alternatives?localHour=20&localDay=5');
  assert.strictEqual(res.status, 429);
  assert.strictEqual(googleCalls.length, 0);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, before, 'a refused charge costs nothing');
});


test('GET /api/weather identifies its caller so the per-user ceiling applies', async () => {
  const res = await get('/api/weather?lat=39.74&lon=-104.98');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(weatherCalls[0].opts, { userId: 7 },
    'any signed-in account can walk lat/lon here; without an id the only ceilings are global');
});

test('GET /api/weather/forecast identifies its caller too', async () => {
  const res = await get('/api/weather/forecast?lat=39.74&lon=-104.98');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(weatherCalls[0].opts, { userId: 7 });
});

test('venue-derived weather lookups identify their caller too', async () => {
  // The caller does not type the coordinates, but the caller types the PLACE ID, and
  // Google has millions of them spread over the whole map.
  await get('/api/crowd/PLACE_VENUE_DERIVED');
  const call = weatherCalls.find((c) => c.fn === 'getWeather');
  assert.ok(call, 'the crowd route does look up weather');
  assert.deepStrictEqual(call.opts, { userId: 7 },
    'a caller-chosen place id is a caller-chosen weather cache key');
});

test('the alternatives route identifies its caller on weather as well as Places', async () => {
  // The most expensive endpoint in the app already charges two Places units to the
  // caller.
  await get('/api/crowd/PLACE_ALT_WX/alternatives?localHour=20&localDay=5');
  const call = weatherCalls.find((c) => c.fn === 'getWeather');
  assert.ok(call, 'the alternatives route does look up weather');
  assert.deepStrictEqual(call.opts, { userId: 7 });
});

test('no crowd-route weather call is left unidentified', () => {
  // The runtime checks above cover the paths this harness can reach.
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'crowd.js'), 'utf8');
  const calls = src.match(/getWeather\([^)]*\)/g) || [];
  assert.ok(calls.length >= 2, `expected the card and the alternatives weather reads, found ${calls.length}`);
  for (const c of calls) {
    assert.ok(/userId/.test(c), `unmetered weather call in routes/crowd.js: ${c}`);
  }
});

test('POST /api/crowd/batch identifies its caller too — those coordinates are body input', async () => {
  const res = await post('/api/crowd/batch', {
    venues: [{ place_id: 'PLACE_A', location: { latitude: 12.34, longitude: 56.78 } }],
    localHour: 20, localDay: 5,
  });
  assert.strictEqual(res.status, 200);
  const call = weatherCalls.find((c) => c.fn === 'getWeather');
  assert.deepStrictEqual(call.opts, { userId: 7 });
});

// Three parallel arrays keep the bind-parameter count at three however many venues
// arrive.
function batchWindowTriples(q) {
  const [ids, days, hours] = q.params;
  assert.ok(Array.isArray(ids) && Array.isArray(days) && Array.isArray(hours),
    'the batch feedback read binds three parallel arrays');
  assert.strictEqual(days.length, ids.length);
  assert.strictEqual(hours.length, ids.length);
  return ids.map((id, i) => [id, days[i], hours[i]]);
}

test('a junk clock in the batch body is ignored, never fed to the model as NaN', async () => {
  const res = await post('/api/crowd/batch', {
    venues: [{ place_id: 'PLACE_A', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 'abc', localDay: 99,
  });
  assert.strictEqual(res.status, 200);
  // setHours(NaN) makes an Invalid Date, and every feature derived from it —
  // hour, weekday, month, holiday, the event window — would be zero-filled.
  assert.ok(!Number.isNaN(Date.parse(res.body.timestamp)));
  const fb = queries.find((q) => /FROM venue_feedback/.test(q.sql));
  const triples = batchWindowTriples(fb);
  assert.ok(triples.length > 0, 'the batch route asked for no feedback at all');
  for (const [id, day, hour] of triples) {
    assert.strictEqual(typeof id, 'string');
    assert.ok(Number.isInteger(day) && day >= 0 && day <= 6, `day ${day} is not a real weekday`);
    assert.ok(Number.isInteger(hour) && hour >= 0 && hour <= 23, `hour ${hour} is not a real clock value`);
  }
});

test('the authenticated venue search still draws on the same ledger', async () => {
  const res = await get('/api/venues/search?query=bars&location=39.74,-104.98');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 1);
  assert.strictEqual(placesBudgetStatus(7).userRemaining, 29);
});

test('Birdie’s get_weather tool charges the caller, since the model relays their coordinates', async () => {
  const out = await executeTool('get_weather', { lat: 39.74, lng: -104.98 }, 42);
  assert.ok(out && !out.error);
  assert.deepStrictEqual(weatherCalls[0].opts, { userId: 42 },
    'a user can steer Birdie into arbitrary coordinates repeatedly');
});

test('Birdie’s crowd tool charges the predictor’s paid lookups to the caller', async () => {
  // The predictor's per-account legs (EVENT_USER_DAILY, the venue lookup and neighbour
  // budgets, the hourly weather) apply only to a call that names an account.
  const out = await executeTool('get_crowd_prediction', { place_id: 'PLACE_A' }, 42, { includeForecast: true });
  assert.ok(out && !out.error, `the tool failed: ${out && out.error}`);
  const busyness = predictorCalls.find((c) => c.fn === 'predictBusyness');
  const hourly = predictorCalls.find((c) => c.fn === 'predictHourlyForecast');
  assert.ok(busyness && hourly, 'the tool scores the venue and walks its day');
  assert.deepStrictEqual(busyness.options, { userId: 42 },
    'the headline score ran with no account, so its event and venue lookups were charged to nobody');
  assert.deepStrictEqual(hourly.options, { userId: 42 },
    'the 24-hour walk ran with no account, so its event prefetch and hourly weather were charged to nobody');
});

const detailCallsFor = (placeId) => googleCalls.filter((u) => u.startsWith(`https://places.googleapis.com/v1/places/${placeId}`)).length;

test('Birdie’s crowd tool reads the card’s Place Details payload instead of buying it again', async () => {
  // The card is open: that bought the venue's payload and spent one unit.
  const card = await get('/api/crowd/PLACE_BIRDIE_SHARED');
  assert.strictEqual(card.status, 200);
  assert.strictEqual(detailCallsFor('PLACE_BIRDIE_SHARED'), 1);
  const afterCard = placesBudgetStatus(7).globalUsed;

  // "Is this place busy right now?" about the same venue, a minute later.
  const out = await executeTool('get_crowd_prediction', { place_id: 'PLACE_BIRDIE_SHARED' }, 7, { includeForecast: true });
  assert.ok(out && !out.error, `the tool failed: ${out && out.error}`);
  assert.strictEqual(detailCallsFor('PLACE_BIRDIE_SHARED'), 1,
    'Birdie bought a second Enterprise Place Details call for a payload the card had already paid for');
  assert.strictEqual(placesBudgetStatus(7).globalUsed, afterCard,
    'a lookup answered from the shared cache was charged to the caller anyway');
});

test('asking Birdie about one venue twice buys one Place Details call and charges one unit', async () => {
  for (let i = 0; i < 2; i++) {
    const out = await executeTool('get_crowd_prediction', { place_id: 'PLACE_BIRDIE_TWICE' }, 7, { includeForecast: true });
    assert.ok(out && !out.error, `the tool failed: ${out && out.error}`);
  }
  assert.strictEqual(detailCallsFor('PLACE_BIRDIE_TWICE'), 1, 'the repeat question paid Google again');
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 1);
  assert.strictEqual(placesBudgetStatus(7).userRemaining, PER_USER_HOURLY - 1);
});

test('an id that cannot be a Google place id is refused before any charge or call', async () => {
  const out = await executeTool('get_crowd_prediction', { place_id: 'bad id/../x' }, 7, { includeForecast: true });
  assert.ok(out && out.error, 'a malformed id was looked up');
  assert.strictEqual(googleCalls.length, 0);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 0);
});


function chatBody() {
  return { messages: [{ role: 'user', text: "what's the move tonight" }] };
}

test('every Gemini call carries the shared deadline', async () => {
  handlers.push([/FROM users WHERE id/, () => ({ rows: [{ name: 'Ava Lee', date_of_birth: '2000-01-01' }] })]);
  const res = await post('/api/ai/chat', chatBody());
  assert.strictEqual(res.status, 200);
  assert.ok(sendCalls.length >= 1);
  for (const call of sendCalls) {
    assert.ok(call.config?.abortSignal instanceof AbortSignal,
      'a paid vendor call with no deadline parks an Express connection indefinitely');
    assert.strictEqual(call.config.abortSignal.aborted, false, 'the signal must be fresh per call');
  }
});

test('the per-request config still carries the system prompt and the tools', async () => {
  // Passing only { abortSignal } would have silently dropped Birdie's persona and every
  // tool declaration.
  handlers.push([/FROM users WHERE id/, () => ({ rows: [{ name: 'Ava Lee' }] })]);
  await post('/api/ai/chat', chatBody());
  const cfg = sendCalls[0].config;
  assert.match(String(cfg.systemInstruction), /You are Birdie/);
  const names = (cfg.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
  assert.ok(names.includes('search_venues') && names.includes('get_crowd_prediction'),
    'the tools must survive the per-request config');
});

test('a Gemini timeout is retried once and never again, and each attempt is still billed', async () => {
  handlers.push([/FROM users WHERE id/, () => ({ rows: [{ name: 'Ava Lee' }] })]);
  sendImpl = () => {
    const e = new Error('The operation was aborted due to timeout');
    e.name = 'TimeoutError';
    throw e;
  };
  const res = await post('/api/ai/chat', chatBody());
  assert.strictEqual(res.status, 500);
  assert.strictEqual(sendCalls.length, 2,
    'a stall gets one retry; a third attempt is a third invoice for a question we already paid to ask');
  for (const call of sendCalls) {
    assert.ok(call.config?.abortSignal instanceof AbortSignal, 'the retry carries a deadline of its own');
  }
});

test('a transient 429 still gets its one retry', async () => {
  handlers.push([/FROM users WHERE id/, () => ({ rows: [{ name: 'Ava Lee' }] })]);
  sendImpl = (_p, n) => {
    if (n === 1) { const e = new Error('overloaded'); e.status = 429; throw e; }
    return { candidates: [{ content: { parts: [{ text: 'ok' }] } }] };
  };
  const res = await post('/api/ai/chat', chatBody());
  assert.strictEqual(res.status, 200);
  assert.strictEqual(sendCalls.length, 2);
});


const DENVER = {
  place_id: 'PLACE_A', types: ['bar'], rating: 4.4, price_level: 2,
  user_ratings_total: 120, location: { latitude: 39.74, longitude: -104.98 },
};

test('a null weather reading never becomes 20 degrees', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  const ts = new Date(2026, 0, 15, 20, 0); // January, so a cold month exists to confuse it
  const map = mlInternals.buildFeatureMap(DENVER, null, ts, {}, {}, 50, {});

  assert.notStrictEqual(map.temperature, 20,
    'weatherService fetches imperial units and the training rows came through it, so 20 meant 20°F — below freezing on every outage');
  const norm = mlInternals.climateNorm(39.74, 1);
  assert.ok(Number.isFinite(norm), 'the trained metadata carries a climatology to impute from');
  assert.strictEqual(map.temperature, norm,
    'the substitute must be the same climatology prepare_features.py imputes a missing temperature with');
  assert.strictEqual(map.temp_anomaly, 0,
    'and an imputed temperature must read as "nothing unusual", not as a fabricated anomaly');
  assert.strictEqual(map.weather_unknown, 1, 'the one-hot lands in a bucket the model was trained on');
  assert.strictEqual(map.weather_clear, 0);
  assert.strictEqual(map.is_raining, 0);
});

test('a real reading is passed through untouched', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  const ts = new Date(2026, 0, 15, 20, 0);
  const map = mlInternals.buildFeatureMap(
    DENVER, { temp: 34, humidity: 60, windSpeed: 4, isRaining: false, conditionId: 800 }, ts, {}, {}, 50, {});
  assert.strictEqual(map.temperature, 34);
  assert.strictEqual(map.weather_clear, 1);
  assert.strictEqual(map.weather_unknown, 0);
});

test('a freezing reading of 20 is still honoured — only the invented one is gone', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  const map = mlInternals.buildFeatureMap(
    DENVER, { temp: 20, conditionId: 800 }, new Date(2026, 0, 15, 20, 0), {}, {}, 50, {});
  assert.strictEqual(map.temperature, 20, 'the fix must not start ignoring genuinely cold readings');
});

test('hasTempReading tells absence from a reading of zero', () => {
  assert.strictEqual(mlInternals.hasTempReading({ temp: 0 }), true, '0°F is a reading');
  assert.strictEqual(mlInternals.hasTempReading({ temperature: -5 }), true);
  assert.strictEqual(mlInternals.hasTempReading(null), false);
  assert.strictEqual(mlInternals.hasTempReading({}), false);
  assert.strictEqual(mlInternals.hasTempReading({ temp: null }), false);
  assert.strictEqual(mlInternals.hasTempReading({ temp: NaN }), false);
  assert.strictEqual(mlInternals.hasTempReading({ temp: '61' }), false, 'a string is not a reading');
});

test('the model is not told weather it never got', async () => {
  await mlPredictor.init();
  const withWeather = await realPredictBusyness.call(
    mlPredictor, { ...DENVER, popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })) },
    { temp: 61, conditionId: 800, humidity: 40, windSpeed: 2, isRaining: false }, new Date());
  const without = await realPredictBusyness.call(
    mlPredictor, { ...DENVER, popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })) },
    null, new Date());

  assert.ok(!without.dataSourcesUsed.includes('weather'),
    'the rule engine drops weather from its sources on an outage; the ML path must too');
  if (withWeather.predictionMethod === 'ml' && without.predictionMethod === 'ml') {
    assert.ok(withWeather.dataSourcesUsed.includes('weather'));
    assert.ok(without.confidence < withWeather.confidence,
      'a prediction made without a reading must not claim the same confidence');
  }
});

test('venue coordinates reach the feature vector', { skip: NO_MODEL }, () => {
  // Every live caller shapes a venue as { location: { latitude, longitude } }.
  const ts = new Date(2026, 10, 25, 20, 0); // Thanksgiving Eve week, NYC
  const nyc = { ...DENVER, location: { latitude: 40.71, longitude: -74.0 } };
  const atOrigin = { ...DENVER, location: null };
  const here = mlInternals.buildFeatureMap(nyc, null, ts, {}, {}, 50, {});
  const nowhere = mlInternals.buildFeatureMap(atOrigin, null, ts, {}, {}, 50, {});
  assert.notStrictEqual(here.daylight_hours, nowhere.daylight_hours,
    'a New York November evening is not an equatorial one');
});


test('the feedback hour window wraps midnight instead of clamping at it', () => {
  // Friday 23:00 (day 5) — its neighbours are Friday 22:00 and SATURDAY 00:00.
  assert.deepStrictEqual(feedbackWindow(5, 23), [[5, 22], [5, 23], [6, 0]]);
  // Saturday 00:00 — reaches back into Friday night, which is the whole point.
  assert.deepStrictEqual(feedbackWindow(6, 0), [[5, 23], [6, 0], [6, 1]]);
  // The week wraps too: Sunday 00:00 borders Saturday 23:00.
  assert.deepStrictEqual(feedbackWindow(0, 0), [[6, 23], [0, 0], [0, 1]]);
  assert.deepStrictEqual(feedbackWindow(6, 23), [[6, 22], [6, 23], [0, 0]]);
  // An ordinary hour is unchanged.
  assert.deepStrictEqual(feedbackWindow(3, 14), [[3, 13], [3, 14], [3, 15]]);
});

test('a report filed at 23:00 is asked for by the midnight read', async () => {
  handlers.push([/FROM venue_feedback/, () => ({ rows: [] })]);
  await get('/api/crowd/PLACE_MIDNIGHT?localHour=0&localDay=6');
  const fb = queries.find((q) => /FROM venue_feedback/.test(q.sql));
  assert.ok(fb, 'the crowd route queries feedback');
  // The clock the venue is scored on comes from Google's utcOffsetMinutes, so
  // assert the SHAPE — three (day, hour) pairs — rather than the exact hour.
  assert.match(fb.sql, /\(day_of_week, hour\) IN/);
  assert.strictEqual(fb.params.length, 7);
  const hours = [fb.params[2], fb.params[4], fb.params[6]];
  assert.strictEqual(new Set(hours).size, 3, 'three distinct hours, never a clamped pair');
  for (const h of hours) assert.ok(h >= 0 && h <= 23, `hour ${h} out of range`);
});

test('the batch and alternatives queries use the same wrapped window', async () => {
  handlers.push([/FROM venue_feedback/, () => ({ rows: [] })]);
  await post('/api/crowd/batch', {
    // No utcOffsetMinutes on this venue, so it falls back to the caller's clock
    // and the window is the caller's 23:00 Friday — wrapped into Saturday.
    venues: [{ place_id: 'PLACE_A', location: { latitude: 39.74, longitude: -104.98 } }],
    localHour: 23, localDay: 5,
  });
  const batch = queries.find((q) => /FROM venue_feedback/.test(q.sql));
  assert.deepStrictEqual(
    batchWindowTriples(batch),
    feedbackWindow(5, 23).map(([d, h]) => ['PLACE_A', d, h]));

  queries = [];
  await get('/api/crowd/PLACE_WINDOW_ALT/alternatives?localHour=23&localDay=5');
  const alts = queries.find((q) => /FROM venue_feedback/.test(q.sql));
  assert.match(alts.sql, /\(day_of_week, hour\) IN/);
  assert.strictEqual(alts.params.length, 7);
});

test('a model with no climatology falls back rather than inventing a temperature', { skip: NO_MODEL }, () => {
  const META = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'ml', 'models', 'model_metadata.json'), 'utf8'));
  assert.ok(META.temp_norms && Object.keys(META.temp_norms).length > 0,
    'the shipped artifact carries the climatology the imputation reads');
  assert.strictEqual(mlInternals.tempForFeature({ temp: 12 }, 39.74, 1), 12);
  assert.ok(Number.isFinite(mlInternals.tempForFeature(null, 39.74, 1)));
  // An unseen latitude band still resolves, via the mean of the norms table —
  // the same global fill prepare_features.add_climate_anomaly uses.
  assert.ok(Number.isFinite(mlInternals.climateNorm(-89, 7)));
});


test('a cold request reserves both units before the first call, and a warm search hands one back', async () => {
  const first = await get('/api/crowd/PLACE_ALT_REFUND_A/alternatives?localHour=20&localDay=5');
  assert.strictEqual(first.status, 200);
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 2);

  // A different venue at the fixture's one address: cold details, warm search.
  googleCalls = [];
  const second = await get('/api/crowd/PLACE_ALT_REFUND_B/alternatives?localHour=20&localDay=5');
  assert.strictEqual(second.status, 200);
  assert.strictEqual(googleCalls.length, 1, 'only the details were bought; the search was warm');
  assert.strictEqual(placesBudgetStatus(7).globalUsed, 3, 'two reserved, one handed back');
  assert.strictEqual(placesBudgetStatus(7).userRemaining, 27);
});

test('refundPlacesSearch gives back at most what the caller holds', () => {
  __resetPlacesBudget();
  assert.strictEqual(placesBudget.allowPlacesSearch(8, 2), true);
  const used = placesBudgetStatus(8).globalUsed;
  assert.strictEqual(placesBudget.refundPlacesSearch(8, 1), 1);
  assert.strictEqual(placesBudgetStatus(8).globalUsed, used - 1);
  assert.strictEqual(placesBudgetStatus(8).userRemaining, PER_USER_HOURLY - 1);
  // Bounded: a refund larger than the holding returns only the holding.
  assert.strictEqual(placesBudget.refundPlacesSearch(8, 5), 1);
  assert.strictEqual(placesBudgetStatus(8).userRemaining, PER_USER_HOURLY);
  assert.strictEqual(placesBudget.refundPlacesSearch(8, 1), 0);
});
