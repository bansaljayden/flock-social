// Predictor correctness — the busyness number on every venue card.

const { test, before } = require('node:test');
if (require('./helpers/trainedModel').noModel()) return;
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const META_PATH = path.join(__dirname, '..', 'scripts', 'ml', 'models', 'model_metadata.json');
const META = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));

process.env.CROWD_QMAP_ENABLED = 'false';
const mlPredictor = require('../services/mlPredictor');
const { _internals } = mlPredictor;

// Test with the shape production actually sends, or a coordinate bug hides here too.
function liveVenue(over = {}) {
  return {
    place_id: 'pc-test-place',
    name: 'Test Venue',
    types: ['bar', 'restaurant', 'food', 'point_of_interest', 'establishment'],
    rating: 4.2,
    price_level: 2,
    user_ratings_total: 240,
    location: { latitude: 40.71, longitude: -74.0 },
    utcOffsetMinutes: -240,
    ...over,
  };
}

const WEATHER = { temp: 71, humidity: 60, windSpeed: 4, isRaining: false, conditionId: 800 };

before(async () => {
  await mlPredictor.init();
});


test('the live caller venue shape produces the venue\'s real coordinates', () => {
  const nyc = { latitude: 40.71, longitude: -74.0 };
  const ts = new Date(2026, 1, 8, 20, 0);
  const map = _internals.buildFeatureMap(
    liveVenue({ location: nyc }), WEATHER, ts, null, null, 50, null);

  assert.equal(map.is_special_night, 1,
    'the venue-clock date at the venue\'s real coordinates is a special night; at 0,0 it is not');

  const astro = _internals.astronomyFeatures(nyc.latitude, 2, 20);
  assert.ok(Math.abs(map.daylight_hours - astro.daylight_hours) < 1e-9);
  assert.notEqual(map.daylight_hours, 12,
    'daylight is exactly 12 hours only on the equator — the 0,0 tell');

  // The climate band is the venue's, not band 0.
  const mayTs = new Date(2026, 4, 8, 20, 0);
  const mayMap = _internals.buildFeatureMap(
    liveVenue({ location: nyc }), WEATHER, mayTs, null, null, 50, null);
  const anomalyAt = (lat) => Math.max(-25, Math.min(25,
    WEATHER.temp - _internals.monthClimateNorm(lat, 5)));
  assert.equal(mayMap.temp_anomaly, anomalyAt(nyc.latitude));
  assert.notEqual(anomalyAt(nyc.latitude), anomalyAt(0),
    'band 40 and band 0 must disagree here, or this assertion is not a 0,0 tell');
  assert.equal(map.temp_anomaly, 0,
    'February is outside the corpus climatology, so no anomaly is claimed at any latitude');

  const a = _internals.buildFeatureVector(liveVenue({ location: nyc }), WEATHER, ts, null, null, 50, null);
  const b = _internals.buildFeatureVector(
    liveVenue({ location: null, latitude: nyc.latitude, longitude: nyc.longitude }),
    WEATHER, ts, null, null, 50, null);
  assert.deepEqual(Array.from(a), Array.from(b));
});

// Inference tested membership of the WHOLE types array.

test('gtype one-hots read only the first three Google types, as training did', () => {
  const types = ['bar', 'restaurant', 'food', 'point_of_interest', 'establishment'];
  const map = _internals.buildFeatureMap(
    liveVenue({ types }), WEATHER, new Date(2026, 7, 14, 20, 0), null, null, 50, null);

  // google_type_1..3
  assert.equal(map.gtype_bar, 1, 'types[0]');
  assert.equal(map.gtype_restaurant, 1, 'types[1]');
  assert.equal(map.gtype_food, 1, 'types[2]');
  // Beyond position 3 the training corpus has no column at all, so these were
  // zero for every row the model ever saw.
  assert.equal(map.gtype_point_of_interest, 0,
    'types[3] had no column in the training CSV — inference must not set it');
  assert.equal(map.gtype_establishment, 0,
    'types[4] had no column in the training CSV — inference must not set it');
});

test('a venue with fewer than three types sets only the types it has', () => {
  const map = _internals.buildFeatureMap(
    liveVenue({ types: ['cafe'] }), WEATHER, new Date(2026, 7, 14, 9, 0), null, null, 50, null);
  assert.equal(map.gtype_cafe, 1);
  assert.equal(map.gtype_restaurant, 0);
  assert.equal(map.gtype_establishment, 0);
});

// Event attendance — the inference estimator drifted from the collector.

function tmEvent(venueName, segment, genre) {
  return {
    name: 'An Event',
    classifications: [{ segment: { name: segment }, genre: { name: genre || '' } }],
    _embedded: { venues: [{ name: venueName, location: { latitude: '40.75', longitude: '-73.99' } }] },
  };
}

test('event attendance matches scripts/ml/collectEvents.js estimateAttendance', () => {
  const est = _internals.estimateTmAttendance;
  // The arena vocabulary includes garden and field. "Madison Square Garden" and
  // "Levi's Field" are arenas to the collector and were arenas in the corpus.
  assert.equal(est(tmEvent('Madison Square Garden', 'Music')), 20000, 'garden is an arena');
  assert.equal(est(tmEvent("Levi's Field", 'Sports')), 25000, 'field is an arena');
  assert.equal(est(tmEvent('Barclays Arena', 'Music')), 20000);
  assert.equal(est(tmEvent('Wrigley Stadium', 'Sports')), 25000);
  // Music at a theatre is its own tier.
  assert.equal(est(tmEvent('The Fillmore Theatre', 'Music')), 3000);
  assert.equal(est(tmEvent('Orpheum Theater', 'Music')), 3000);
  assert.equal(est(tmEvent('Some Small Club', 'Music')), 500);
  // Arts and family have their own tiers; both used to collapse to 500.
  assert.equal(est(tmEvent('A Gallery', 'Arts & Theatre')), 1500);
  assert.equal(est(tmEvent('A Hall', 'Family')), 1000);
  assert.equal(est(tmEvent('Anywhere', 'Miscellaneous')), 500);
  assert.equal(est(tmEvent('A Small Room', 'Sports')), 5000, 'non-arena sports');
});

// Nearby event aggregation — one set of events, counted once.

test('nearby-event totals count exactly the events that contribute attendance', async () => {
  const realFetch = global.fetch;
  const realKey = process.env.TICKETMASTER_API_KEY;
  process.env.TICKETMASTER_API_KEY = 'tm-test-key';
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          events: [
            // In range (~0 km), music at a garden -> 20000.
            { ...tmEvent('Madison Square Garden', 'Music') },
            // No coordinates at all: cannot be placed, must not be counted.
            {
              name: 'Ghost', classifications: [{ segment: { name: 'Music' } }],
              _embedded: { venues: [{ name: 'Unknown' }] },
            },
            // ~55 km away — beyond the 2 km the corpus was built with.
            {
              name: 'Far', classifications: [{ segment: { name: 'Music' } }],
              _embedded: { venues: [{ name: 'Far Arena', location: { latitude: '41.25', longitude: '-73.99' } }] },
            },
          ],
        },
      }),
    });

    const ev = await _internals.getNearbyEvents(40.7505, -73.9934, new Date('2026-08-14T23:00:00Z'));
    assert.equal(ev.hasEvent, true);
    assert.equal(ev.totalEvents, 1,
      'only placeable events within the training radius count');
    assert.equal(ev.totalAttendance, 20000,
      'total attendance must be the sum over exactly those events');
    assert.equal(ev.nearestAttendance, 20000);
    assert.equal(ev.nearestType, 'music');
  } finally {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.TICKETMASTER_API_KEY;
    else process.env.TICKETMASTER_API_KEY = realKey;
  }
});

test('an all-out-of-range event list is honestly "no events"', async () => {
  const realFetch = global.fetch;
  const realKey = process.env.TICKETMASTER_API_KEY;
  process.env.TICKETMASTER_API_KEY = 'tm-test-key';
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          events: [{
            name: 'Far', classifications: [{ segment: { name: 'Music' } }],
            _embedded: { venues: [{ name: 'Far Arena', location: { latitude: '41.90', longitude: '-73.99' } }] },
          }],
        },
      }),
    });
    // Distinct coordinate so the cache from the previous test cannot answer.
    const ev = await _internals.getNearbyEvents(40.2505, -73.1934, new Date('2026-08-14T23:00:00Z'));
    assert.equal(ev.hasEvent, false, 'an event 130 km away is not a nearby event');
    assert.equal(ev.totalEvents, 0);
    assert.equal(ev.totalAttendance, 0);
  } finally {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.TICKETMASTER_API_KEY;
    else process.env.TICKETMASTER_API_KEY = realKey;
  }
});

// The ONNX graph consumes POSITIONS.

test('the checked-in ONNX graph and its metadata agree on shape', () => {
  const problems = _internals.verifyModelShape(_internals.getSession(), META);
  assert.deepEqual(problems, [], `artifact/metadata drift: ${problems.join('; ')}`);
});

test('verifyModelShape catches every way the two can disagree', () => {
  const v = _internals.verifyModelShape;
  const session = {
    inputNames: ['input'],
    outputNames: ['variable'],
    inputMetadata: [{ name: 'input', isTensor: true, type: 'float32', shape: ['', 106] }],
  };
  const good = {
    feature_names: Array.from({ length: 106 }, (_, i) => `f${i}`),
    feature_count: 106,
    onnx_input_name: 'input',
    training_metrics: { within_15: 83.6 },
  };
  assert.deepEqual(v(session, good), []);

  // Graph width vs feature_names length.
  const short = { ...good, feature_names: good.feature_names.slice(0, 105), feature_count: 105 };
  assert.ok(v(session, short).some((p) => /105/.test(p) && /106/.test(p)),
    'a graph that takes 106 columns must not be fed 105');

  // feature_count disagreeing with feature_names is a hand-edited metadata file.
  assert.ok(v(session, { ...good, feature_count: 99 }).length > 0);

  // The input tensor name the code binds must exist on the graph.
  assert.ok(v(session, { ...good, onnx_input_name: 'float_input' }).length > 0,
    'binding a name the graph does not have throws on every prediction');

  // Assert it with a session that offers nothing.
  const blind = { inputNames: [], outputNames: [] };
  assert.ok(v(blind, { feature_count: 0, feature_names: [] }).length > 0, 'empty feature_names');
  assert.ok(v(blind, {}).length > 0, 'absent feature_names');
  assert.ok(v(blind, null).length > 0, 'absent metadata');
  assert.ok(v(blind, { feature_names: 'a,b,c' }).length > 0, 'feature_names that is not a list');
  assert.ok(v(session, { feature_count: 0, feature_names: [] }).length > 0);

  // feature_types is a fourth copy of the width and drifts the same way.
  assert.deepEqual(v(session, { ...good, feature_types: new Array(106).fill('float') }), []);
  assert.ok(v(session, { ...good, feature_types: new Array(80).fill('float') }).length > 0);

  // A single-value regression head is what predictBusyness reads: it takes
  // session.outputNames[0] and then .data[0].
  const classifier = {
    inputNames: ['input'],
    outputNames: ['label', 'probabilities'],
    inputMetadata: session.inputMetadata,
    outputMetadata: [
      { name: 'label', isTensor: true, type: 'int64', shape: [''] },
      { name: 'probabilities', isTensor: true, type: 'float32', shape: ['', 5] },
    ],
  };
  assert.ok(v(classifier, good).length > 0,
    'a multi-output graph is not the single-value regressor this code reads');

  // The confidence percentage this file publishes IS metadata.training_metrics
  // .within_15.
  assert.deepEqual(v(session, { ...good, training_metrics: { within_15: 83.6 } }), []);
  for (const bad of [undefined, {}, { within_15: null }, { within_15: 'high' }, { within_15: 0 }, { within_15: 140 }]) {
    assert.ok(v(session, { ...good, training_metrics: bad }).length > 0,
      `training_metrics=${JSON.stringify(bad)} gives the response no honest confidence to report`);
  }
});

test('the promoted model publishes a measured accuracy, not a magic number', async () => {
  const meta = mlPredictor._internals.getMetadata();
  assert.ok(meta, 'the checked-in model is promoted');
  const within15 = meta.training_metrics.within_15;
  assert.ok(Number.isFinite(within15) && within15 > 0 && within15 <= 100);
  const venue = liveVenue({
    popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })),
  });
  const r = await mlPredictor.predictBusyness(venue, WEATHER, new Date());
  const acc = mlPredictor._internals.artifactFigure(mlPredictor._internals.readServedAccuracy(meta), meta.model_version);
  if (acc.status === 'measured') {
    assert.equal(r.confidence, Math.round(acc.percent),
      'a measured artifact publishes its measured accuracy');
    assert.equal(r.confidenceMeasurement.status, 'measured');
    assert.equal(r.confidenceMeasurement.population, acc.population);
  } else {
    assert.equal(r.confidenceMeasurement.status, 'unmeasured',
      'an artifact with no served-population slice must say the accuracy is unmeasured');
    assert.notEqual(r.confidence, Math.round(within15),
      'the blended figure must never be republished as if it were an accuracy');
  }
});

// Cold-start race — a concurrent first request must not silently get the rule engine.

// Memoising the load promise turns a ONE-TIME failure into a PERMANENT one unless the
// promise is guaranteed to settle.
test('a throwing model load resolves false forever, it never rejects', async () => {
  const modPath = require.resolve('../services/mlPredictor');
  const realExists = fs.existsSync;
  delete require.cache[modPath];
  try {
    fs.existsSync = () => { throw new Error('EIO: model volume unreadable'); };
    const broken = require('../services/mlPredictor');
    assert.equal(await broken.init(), false, 'first call must degrade, not throw');
    assert.equal(await broken.init(), false, 'and so must every call after it');
    // The whole point: a prediction still answers, honestly, from the rule engine.
    const r = await broken.predictBusyness(liveVenue(), WEATHER, new Date());
    assert.match(r.predictionMethod, /^rule_engine/);
    assert.equal(r.modelVersion, null);
    assert.ok(Number.isInteger(r.score));
  } finally {
    fs.existsSync = realExists;
    delete require.cache[modPath];
    require('../services/mlPredictor');
  }
});

test('concurrent callers during model load all get the loaded model', async () => {
  const modPath = require.resolve('../services/mlPredictor');
  delete require.cache[modPath];
  const fresh = require('../services/mlPredictor');
  try {
    const results = await Promise.all([fresh.init(), fresh.init(), fresh.init()]);
    assert.deepEqual(results, [true, true, true],
      'a caller that arrives while the model is loading must wait for it, not be told there is no model');
  } finally {
    delete require.cache[modPath];
    require('../services/mlPredictor');
  }
});

// Railway runs UTC, which has no transitions, so this is a developer-machine and
// future-deployment bug rather than a live one — but it is provable, so it is proved.

const { execFileSync } = require('child_process');

// One child per process TZ, running every scenario it is handed.
function forecastHoursInTz(tz, scenarios) {
  const script = `
    const ml = require(${JSON.stringify(path.join(__dirname, '..', 'services', 'mlPredictor'))});
    (async () => {
      const out = [];
      for (const s of ${JSON.stringify(scenarios)}) {
        const base = new Date(s.base);
        const venue = Object.assign({ place_id: null, types: ['bar'], rating: 4.1, price_level: 2,
          user_ratings_total: 100, location: { latitude: 40.71, longitude: -74.0 } }, s.venue || {});
        const f = await ml.predictHourlyForecast(venue, null, 0, 5, base);
        out.push(f.map(e => e.hour));
      }
      // Marker: the module logs to stdout on load, so the payload is fenced.
      process.stdout.write('<<<' + JSON.stringify(out) + '>>>');
    })();
  `;
  const out = execFileSync(process.execPath, ['-e', script], {
    env: { ...process.env, TZ: tz, TICKETMASTER_API_KEY: '' },
    encoding: 'utf8',
  });
  const m = /<<<(.*)>>>/s.exec(out);
  assert.ok(m, `child produced no payload:\n${out}`);
  return JSON.parse(m[1]);
}

test('forecast hour labels follow the wall clock across a DST transition', () => {
  const [fallBack, springForward] = forecastHoursInTz('America/New_York', [
    // 2026-11-01, America/New_York: 1 AM happens twice. The strip shows it once.
    { base: '2026-11-01T04:00:00Z' },
    // 2026-03-08, America/New_York: 2 AM does not exist.
    { base: '2026-03-08T05:00:00Z' },
  ]);
  assert.deepEqual(fallBack, ['12 AM', '1 AM', '2 AM', '3 AM', '4 AM'],
    'fall back: the repeated hour is one bar, labelled as it was scored, and 2 AM follows it');
  assert.deepEqual(springForward, ['12 AM', '1 AM', '3 AM', '4 AM', '5 AM'],
    'spring forward: the skipped hour must not be labelled at all');

  const [utc, zonedFall, zonedSpring] = forecastHoursInTz('UTC', [
    // A zone with no transitions: nothing changes.
    { base: '2026-11-01T00:00:00Z' },
    // The same two nights on Railway's clock, for a venue that carries its
    // own zone. On a UTC host `base` is the venue's wall clock at midnight.
    { base: '2026-11-01T00:00:00Z', venue: { timeZone: 'America/New_York', utcOffsetMinutes: -240 } },
    { base: '2027-03-14T00:00:00Z', venue: { timeZone: 'America/New_York', utcOffsetMinutes: -300 } },
  ]);
  assert.deepEqual(utc, ['12 AM', '1 AM', '2 AM', '3 AM', '4 AM']);
  assert.deepEqual(zonedFall, ['12 AM', '1 AM', '2 AM', '3 AM', '4 AM'],
    'the venue zone shows its repeated hour once, the same way');
  assert.deepEqual(zonedSpring, ['12 AM', '1 AM', '3 AM', '4 AM', '5 AM'],
    'and skips the hour its wall clock never shows');
});


test('a refreshed cache entry moves to the back of the eviction queue', () => {
  const { boundedSet, PREDICTOR_CACHE_MAX } = _internals;
  const MAX = PREDICTOR_CACHE_MAX;
  const map = new Map();
  for (let i = 0; i < MAX; i++) boundedSet(map, `k${i}`, i);
  assert.equal(map.size, MAX);

  // k100 is the honest probe.
  boundedSet(map, 'k100', 'refreshed');
  // Now push 200 brand new keys through. With the refresh honoured, k100 is at
  // the back and survives; without it, k100 is still ~100th in line and goes.
  for (let i = 0; i < 200; i++) boundedSet(map, `new${i}`, i);

  assert.equal(map.get('k100'), 'refreshed',
    'the entry that was just refreshed must not be near the front of the eviction queue');
  assert.equal(map.size, MAX, 'and the ceiling is exactly a ceiling');
  assert.equal(map.has('k0'), false, 'while genuinely cold keys are the ones dropped');
});

test('boundedSet enforces a per-map ceiling and never grows past it', () => {
  const { boundedSet } = _internals;
  const map = new Map();
  for (let i = 0; i < 50; i++) {
    boundedSet(map, `k${i}`, i, 10);
    assert.ok(map.size <= 10, `size ${map.size} after ${i}`);
  }
  assert.equal(map.size, 10);
  // Re-inserting an existing key must not cost an unrelated entry.
  boundedSet(map, 'k49', 'again', 10);
  assert.equal(map.size, 10);
  assert.equal(map.get('k49'), 'again');
});

test('the event cache is bounded by the same helper as every other cache', async () => {
  const realFetch = global.fetch;
  const realKey = process.env.TICKETMASTER_API_KEY;
  process.env.TICKETMASTER_API_KEY = 'tm-test-key';
  try {
    // An unbounded event cache is a memory leak keyed by caller-chosen coordinates; a
    // shrinking one buys back paid Ticketmaster calls.
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ _embedded: { events: [] } }) });
    const ts = new Date('2026-08-14T23:00:00Z');
    const MAX = _internals.EVENT_CACHE_MAX;
    // Fill past the ceiling so the eviction branch actually runs — that is the branch
    // that carried the eviction twice.
    for (let i = 0; i < MAX + 40; i++) {
      await _internals.getNearbyEvents(10 + i * 0.01, 20 + i * 0.01, ts);
    }
    assert.equal(_internals.eventCacheSize(), MAX,
      'the cache must sit AT its ceiling, not one slot below it forever');
    // And STAY there. An insert that evicts twice makes the size oscillate
    // MAX / MAX-1, so a single sample can pass by luck; several cannot.
    for (let i = 0; i < 4; i++) {
      await _internals.getNearbyEvents(70 + i * 0.01, 80 + i * 0.01, ts);
      assert.equal(_internals.eventCacheSize(), MAX,
        `one insert must evict exactly one entry (after extra insert ${i})`);
    }

    // And the most recent lookups are the ones still remembered, so re-asking
    // is free rather than a second paid call.
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ _embedded: { events: [] } }) }; };
    for (let i = MAX + 10; i < MAX + 40; i++) {
      await _internals.getNearbyEvents(10 + i * 0.01, 20 + i * 0.01, ts);
    }
    assert.equal(calls, 0, 'a remembered "no events here" must not be re-purchased');
  } finally {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.TICKETMASTER_API_KEY;
    else process.env.TICKETMASTER_API_KEY = realKey;
  }
});

// weatherService's failure contract is null.

test('a weather outage lowers confidence and is left out of dataSourcesUsed', async () => {
  const venue = liveVenue({
    popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })),
  });
  const withWx = await mlPredictor.predictBusyness(venue, WEATHER, new Date());
  const noWx = await mlPredictor.predictBusyness(venue, null, new Date());

  assert.equal(withWx.predictionMethod, 'ml');
  assert.ok(withWx.dataSourcesUsed.includes('weather'));

  if (noWx.predictionMethod === 'ml') {
    assert.ok(!noWx.dataSourcesUsed.includes('weather'),
      'climatology is not a reading and must not be reported as one');
    assert.equal(noWx.confidence, Math.max(0, withWx.confidence - 15),
      'the rule engine adds 15 for having weather; the ML path must give the same 15 back');
  } else {
    // The other honest answer: refuse the model and say so.
    assert.match(noWx.predictionMethod, /^rule_engine/);
  }
});

test('a missing reading imputes the training climatology, never 20 degrees', () => {
  // The replacement is prepare_features' add_climate_anomaly climatology, which also
  // makes temp_anomaly resolve to 0.
  const lat = 40.71;
  const month = 8;
  const norm = _internals.climateNorm(lat, month);
  assert.ok(Number.isFinite(norm), 'the shipped metadata carries temp_norms');
  assert.equal(_internals.tempForFeature(null, lat, month), norm);
  assert.equal(_internals.tempForFeature({}, lat, month), norm);
  assert.notEqual(norm, 20);

  const map = _internals.buildFeatureMap(
    liveVenue(), null, new Date(2026, 7, 14, 20, 0), null, null, 50, null);
  assert.equal(map.temperature, norm);
  assert.equal(map.temp_anomaly, 0, 'an imputed temperature is not an anomaly');
  assert.equal(map.cold_outdoor, 0);
  assert.equal(map.weather_unknown, 1, 'a missing reading lands in a bucket the model has seen');
  assert.equal(map.weather_clear, 0);
});

// It gates a paid product surface, so the two things that matter are that one account is
// one bucket and that a read never spends.

const forecastUsage = require('../services/forecastUsage');

// A fresh id per test — the meter is a process-wide in-memory map.
let nextId = 900000;
const freshId = () => ++nextId;

test('forecast meter: a string id and a numeric id are one account', () => {
  const id = freshId();
  forecastUsage.recordView(id);
  forecastUsage.recordView(String(id));
  assert.equal(forecastUsage.getUsedThisMonth(id), 2,
    'two spellings of one user id must not mint two free allowances');
  assert.equal(forecastUsage.getUsedThisMonth(String(id)), 2);
});

test('forecast meter: an unusable id is refused, not given its own lane', () => {
  for (const bad of [null, undefined, 0, -1, 1.5, '', 'abc', {}, [], NaN, true]) {
    assert.equal(forecastUsage.recordView(bad), 0, `recordView(${String(bad)})`);
    assert.equal(forecastUsage.getUsedThisMonth(bad), 0, `getUsedThisMonth(${String(bad)})`);
  }
});

test('forecast meter: reading the meter never spends it', () => {
  const id = freshId();
  for (let i = 0; i < 5; i++) assert.equal(forecastUsage.getUsedThisMonth(id), 0);
  assert.equal(forecastUsage.recordView(id), 1);
  for (let i = 0; i < 5; i++) assert.equal(forecastUsage.getUsedThisMonth(id), 1);
});

test('forecast meter: counting is per account and monotonic', () => {
  const a = freshId();
  const b = freshId();
  for (let i = 1; i <= forecastUsage.FREE_MONTHLY_FORECASTS; i++) {
    assert.equal(forecastUsage.recordView(a), i);
  }
  assert.equal(forecastUsage.getUsedThisMonth(a), forecastUsage.FREE_MONTHLY_FORECASTS);
  assert.equal(forecastUsage.getUsedThisMonth(b), 0, 'one account spending does not spend another');
  // Past the free allowance the counter keeps climbing — gateForecast reads
  // `used >= limit`, so a counter that saturated would be a free allowance.
  assert.equal(forecastUsage.recordView(a), forecastUsage.FREE_MONTHLY_FORECASTS + 1);
});

test('forecast meter: the allowance is monthly, and a new month is a new allowance', () => {
  const id = freshId();
  forecastUsage.recordView(id);
  assert.equal(forecastUsage.getUsedThisMonth(id), 1);

  // Move a full month forward.
  const OriginalDate = global.Date;
  const SKEW = 45 * 24 * 60 * 60 * 1000;
  try {
    global.Date = class extends OriginalDate {
      constructor(...args) {
        if (args.length === 0) super(OriginalDate.now() + SKEW);
        else super(...args);
      }
      static now() { return OriginalDate.now() + SKEW; }
    };
    assert.equal(forecastUsage.getUsedThisMonth(id), 0, 'next month starts clean');
    assert.equal(forecastUsage.recordView(id), 1);
  } finally {
    global.Date = OriginalDate;
  }
  // And back on the real clock the stale record is gone, not resurrected.
  assert.equal(forecastUsage.getUsedThisMonth(id), 0,
    'the record now belongs to a month that is not this one');
});

// Weather service — the parts __tests__/upstreamBudgets.test.js does not already pin.

const weatherService = require('../services/weatherService');

test('weather: a 200 with a missing temperature is a failure, not 0 degrees', async () => {
  weatherService.__resetWeatherState();
  process.env.WEATHER_API_KEY = 'test-key';
  const real = global.fetch;
  let calls = 0;
  try {
    global.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ main: {}, weather: [{ id: 800 }] }) };
    };
    assert.equal(await weatherService.getWeather(51.5, -0.12), null);
    // And it is remembered, so a broken upstream cannot re-charge the budget
    // once per request.
    assert.equal(await weatherService.getWeather(51.5, -0.12), null);
    assert.equal(calls, 1);
    assert.equal(weatherService.weatherBudgetStatus().dailyUsed, 1);
  } finally {
    global.fetch = real;
    weatherService.__resetWeatherState();
  }
});

test('weather: a coordinate that cannot be a coordinate never reaches the vendor', async () => {
  weatherService.__resetWeatherState();
  process.env.WEATHER_API_KEY = 'test-key';
  const real = global.fetch;
  let calls = 0;
  try {
    global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ main: { temp: 70 }, weather: [{ id: 800 }] }) }; };
    for (const [lat, lon] of [[undefined, undefined], [null, null], ['', ''], [NaN, 0], [91, 0], [0, 181], [[], []], [false, false]]) {
      assert.equal(await weatherService.getWeather(lat, lon), null, `${String(lat)},${String(lon)}`);
    }
    assert.equal(calls, 0, 'an unanswerable question must not be paid for');
    assert.equal(weatherService.weatherBudgetStatus().dailyUsed, 0);
  } finally {
    global.fetch = real;
    weatherService.__resetWeatherState();
  }
});

test('weather: the readings it hands out are frozen, so one caller cannot poison the cache', async () => {
  weatherService.__resetWeatherState();
  process.env.WEATHER_API_KEY = 'test-key';
  const real = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({ main: { temp: 71.2, feels_like: 70, humidity: 44 }, wind: { speed: 6 }, weather: [{ id: 800, main: 'Clear', description: 'clear sky' }] }),
    });
    const a = await weatherService.getWeather(35.68, 139.69);
    assert.equal(Object.isFrozen(a), true);
    try { a.temp = -40; } catch { /* strict-mode throw is also fine */ }
    const b = await weatherService.getWeather(35.68, 139.69);
    assert.equal(b.temp, 71.2, 'a mutation by one consumer must not reach the next');
    // fetchedAt is the observation time, not "now" — a cache hit must not
    // relabel a 29-minute-old reading as live.
    assert.equal(b.fetchedAt, a.fetchedAt);
  } finally {
    global.fetch = real;
    weatherService.__resetWeatherState();
  }
});

test('weather: an explicitly null options argument is not a silent outage', async () => {
  weatherService.__resetWeatherState();
  process.env.WEATHER_API_KEY = 'test-key';
  const real = global.fetch;
  try {
    global.fetch = async (url) => ({
      ok: true, status: 200,
      json: async () => (String(url).includes('/forecast')
        ? { list: [{ dt_txt: '2026-08-15 12:00:00', main: { temp: 70 }, wind: { speed: 2 }, weather: [{ description: 'clear', icon: '01d' }] }] }
        : { main: { temp: 66, humidity: 50 }, wind: { speed: 3 }, weather: [{ id: 800, main: 'Clear' }] }),
    });
    // `opts = {}` is a DEFAULT, which only applies to `undefined`.
    const r = await weatherService.getWeather(47.6, -122.3, null);
    assert.ok(r && r.temp === 66, 'a null options object is "no options", not "no weather"');
    const f = await weatherService.getForecast(47.6, -122.3, null);
    assert.notEqual(f, null);
  } finally {
    global.fetch = real;
    weatherService.__resetWeatherState();
  }
});

test('weather: the documented ceilings are the ones actually enforced', () => {
  const { limits } = weatherService.weatherBudgetStatus();
  // Pinned so a silent change stays visible; raise only with a paid plan confirmed on an
  // invoice.
  assert.equal(limits.daily, 950);
  assert.equal(limits.perMinute, 55);
  assert.equal(limits.perUserHourly, 40);
});


test('every number in a prediction is a clean integer in range', async () => {
  const venue = liveVenue({
    popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })),
  });
  const r = await mlPredictor.predictBusyness(venue, WEATHER, new Date());
  assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100, `score ${r.score}`);
  assert.ok(Number.isInteger(r.confidence) && r.confidence >= 0 && r.confidence <= 100, `confidence ${r.confidence}`);
  assert.equal(r.label, mlPredictor.getLabel(r.score));
  assert.ok(Array.isArray(r.dataSourcesUsed));
});

test('the feature vector never carries NaN or Infinity, whatever the caller sends', () => {
  const nasty = [
    liveVenue({ rating: undefined, price_level: undefined, user_ratings_total: undefined }),
    liveVenue({ types: [], location: null }),
    liveVenue({ location: { latitude: null, longitude: null } }),
    liveVenue({ user_ratings_total: -5, rating: 0 }),
  ];
  for (const v of nasty) {
    const vec = _internals.buildFeatureVector(v, null, new Date(2026, 0, 1, 3, 0), null, null, 40, null);
    assert.equal(vec.length, META.feature_names.length);
    for (let i = 0; i < vec.length; i++) {
      assert.ok(Number.isFinite(vec[i]),
        `feature ${META.feature_names[i]} is ${vec[i]} for ${JSON.stringify(v.location)}`);
    }
  }
});

// If it stops being true, the shape check has to be added in the same edit.

test('no route supplies popular_times, so the corpus write stays unreachable', () => {
  const routeDir = path.join(__dirname, '..', 'routes');
  const suppliers = fs.readdirSync(routeDir)
    .filter((f) => f.endsWith('.js'))
    .filter((f) => /popular_times\s*:/.test(fs.readFileSync(path.join(routeDir, f), 'utf8')));
  assert.deepEqual(suppliers, [],
    'a route now supplies popular_times: services/mlPredictor.js storeGoogleBaselines '
    + 'will start INSERTing into ml_venue_baselines under a place id that routes/crowd.js '
    + 'POST /batch does not shape-check. Add the check and update the tripwire comment.');
});

test('the two caller-facing caches are keyed on what the server decides', () => {
  const fs2 = require('fs');
  const path2 = require('path');
  const predictor = fs2.readFileSync(path2.join(__dirname, '..', 'services', 'mlPredictor.js'), 'utf8');
  const crowd = fs2.readFileSync(path2.join(__dirname, '..', 'routes', 'crowd.js'), 'utf8');

  // The key is built in one helper now, shared with the range prefetch, so the two cannot
  // disagree about where an answer is stored.
  assert.match(predictor, /function eventCacheKeyFor\(lat, lng, ms\) \{/);
  assert.match(predictor, /return `\$\{lat\.toFixed\(2\)\},\$\{lng\.toFixed\(2\)\},\$\{slot\}`;/);
  assert.match(predictor, /const cacheKey = eventCacheKeyFor\(lat, lng, keyTs\.getTime\(\)\);/);

  // The card cache key carried the caller's own localHour and localDay, which the venue
  // clock overrides before anything is scored.
  assert.match(crowd, /const serverHour = now\.getHours\(\);/);
  assert.match(crowd, /const cacheKey = `full:\$\{placeId\}:\$\{serverHour\}:\$\{serverDay\}`;/);
  assert.doesNotMatch(crowd, /const cacheKey = `full:\$\{placeId\}:\$\{localHour\}:\$\{localDay\}`;/);
});

test('a 24 hour strip buys its events once, not once per hour', async () => {
  // Each hour asked Ticketmaster for itself and their windows overlap by three of their
  // four hours, so a strip re-bought most of the same events 24 times.
  const fs2 = require('fs');
  const path2 = require('path');
  const predictor = fs2.readFileSync(path2.join(__dirname, '..', 'services', 'mlPredictor.js'), 'utf8');

  assert.match(predictor, /async function prefetchEventRange\(lat, lng, startMs, hours, userId, opts, retry = true\) \{/);
  // It seeds every wanted slot from ONE fetched list, through the same pure
  // filter the per-hour path uses, so a seeded answer equals a fetched one.
  assert.match(predictor, /buildEventResult\(events, lat, lng, h\)\)/);
  // It skips slots that already have an answer, and does nothing for a single
  // slot, which is the case getNearbyEvents already handles well.
  assert.match(predictor, /if \(wanted\.length < 2\) return;/);
  // It charges the budget once, like any other fetch.
  assert.match(predictor, /if \(!allowEventFetch\(userId, opts\)\) return;/);
  // And it can never be the reason a strip fails: the call is guarded, and its
  // own body swallows a failure rather than seeding a wrong answer.
  assert.match(predictor, /async function seedSlotEvents\([\s\S]{0,600}?\} catch \{ \/\* seed nothing \*\/ \}/);
});

test('the forecast meter counts distinct venues, and a venue already opened stays open', () => {
  const forecastUsage = require('../services/forecastUsage');
  const id = 987650;
  assert.equal(forecastUsage.recordView(id, 'VENUE_A'), 1);
  assert.equal(forecastUsage.recordView(id, 'VENUE_A'), 1, 're-opening the same venue must not spend the allowance');
  assert.equal(forecastUsage.recordView(id, 'VENUE_B'), 2);
  assert.equal(forecastUsage.hasViewed(id, 'VENUE_A'), true);
  assert.equal(forecastUsage.hasViewed(id, 'VENUE_C'), false);
  assert.equal(forecastUsage.hasViewed(id, ''), false);
  assert.equal(forecastUsage.recordView(id), 3, 'a view with no venue (a Birdie turn) still counts');
});
