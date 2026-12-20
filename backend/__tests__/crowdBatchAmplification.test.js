// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'crowd-batch-amplification-test-secret';
process.env.TICKETMASTER_API_KEY = 'tm-amplification-test-key';
delete process.env.PAYWALL_ENABLED;
delete process.env.FIREBASE_SERVICE_ACCOUNT;

// pg fake that dispatches on the clause under test House rule: an unrecognised statement
// is RECORDED, never silently answered with zero rows.
const pool = require('../config/database');

let unknownSql = [];
let closedFlocks = new Set(); // flock ids the push's own read finds cancelled
let BLOCKED_PAIRS = [];   // [[a, b]]
let VISIBLE = true;       // what canNotify's roster lookup answers

pool.query = (sql, params) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  if (/FROM venue_feedback/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  // The served-prediction record (migration 032): the batch route writes the scores it
  // publishes so routes/feedback.js can verify predicted_score.
  if (/INSERT INTO served_predictions/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  // The invite push asks the plan once more before it reaches a lock screen;
  // a plan in `closedFlocks` has ended since the invite was written.
  if (/^SELECT id, name, status FROM flocks WHERE id = \$1$/.test(flat)) {
    const id = Number((params || [])[0]);
    return Promise.resolve({ rows: [{ id, name: 'Rooftop Friday', status: closedFlocks.has(id) ? 'cancelled' : 'planning' }], rowCount: 1 });
  }
  if (/DELETE FROM served_predictions/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  // No live readings in these fixtures — the batch amplification cases are about fan-out,
  // not about the override.
  if (/FROM venue_owner_reports/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  if (/INSERT INTO push_debounce/.test(flat)) return Promise.resolve({ rows: [{ debounce_key: (params || [])[0] }], rowCount: 1 });
  if (/DELETE FROM push_debounce/.test(flat)) return Promise.resolve({ rows: [], rowCount: 1 });
  if (/INSERT INTO push_sends/.test(flat)) return Promise.resolve({ rows: [], rowCount: 1 });
  if (/INSERT INTO push_outbox/.test(flat)) return Promise.resolve({ rows: [], rowCount: 1 });
  if (/UPDATE device_tokens SET updated_at/.test(flat)) return Promise.resolve({ rows: [], rowCount: 1 });
  // No stored zone in these fixtures, so quiet hours never apply and the
  // invite fan-out under test is decided by the debounce alone.
  if (/SELECT timezone FROM device_tokens/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  if (/SELECT token FROM device_tokens/.test(flat)) return Promise.resolve({ rows: [], rowCount: 0 });
  if (/SELECT 1 FROM user_blocks/.test(flat)) {
    const [a, b] = params || [];
    const hit = BLOCKED_PAIRS.some(([x, y]) => (
      (Number(x) === Number(a) && Number(y) === Number(b))
      || (Number(x) === Number(b) && Number(y) === Number(a))
    ));
    return Promise.resolve({ rows: hit ? [{ ok: 1 }] : [], rowCount: hit ? 1 : 0 });
  }
  // canNotify's single lookup: recipient ban state, actor ban state, visibility.
  if (/FROM users u/.test(flat) && /can_see/.test(flat)) {
    return Promise.resolve({
      rows: [{ is_banned: false, actor_banned: false, can_see: VISIBLE }],
      rowCount: 1,
    });
  }
  unknownSql.push(flat);
  return Promise.resolve({ rows: [], rowCount: 0 });
};

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => {
  req.user = { id: Number(req.headers['x-test-user'] || 3), name: 'Ava', role: 'user' };
  next();
};

const weatherService = require('../services/weatherService');
weatherService.getWeather = async () => null;
weatherService.getForecast = async () => [];

const crowdEngine = require('../services/crowdEngine');
const mlPredictor = require('../services/mlPredictor');
const { _internals } = mlPredictor;

// upstream counter Only Ticketmaster is counted.
const realFetch = global.fetch;
let tmCalls = [];
let TM_EVENTS = [];

global.fetch = async (url) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/')) {
    throw new Error(`the batch route called Google: ${u}`);
  }
  if (u.startsWith('https://app.ticketmaster.com/')) {
    tmCalls.push(u);
    return { ok: true, status: 200, json: async () => ({ _embedded: { events: TM_EVENTS } }) };
  }
  throw new Error(`unexpected upstream: ${u}`);
};
test.after(() => { global.fetch = realFetch; });

// The timestamp is pinned so the UTC hour slot in the cache key cannot change under a
// test that straddles an hour boundary.
const FIXED_EVENT_INSTANT = new Date('2026-08-14T23:00:00Z');
let PREDICT_CALLS = [];

mlPredictor.predictBusyness = async (v, _w, ts, options = {}) => {
  const lat = (v.location && v.location.latitude) || 0;
  const lng = (v.location && v.location.longitude) || 0;
  const eventData = await _internals.getNearbyEvents(lat, lng, FIXED_EVENT_INSTANT, options.userId);
  PREDICT_CALLS.push({ place_id: v.place_id, lat, lng, options, eventData, hour: ts.getHours() });
  return {
    score: 50,
    label: crowdEngine.getLabel(50),
    confidence: 60,
    factors: {},
    dataSourcesUsed: ['ml_model'],
    predictionMethod: 'ml',
    modelVersion: 'test',
  };
};

const crowdRouter = require('../routes/crowd');
const app = express();
app.use(express.json());
app.use('/api/crowd', crowdRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => { server.close(resolve); }));

function postBatch(body, userId = 3) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(`${base}/api/crowd/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': String(userId),
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) { parsed = raw; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function resetAll() {
  tmCalls = [];
  TM_EVENTS = [];
  PREDICT_CALLS = [];
  unknownSql = [];
  _internals.__resetEventBudget();
}


test('two batch requests differing only in the 4th decimal of lat share one cache entry and one upstream call', async () => {
  resetAll();

  const first = await postBatch({
    venues: [{ place_id: 'ChIJprobe0000000000001', name: 'The Fig', location: { latitude: 40.71234, longitude: -73.98765 } }],
    localHour: 20,
    localDay: 5,
  });
  assert.strictEqual(first.status, 200);
  assert.strictEqual(tmCalls.length, 1, 'the first, genuinely cold lookup must reach Ticketmaster exactly once');

  // Same venue, same metre-ish spot, fourth decimal walked. Before bucketing
  // this minted a brand new cache key and bought a second call.
  const second = await postBatch({
    venues: [{ place_id: 'ChIJprobe0000000000001', name: 'The Fig', location: { latitude: 40.71239, longitude: -73.98761 } }],
    localHour: 20,
    localDay: 5,
  });
  assert.strictEqual(second.status, 200);
  assert.strictEqual(tmCalls.length, 1,
    'walking the 4th decimal must be answered from cache — it bought a second paid Ticketmaster call before bucketing');

  // And the reason it is one call: both requests were rounded to the same
  // ~1 km bucket before anything downstream saw them.
  assert.deepStrictEqual(
    PREDICT_CALLS.map((c) => [c.lat, c.lng]),
    [[40.71, -73.99], [40.71, -73.99]],
    'the predictor must be handed coordinates bucketed to 2 decimals, matching routes/publicCrowd.js');
});

test('a 20-venue body walking the 4th decimal collapses to one bucket, not twenty', async () => {
  resetAll();
  const venues = [];
  for (let i = 0; i < 20; i++) {
    venues.push({
      place_id: `ChIJspray${String(i).padStart(14, '0')}`,
      name: `Venue ${i}`,
      location: { latitude: 40.7100 + i * 0.0001, longitude: -73.9900 + i * 0.0001 },
    });
  }
  const res = await postBatch({ venues, localHour: 20, localDay: 5 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.predictions.length, 20, 'every venue must still be scored');
  assert.strictEqual(tmCalls.length, 1,
    'twenty venues inside one ~1 km bucket must be one Ticketmaster call, not twenty');
});

test('bucketing changes the cache key, never which venues are answered', async () => {
  // The rounding is a cache/upstream concern.
  resetAll();
  const res = await postBatch({
    venues: [
      { place_id: 'ChIJfarapart000000001', name: 'A', location: { latitude: 40.71, longitude: -73.99 } },
      { place_id: 'ChIJfarapart000000002', name: 'B', location: { latitude: 41.88, longitude: -87.63 } },
    ],
    localHour: 20,
    localDay: 5,
  });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body.predictions.map((p) => p.placeId),
    ['ChIJfarapart000000001', 'ChIJfarapart000000002']);
  assert.strictEqual(tmCalls.length, 2,
    'two venues a thousand kilometres apart are still two different questions');
});


test('one account cannot exhaust the process-wide event budget', () => {
  const { EVENT_DAILY_BUDGET, EVENT_USER_DAILY, EVENT_USER_HOURLY, EVENT_CACHE_MAX } = _internals;

  // The two inequalities the comment above allowEventFetch calls load-bearing.
  assert.ok(EVENT_USER_DAILY < EVENT_DAILY_BUDGET,
    `a per-account ceiling of ${EVENT_USER_DAILY} must sit below the global ${EVENT_DAILY_BUDGET}, or one account is still the whole budget`);
  assert.ok(EVENT_USER_DAILY < EVENT_CACHE_MAX,
    `a per-account ceiling of ${EVENT_USER_DAILY} must sit below EVENT_CACHE_MAX (${EVENT_CACHE_MAX}): an entry is only written after a charged upstream call, so this is what stops one account evicting everybody else's cached areas`);

  _internals.__resetEventBudget();
  let allowed = 0;
  for (let i = 0; i < EVENT_DAILY_BUDGET; i++) {
    if (!_internals.allowEventFetch(4242)) break;
    allowed++;
  }
  assert.strictEqual(allowed, EVENT_USER_HOURLY,
    'the rolling per-account hourly ceiling is what must stop the run, well before the global daily one');
  assert.strictEqual(_internals.allowEventFetch(4242), false, 'and it must stay refused');

  // The global budget still has almost everything left, which is the point:
  // the attacker degraded their own enrichment, not everyone's.
  assert.strictEqual(_internals.allowEventFetch(9999), true,
    'a second, innocent account must still be served after the first has spent its allowance');
});

test('a refused per-account charge spends nothing, and an unidentified caller keeps the old global-only metering', () => {
  const { EVENT_USER_HOURLY } = _internals;
  _internals.__resetEventBudget();

  for (let i = 0; i < EVENT_USER_HOURLY; i++) assert.strictEqual(_internals.allowEventFetch(51), true);
  for (let i = 0; i < 50; i++) assert.strictEqual(_internals.allowEventFetch(51), false);

  // Background producers (services/crowdAlerts.js) and the unauthenticated
  // marketing demo pass no userId and must be unaffected.
  assert.strictEqual(_internals.allowEventFetch(), true,
    'a caller with no account must still be metered globally rather than refused');
  assert.strictEqual(_internals.allowEventFetch(null), true);

  // A userId that is supplied but malformed fails CLOSED — same rule as
  // utils/placesBudget.js keyOf().
  assert.strictEqual(_internals.allowEventFetch(true), false);
  assert.strictEqual(_internals.allowEventFetch(-1), false);
  assert.strictEqual(_internals.allowEventFetch('abc'), false);
});

test('the batch route charges the event budget to the caller, per upstream call', async () => {
  resetAll();
  const venues = [];
  for (let i = 0; i < 20; i++) {
    venues.push({
      place_id: `ChIJcharge${String(i).padStart(13, '0')}`,
      name: `V${i}`,
      // A full degree apart, so bucketing cannot collapse them: twenty real
      // upstream calls, twenty charges.
      location: { latitude: 10 + i, longitude: 20 + i },
    });
  }
  const before = _internals.eventBudgetRemaining(77);
  const res = await postBatch({ venues, localHour: 20, localDay: 5 }, 77);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(tmCalls.length, 20);
  const after = _internals.eventBudgetRemaining(77);
  assert.strictEqual(before.hourly - after.hourly, 20,
    'twenty Ticketmaster calls must cost the caller twenty units — a fan-out charged as one request is how the budget was defeated');
  assert.ok(PREDICT_CALLS.every((c) => c.options && c.options.userId === 77),
    'every prediction on this route must carry the caller identity the budget is charged against');
});

test('a cache HIT costs the caller nothing', async () => {
  resetAll();
  const body = {
    venues: [{ place_id: 'ChIJfreehit0000000001', name: 'Warm', location: { latitude: 40.71, longitude: -73.99 } }],
    localHour: 20,
    localDay: 5,
  };
  await postBatch(body, 78);
  const afterCold = _internals.eventBudgetRemaining(78);
  await postBatch(body, 78);
  const afterWarm = _internals.eventBudgetRemaining(78);
  assert.strictEqual(tmCalls.length, 1);
  assert.strictEqual(afterCold.hourly, afterWarm.hourly,
    'charging for a call we did not make masks the real burn rate (utils/placesBudget.js)');
});


test('a real batch request still receives event enrichment', async () => {
  resetAll();
  TM_EVENTS = [{
    name: 'Sold Out At The Garden',
    classifications: [{ segment: { name: 'Music' } }],
    _embedded: {
      venues: [{
        name: 'Madison Square Garden',
        location: { latitude: '40.7505', longitude: '-73.9934' },
        capacity: 20000,
      }],
    },
  }];

  const res = await postBatch({
    venues: [{
      place_id: 'ChIJrealuser000000001',
      name: 'Bar Near The Garden',
      types: ['bar'],
      location: { latitude: 40.7505, longitude: -73.9934 },
    }],
    localHour: 20,
    localDay: 5,
  }, 91);

  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.predictions.length, 1);
  assert.strictEqual(tmCalls.length, 1, 'a cold, legitimate lookup must still reach Ticketmaster');

  const enrichment = PREDICT_CALLS[0].eventData;
  assert.strictEqual(enrichment.hasEvent, true,
    'event enrichment must survive the fix — this is the feature, not the leak');
  assert.strictEqual(enrichment.nearestName, 'Sold Out At The Garden');
  assert.ok(enrichment.totalEvents >= 1);

  // And the coordinates that went up the wire are the bucketed ones, which is
  // still well inside Ticketmaster's 2 km search radius for this venue.
  assert.match(tmCalls[0], /latlong=40\.75%2C-73\.99/,
    'the upstream query must use the bucketed coordinates, or the cache key and the call describe different places');
});


test('predictBusyness forwards the caller identity down to the event fetch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'mlPredictor.js'), 'utf8');
  // The options bag stays the FOURTH parameter.
  assert.match(src, /async function predictBusyness\(venue, weather, timestamp, options = \{\}(, \w+)?\)/,
    'predictBusyness must accept the options bag the routes pass');
  assert.match(src, /getNearbyEvents\(lat, lng, eventInstant, userId[,)]/,
    'the userId must reach getNearbyEvents, or the per-account ceiling is decorative');
  // The gate call is what this line pins; what it returns is pinned there, by execution
  // rather than by regex.
  assert.match(src, /if \(!allowEventFetch\(userId, opts\)\) return eventsUnavailable\(/,
    'getNearbyEvents must charge the identified budget, and pass the anonymous marker with it');
  assert.match(src, /const result = await predictBusyness\(venue, slotWeather, ts, options(, [\w.]+)?\);/,
    'the 24-hour forecast is the biggest event fan-out in the app and must be charged too');
});

test('every authenticated crowd surface passes a caller identity to the predictor', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'crowd.js'), 'utf8');
  // Each call is matched to its OWN closing paren, not to the next semicolon.
  const CALL = /mlPredictor\.predict(?:Busyness|HourlyForecast)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  const calls = [...src.matchAll(CALL)];
  // A call written in a shape it cannot read (two levels of nested parens in an argument
  // list, say) fails here instead of dropping silently out of the loop.
  const sites = (src.match(/mlPredictor\.predict(?:Busyness|HourlyForecast)\(/g) || []).length;
  assert.ok(calls.length >= 5, `expected every predictor call site to be found, saw ${calls.length}`);
  assert.strictEqual(calls.length, sites,
    `${sites} predictor call(s) in routes/crowd.js but ${calls.length} parsed: a call this `
    + 'pattern cannot read is a call nobody checked');
  // Read against the ARGUMENT LIST rather than the whole matched text, so a
  // neighbouring call's identity can never stand in for a missing one.
  for (const [call, args] of calls) {
    assert.match(args, /\{ userId: req\.user\.id \}/,
      `an unidentified predictor call is an uncharged Ticketmaster fan-out: ${call}`);
  }
  assert.match(src, /latitude: \+\(\+v\.location\.latitude\)\.toFixed\(2\)/,
    'the batch route must bucket caller coordinates to 2 decimals, as routes/publicCrowd.js does');
});

// pushHelper debounces per conversation — `${userId}|${type}|f${flockId}` — and an
// invite's flock id is new by construction, so the window could never fire.

const firebaseService = require('../services/firebaseService');
const flocksRouter = require('../routes/flocks');
const { pushInvitesToOffline } = flocksRouter.__testables;

let SENT = [];
firebaseService.isEnabled = () => true;
firebaseService.sendPushToUser = async (userId, title, body, data) => {
  SENT.push({ userId, title, body, data });
  return { sent: 1, failed: 0 };
};

// Nobody is connected, so every invite is a lock-screen push — which is the
// case the debounce exists for.
const offlineIo = { sockets: { adapter: { rooms: new Map() } } };
const inviter = { id: 1, name: 'Mallory' };

function resetPush() {
  SENT = [];
  BLOCKED_PAIRS = [];
  VISIBLE = true;
  flocksRouter.__resetBudgets();
}

test('N reruns inviting the same person from N different flocks produce ONE push', async () => {
  resetPush();
  // Ten distinct flock ids: exactly what ten reruns of one completed flock mint.
  for (let flockId = 500; flockId < 510; flockId++) {
    // eslint-disable-next-line no-await-in-loop
    await pushInvitesToOffline({
      io: offlineIo,
      inviter,
      flockId,
      flockName: `Rooftop Friday #${flockId}`,
      invited: [{ user_id: 42 }],
    });
  }
  assert.strictEqual(SENT.length, 1,
    'ten flocks, one victim: a flock-scoped debounce key mints a fresh key every time and never fires');
  assert.strictEqual(SENT[0].userId, 42);
});

test('an invite push for a plan that has ended since the invite was written is not sent', async () => {
  resetPush();
  closedFlocks = new Set([700]);
  try {
    await pushInvitesToOffline({
      io: offlineIo,
      inviter,
      flockId: 700,
      flockName: 'Rooftop Friday',
      invited: [{ user_id: 21 }],
    });
    assert.deepStrictEqual(SENT, [], 'a lock screen was told about a plan that had already ended');
  } finally {
    closedFlocks = new Set();
  }
});

test('the debounce is per recipient, so it never swallows a different persons invite', async () => {
  resetPush();
  await pushInvitesToOffline({
    io: offlineIo,
    inviter,
    flockId: 600,
    flockName: 'Rooftop Friday',
    invited: [{ user_id: 11 }, { user_id: 12 }, { user_id: 13 }],
  });
  assert.deepStrictEqual(SENT.map((s) => s.userId).sort((a, b) => a - b), [11, 12, 13],
    'three different people are three different notifications — the recipient is in the key for exactly this reason');
});

test('a suppressed push does not suppress the invite: the payload and the flock id are untouched', async () => {
  resetPush();
  await pushInvitesToOffline({
    io: offlineIo, inviter, flockId: 700, flockName: 'First', invited: [{ user_id: 55 }],
  });
  await pushInvitesToOffline({
    io: offlineIo, inviter, flockId: 701, flockName: 'Second', invited: [{ user_id: 55 }],
  });
  assert.strictEqual(SENT.length, 1);
  // Deep-link navigation still works off the one push that did go out.
  assert.strictEqual(SENT[0].data.type, 'flock_invite');
  assert.strictEqual(SENT[0].data.flockId, '700');
  assert.strictEqual(SENT[0].data.fromUserId, '1');
});

test('a push that never went out releases the window rather than burning it', async () => {
  resetPush();
  // Blocked pair: canNotify refuses, deliver returns { skipped }.
  BLOCKED_PAIRS = [[42, 1]];
  await pushInvitesToOffline({
    io: offlineIo, inviter, flockId: 800, flockName: 'Blocked', invited: [{ user_id: 42 }],
  });
  assert.strictEqual(SENT.length, 0, 'a blocked pair must not receive a push at all');

  BLOCKED_PAIRS = [];
  await pushInvitesToOffline({
    io: offlineIo, inviter, flockId: 801, flockName: 'Allowed', invited: [{ user_id: 42 }],
  });
  assert.strictEqual(SENT.length, 1,
    'the suppressed delivery must have released the debounce window');
});

test('the pg fake understood every statement these cases produced', () => {
  assert.deepStrictEqual(unknownSql, [],
    `unmodelled SQL reached the fake — a test that answers an unknown query with zero rows passes for the wrong reason:\n${unknownSql.join('\n')}`);
});
