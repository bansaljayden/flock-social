// ---------------------------------------------------------------------------
// A VENUE WITH NO CURVE OF ITS OWN: CROWD_NO_CURVE_FALLBACK.
//
// services/mlPredictor.js can answer the no-baseline exit with the shipped
// artifact's category_baselines value instead of the rule engine, for a venue
// with 200 or more Google reviews and no ml_venue_baselines row at all. What
// this file pins, against the real artifact's metadata with Postgres scripted
// and the ONNX session stubbed to throw (so any model run on these paths
// would show up as rule_engine_fallback):
//
//   * switched off (unset, empty, or any value that is not exactly
//     "category_curve"), a venue with no curve gets today's answer, compared
//     whole, and the presence probe is never sent; a bad value warns once;
//   * switched on, every gate sends the venue back to today's answer on its
//     own: under 200 reviews, any baseline row at all (a curve that is zero at
//     this hour included), a refused or failed baseline lookup, a popular_times
//     payload, no usable place id, an unknown or non-finite table value,
//     another artifact version;
//   * the answer: the table's value rounded and clamped, its tag, a null model
//     version, its sources, baselineScore, and its confidence: since
//     2026-11-27 unmeasured, crowdEngine's input-completeness ladder, because
//     the table's figure (since 3.0.0-starling, within-15 37.2 on 146,217
//     real readings; 2.8.0-starling's 76.0 was on generated readings) is
//     kept as a record, never published;
//   * the row: guessCategory over the first three Google types, the ones the
//     table was measured on, never the whole list, and only when those types
//     name one of its categories (an airport, a hotel or no types at all is
//     not given the catch-all restaurant row);
//   * the presence probe: cached (a no for a few minutes, a yes for a day),
//     charged to the venue-lookup budget, silent on a refusal or a failure,
//     and answered by every read that sees the venue's rows (a strip's
//     whole-curve read, the rows it remembers, a slot lookup, the count a
//     venue profile save makes), so a cached no older than rows this process
//     has read never puts the table beside them;
//   * a stale no: a probe never writes its no over an answer that landed
//     after it was sent, a remembered empty curve never makes an old no look
//     fresh, and a no older than the recheck window is asked again, charged,
//     at the moment the table would be served;
//   * one response, one answer: a headline that came back the table before
//     its strip read the curve is scored again (agreeWithStrip) and counted
//     once, and with the switch off that step hands the headline back
//     untouched with nothing read;
//   * the name: a rule_engine one, so app builds already shipped never show
//     it as LIVE, and still read by its exact name;
//   * the strip, the coverage counter, the coverage block's switch (on only
//     while the gate's own rule can serve the table), and the words
//     crowdEngine gives it;
//   * the re-measure a retrain needs before its table ships:
//     scripts/ml/train/noCurveFallbackEval.js refuses another artifact's table
//     by default, and --allow-version=<v> scores exactly the artifact named v,
//     its own table, while production keeps serving the table beside the
//     artifact it was measured with (3.0.0-starling) only.
//
// __tests__/noCurveFallbackSurfaces.test.js takes the same number through the
// real routes. No network, no database. Run: node --test  (from backend/)
// ---------------------------------------------------------------------------

process.env.TZ = 'UTC';
delete process.env.TICKETMASTER_API_KEY;
delete process.env.ML_SHIP_GATE_OVERRIDE;
for (const k of ['CROWD_NO_CURVE_FALLBACK', 'CROWD_SERVE_MODE', 'CROWD_NOWCAST_ENABLED']) delete process.env[k];

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const crowdEngine = require('../services/crowdEngine');

const MOD = require.resolve('../services/mlPredictor');
const ORT = require.resolve('onnxruntime-node');
const DB = require.resolve('../config/database');
const META_FILE = path.join(__dirname, '..', 'scripts', 'ml', 'models', 'model_metadata.json');
const META = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));

const SWITCH = 'CROWD_NO_CURVE_FALLBACK';
const ON = 'category_curve';
const METHOD = 'rule_engine_category_table';
const SWITCH_ENV = [SWITCH, 'CROWD_SERVE_MODE', 'CROWD_NOWCAST_ENABLED'];

// Friday 2026-09-04, 9 PM on the venue's wall clock (this process runs UTC).
const TS = new Date(Date.UTC(2026, 8, 4, 21, 0, 0));
const DOW = TS.getDay();
const HOUR = TS.getHours();
const WX = { temp: 70, humidity: 50, windSpeed: 4, isRaining: false, conditionId: 800 };

let seq = 0;
const placeIdFor = (tag) => `ChIJnocurve${tag}${String(++seq).padStart(6, '0')}`;

// A bar with 900 reviews and, unless a test gives it rows, no curve at all.
function venue(over = {}) {
  return {
    place_id: placeIdFor('V'),
    name: 'No Curve Bar',
    types: ['bar', 'restaurant', 'food'],
    rating: 4.4,
    price_level: 2,
    user_ratings_total: 900,
    location: { latitude: 40.61, longitude: -75.38 },
    ...over,
  };
}

const tableValue = (category, dow = DOW, hour = HOUR) => META.category_baselines[`${category}_${dow}_${hour}`];

// What the no-baseline exit answers today: the rule engine's own result plus
// the four fields the exit sets. No Ticketmaster key in this process, so the
// lookup says why it saw nothing.
function todaysAnswer(v, weather, ts, method = 'rule_engine_no_baseline') {
  return {
    ...crowdEngine.calculateCrowdScore(v, weather, ts),
    predictionMethod: method,
    modelVersion: null,
    eventsObserved: false,
    eventsUnavailableReason: 'no_api_key',
  };
}

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

// A scripted Postgres. `curves` maps a place id to its ml_venue_baselines rows
// as { 'day_hour': baseline }; a place id it does not name has no row at all.
// `fail` is a pattern for statements that throw. Every read answers with what
// the table held when it was SENT, the way a Postgres snapshot does, so a read
// that is slow to come back still says what it saw. `holdPresence` keeps each
// presence probe in flight until releasePresence(); `curveDelayMs` holds every
// whole-curve read that long.
const CURVE_READ = /^SELECT day_of_week, hour, baseline, source, updated_at FROM ml_venue_baselines WHERE google_place_id = \$1$/;
function scriptedDb({ curves = {}, fail = null, holdPresence = false, curveDelayMs = 0 } = {}) {
  const sent = [];
  const held = [];
  const heldWaiters = [];
  const rowsOf = (placeId) => Object.entries(curves[placeId] || {}).map(([k, v]) => {
    const [d, h] = k.split('_').map(Number);
    return { day_of_week: d, hour: h, baseline: String(v), source: 'collected', updated_at: new Date() };
  });
  const query = async (text, params = []) => {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    sent.push({ sql, params });
    if (fail && fail.test(sql)) throw new Error('scripted failure');
    if (/^SELECT 1 FROM ml_venue_baselines WHERE google_place_id = \$1 LIMIT 1$/.test(sql)) {
      const answer = { rows: rowsOf(params[0]).length ? [{ '?column?': 1 }] : [] };
      if (!holdPresence) return answer;
      return new Promise((resolve) => {
        held.push(() => resolve(answer));
        while (heldWaiters.length) heldWaiters.shift()();
      });
    }
    if (/FROM ml_venue_baselines WHERE google_place_id = \$1 AND \(/.test(sql)) {
      const slots = [[params[1], params[2]], [params[3], params[4]], [params[5], params[6]]];
      return { rows: rowsOf(params[0]).filter((r) => slots.some(([d, h]) => r.day_of_week === d && r.hour === h)) };
    }
    if (CURVE_READ.test(sql)) {
      const rows = rowsOf(params[0]);
      if (curveDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, curveDelayMs));
      return { rows };
    }
    // services/venueCorpus.js checkCorpusMembership: no ml_venues row, and
    // the venue's baseline rows counted.
    if (/\(SELECT COUNT\(\*\)::int FROM ml_venue_baselines WHERE google_place_id = \$1\) AS baseline_rows/.test(sql)) {
      return { rows: [{ in_venues: false, baseline_rows: rowsOf(params[0]).length }] };
    }
    if (/FROM venue_feedback/.test(sql)) return { rows: [{}] };
    return { rows: [] };
  };
  const presence = () => sent.filter((s) => /^SELECT 1 FROM ml_venue_baselines/.test(s.sql));
  const curveReads = () => sent.filter((s) => CURVE_READ.test(s.sql)).length;
  // Resolves once a presence probe is in flight and held.
  const presenceSent = () => (held.length ? Promise.resolve() : new Promise((resolve) => heldWaiters.push(resolve)));
  const releasePresence = () => { while (held.length) held.shift()(); };
  return { query, sent, presence, curveReads, presenceSent, releasePresence };
}

// Every hour of the week at one level: a venue the collector has fully read.
function allSlots(level) {
  const curve = {};
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) curve[`${d}_${h}`] = level;
  return curve;
}

// The shape a real artifact presents, so every load gate opens, and a run()
// that throws: nothing in this file may reach the model. `sessionFails` makes
// the session itself fail to open, which leaves the server with no model.
function stubOrt({ sessionFails = false } = {}) {
  const inputName = META.onnx_input_name || 'input';
  const session = {
    inputNames: [inputName],
    outputNames: ['variable'],
    inputMetadata: [{ name: inputName, isTensor: true, type: 'float32', shape: ['', META.feature_names.length] }],
    outputMetadata: [{ name: 'variable', isTensor: true, type: 'float32', shape: ['', 1] }],
    run: async () => { throw new Error('the model ran on a path that must not run it'); },
  };
  return {
    InferenceSession: {
      create: async () => {
        if (sessionFails) throw new Error('the ONNX session could not be opened');
        return session;
      },
    },
    Tensor: class Tensor {
      constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
    },
  };
}

// A fresh predictor on `db`, with the switches set to `env` for the whole call
// (they are read at call time) and the metadata rewritten on the way in when
// `mutateMeta` is given. Load logs are kept out of the test output.
// `modelLoads: false` opens no session, so the server serves without a model.
async function withPredictor({ db = scriptedDb(), env = {}, mutateMeta, modelLoads = true } = {}, fn) {
  const saved = Object.fromEntries(SWITCH_ENV.map((k) => [k, process.env[k]]));
  const savedMod = require.cache[MOD];
  const savedOrt = require.cache[ORT];
  const savedDb = require.cache[DB];
  const realReadFileSync = fs.readFileSync;
  for (const k of SWITCH_ENV) delete process.env[k];
  Object.assign(process.env, env);
  try {
    require.cache[ORT] = { id: ORT, filename: ORT, loaded: true, exports: stubOrt({ sessionFails: !modelLoads }) };
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: db };
    if (mutateMeta) {
      fs.readFileSync = (p, ...rest) => (String(p).endsWith('model_metadata.json')
        ? JSON.stringify(mutateMeta(JSON.parse(realReadFileSync(META_FILE, 'utf8'))))
        : realReadFileSync(p, ...rest));
    }
    delete require.cache[MOD];
    const predictor = require(MOD);
    const quiet = console.log;
    const quietWarn = console.warn;
    console.log = () => {};
    if (!modelLoads) console.warn = () => {};
    try {
      assert.equal(await predictor.init(), modelLoads, modelLoads
        ? 'the artifact must load: this file is about what it serves'
        : 'the session must fail to open');
    } finally {
      console.log = quiet;
      console.warn = quietWarn;
    }
    return await fn(predictor, db);
  } finally {
    fs.readFileSync = realReadFileSync;
    delete require.cache[MOD];
    if (savedOrt) require.cache[ORT] = savedOrt; else delete require.cache[ORT];
    if (savedDb) require.cache[DB] = savedDb; else delete require.cache[DB];
    if (savedMod) require.cache[MOD] = savedMod;
    for (const k of SWITCH_ENV) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

// console.warn, captured for the length of fn.
async function capturingWarnings(fn) {
  const warned = [];
  const real = console.warn;
  console.warn = (...args) => { warned.push(args.join(' ')); };
  try {
    await fn();
  } finally {
    console.warn = real;
  }
  return warned;
}

const FALLBACK_KEYS = ['baselineData', 'baselineScore', 'confidence', 'confidenceMeasurement', 'dataSourcesUsed',
  'eventsObserved', 'eventsUnavailableReason', 'factors', 'label', 'modelVersion', 'predictionMethod', 'score'];

// ---------------------------------------------------------------------------
// 1. Off: exactly today's answer.
// ---------------------------------------------------------------------------

test('switched off, a venue with no curve gets exactly today\'s answer, and no presence probe is sent', async () => {
  const statements = [];
  for (const env of [{}, { [SWITCH]: '' }]) {
    await withPredictor({ env }, async (p, db) => {
      const v = venue();
      const r = await p.predictBusyness(v, WX, TS);
      assert.deepStrictEqual(r, todaysAnswer(v, WX, TS), `${JSON.stringify(env)}: the whole response is today's`);
      assert.equal(db.presence().length, 0, 'switched off, nothing new is read');
      assert.equal(p._internals.noCurveFallbackEnabled(), false);
      assert.equal(p.noCurveFallbackEnabled(), false);
      assert.equal(p.predictionCoverage().noCurveFallback, false);
      assert.equal(p.predictionCoverage().categoryCurve, 0);
      // The strip, too: every hour today's tag, and no source named.
      assert.equal(p._internals.hourlyAttributionOn(), false);
      const strip = await p.predictHourlyForecast(v, WX, 19, 4, TS);
      for (const h of strip) {
        assert.equal(h.predictionMethod, 'rule_engine_no_baseline', h.hour);
        assert.ok(!('numberSource' in h) && !('liveReadings' in h), h.hour);
        assert.equal(h.baselineScore, null, h.hour);
      }
      statements.push(db.sent.map((s) => s.sql));
    });
  }
  assert.deepStrictEqual(statements[0], statements[1], 'unset and empty send the same statements');
});

test('a value that is not exactly "category_curve" leaves it off, and says so once', async () => {
  for (const value of ['CATEGORY_CURVE', ' category_curve', 'category_curve ', 'category-curve', 'true', '1', 'on', 'curve_offset']) {
    const warned = await capturingWarnings(() => withPredictor({ env: { [SWITCH]: value } }, async (p, db) => {
      for (let i = 0; i < 3; i++) assert.equal(p._internals.noCurveFallbackEnabled(), false, JSON.stringify(value));
      const v = venue();
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS), JSON.stringify(value));
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS));
      assert.equal(db.presence().length, 0);
    }));
    const mine = warned.filter((w) => w.includes(SWITCH));
    assert.equal(mine.length, 1, `${JSON.stringify(value)}: one warning, not one per prediction`);
    assert.ok(mine[0].includes(JSON.stringify(value)) && mine[0].includes(`"${ON}"`), mine[0]);
  }
  for (const env of [{}, { [SWITCH]: '' }, { [SWITCH]: ON }]) {
    const warned = await capturingWarnings(() => withPredictor({ env }, async (p) => {
      p._internals.noCurveFallbackEnabled();
      await p.predictBusyness(venue(), WX, TS);
    }));
    assert.equal(warned.filter((w) => w.includes(SWITCH)).length, 0, `${JSON.stringify(env)} is not a bad value`);
  }
});

// ---------------------------------------------------------------------------
// 2. On: the table's typical level, and every gate.
// ---------------------------------------------------------------------------

test('switched on, a venue with 200+ reviews and no row at all gets the table\'s typical level for its category at that hour', async () => {
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    const v = venue();
    const r = await p.predictBusyness(v, WX, TS);
    const value = Math.round(tableValue('bar'));
    assert.equal(value, 66, 'bar, Friday 9 PM, on the shipped table (66.2, 3.0.0-starling\'s)');
    // The confidence is the venue's input-completeness ladder, the rule
    // engine's own figure for it, and the block says so: the table's only
    // figure describes generated readings.
    const ladder = crowdEngine.calculateCrowdScore(v, WX, TS).confidence;
    assert.notEqual(ladder, 76, 'the fixture must tell the ladder from the old figure');
    assert.deepStrictEqual(r, {
      score: value,
      label: crowdEngine.getLabel(value),
      confidence: ladder,
      factors: {},
      dataSourcesUsed: ['google_places', 'category_curve'],
      predictionMethod: METHOD,
      modelVersion: null,
      confidenceMeasurement: {
        status: 'unmeasured',
        means: 'input_completeness',
        metric: 'venue_metadata_completeness',
        population: null,
        populationRows: null,
        measuredPercent: null,
        weatherPenalty: 0,
      },
      eventsObserved: false,
      eventsUnavailableReason: 'no_api_key',
      baselineData: null,
      baselineScore: value,
    });
    assert.deepStrictEqual(Object.keys(r).sort(), FALLBACK_KEYS);
    // Not the rule engine's number, and not anything the model or the
    // weather made.
    assert.notEqual(r.score, crowdEngine.calculateCrowdScore(v, WX, TS).score);
    for (const s of ['ml_model', 'weather', 'ticketmaster_events', 'recent_live_readings', 'venue_data']) {
      assert.ok(!r.dataSourcesUsed.includes(s), s);
    }
    // One presence probe, for this venue, and a second prediction reads the cache.
    assert.deepStrictEqual(db.presence().map((s) => s.params), [[v.place_id]]);
    const again = await p.predictBusyness(v, WX, TS);
    assert.deepStrictEqual(again, r);
    assert.equal(db.presence().length, 1);
    assert.equal(p.noCurveFallbackEnabled(), true);
  });
});

test('the category is guessCategory(types), the hour and weekday are the scored timestamp\'s, and the value is rounded and clamped', async () => {
  const club = { types: ['night_club', 'bar'] };
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    const r = await p.predictBusyness(venue(club), WX, TS);
    assert.equal(r.score, Math.round(tableValue('nightclub')), 'night_club is a nightclub, not a bar');
    const late = new Date(Date.UTC(2026, 8, 7, 4, 0, 0)); // Monday 4 AM
    const r2 = await p.predictBusyness(venue(), WX, late);
    assert.equal(r2.score, Math.round(tableValue('bar', 1, 4)));
    // A restaurant is named by its own types (guessCategory has no test for
    // one: it is what is left over), and then it gets the restaurant row.
    const r3 = await p.predictBusyness(venue({ types: ['italian_restaurant', 'food', 'point_of_interest'] }), WX, TS);
    assert.equal(r3.predictionMethod, METHOD);
    assert.equal(r3.score, Math.round(tableValue('restaurant')));
  });
  for (const [stored, served] of [[150, 100], [-5, 0], [0.4, 0], [99.5, 100]]) {
    await withPredictor({
      env: { [SWITCH]: ON },
      mutateMeta: (m) => ({ ...m, category_baselines: { ...m.category_baselines, [`bar_${DOW}_${HOUR}`]: stored } }),
    }, async (p) => {
      const r = await p.predictBusyness(venue(), WX, TS);
      assert.equal(r.predictionMethod, METHOD, String(stored));
      assert.equal(r.score, served, String(stored));
      assert.equal(r.label, crowdEngine.getLabel(served));
      // A zero is not an ordering axis, the same rule the model path keeps.
      assert.equal(r.baselineScore, served > 0 ? served : null);
    });
  }
});

test('the category is read off the first three Google types, the ones the table was measured on', async () => {
  // The study read google_type_1..3 (types[0..2] of the same Places array the
  // card passes whole). A bar fourth in the list was never part of what it
  // scored: this place was measured with the restaurant row.
  const types = ['american_restaurant', 'restaurant', 'food', 'bar', 'point_of_interest', 'establishment'];
  const restaurant = Math.round(tableValue('restaurant'));
  assert.notEqual(restaurant, Math.round(tableValue('bar')), 'the two rows differ at this hour');
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    assert.equal(p._internals.NO_CURVE_FALLBACK_TYPES_READ, 3);
    const r = await p.predictBusyness(venue({ types }), WX, TS);
    assert.equal(r.predictionMethod, METHOD);
    assert.equal(r.score, restaurant, 'the row of the three types it was measured on, not the bar fourth');
    // Third is inside them, and a club fourth is still not read.
    const clubFourth = ['restaurant', 'food', 'bar', 'night_club'];
    assert.notEqual(Math.round(tableValue('bar')), Math.round(tableValue('nightclub')));
    const r2 = await p.predictBusyness(venue({ types: clubFourth }), WX, TS);
    assert.equal(r2.score, Math.round(tableValue('bar')));
  });
});

test('a place the table has no row for keeps today\'s answer: guessCategory\'s catch-all restaurant is not a category', async () => {
  // guessCategory answers 'restaurant' for any list it does not recognise and
  // for none. Served, every one of these would get the restaurant row as what
  // is typical for its kind of place, with a figure measured on none of them.
  const unnamed = [
    ['airport', 'point_of_interest', 'establishment'],
    ['lodging', 'point_of_interest', 'establishment'],
    ['car_repair', 'point_of_interest', 'establishment'],
    ['hospital', 'health', 'point_of_interest'],
    ['stadium', 'sports_complex', 'arena'],
    // 'food' is on supermarkets; it names no restaurant.
    ['supermarket', 'grocery_store', 'food'],
    // A restaurant fourth is past the three types the table was measured on.
    ['hotel', 'lodging', 'point_of_interest', 'restaurant'],
    // guessCategory names none of these either, so the study scored this bar
    // on the restaurant row; it keeps the rule engine now.
    ['bar_and_grill', 'gastropub', 'sports_bar'],
    // No types, or types that are not a list, name nothing.
    [], 'bar', null, undefined,
  ];
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    for (const types of unnamed) {
      const v = venue({ types });
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS), JSON.stringify(types));
    }
    assert.equal(db.presence().length, 0, 'every one refused before the probe');
    // A restaurant its types name keeps the row, with or without the plain type.
    for (const types of [['restaurant', 'food', 'point_of_interest'], ['sushi_restaurant', 'point_of_interest', 'establishment']]) {
      const r = await p.predictBusyness(venue({ types }), WX, TS);
      assert.equal(r.predictionMethod, METHOD, JSON.stringify(types));
      assert.equal(r.score, Math.round(tableValue('restaurant')), JSON.stringify(types));
    }
    // The rule on its own: a named category, or null.
    const { noCurveFallbackCategory } = p._internals;
    assert.equal(noCurveFallbackCategory(['night_club', 'bar']), 'nightclub');
    assert.equal(noCurveFallbackCategory(['amusement_park', 'park']), 'entertainment');
    assert.equal(noCurveFallbackCategory(['fast_food_restaurant']), 'fast_food');
    assert.equal(noCurveFallbackCategory(['steak_house', 'american_restaurant']), 'restaurant');
    assert.equal(noCurveFallbackCategory(['airport']), null);
    assert.equal(noCurveFallbackCategory(['food', 'point_of_interest']), null);
    assert.equal(noCurveFallbackCategory([]), null);
  });
});

test('the gate is 200 reviews, read off user_ratings_total or review_count, and a count nobody gave is not 200', async () => {
  const cases = [
    [{ user_ratings_total: 199 }, false],
    [{ user_ratings_total: 200 }, true],
    [{ user_ratings_total: 1e6 }, true],
    [{ user_ratings_total: undefined, review_count: 300 }, true],
    [{ user_ratings_total: null, review_count: 150 }, false],
    [{ user_ratings_total: '450' }, true],
    [{ user_ratings_total: 'many' }, false],
    [{ user_ratings_total: undefined }, false],
    [{ user_ratings_total: null }, false],
    [{ user_ratings_total: NaN }, false],
    [{ user_ratings_total: [900] }, false],
  ];
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    for (const [over, served] of cases) {
      const v = venue(over);
      const before = db.presence().length;
      const r = await p.predictBusyness(v, WX, TS);
      const what = JSON.stringify(over);
      if (served) {
        assert.equal(r.predictionMethod, METHOD, what);
      } else {
        assert.deepStrictEqual(r, todaysAnswer(v, WX, TS), `${what}: today's answer`);
        assert.equal(db.presence().length, before, `${what}: refused before any query`);
      }
    }
  });
});

test('a venue with any curve row keeps today\'s answer, even where its own curve is zero at this hour', async () => {
  const closedTonight = venue();
  const quietHere = venue();
  const db = scriptedDb({
    curves: {
      // A curve that has rows, none near Friday 9 PM: the slot lookup finds
      // nothing, and only the presence probe can tell this from no curve.
      [closedTonight.place_id]: { '1_12': 40, '1_13': 55, '2_12': 38 },
      // A curve whose own value around this hour is zero.
      [quietHere.place_id]: { [`${DOW}_${HOUR - 1}`]: 0, [`${DOW}_${HOUR}`]: 0, [`${DOW}_${HOUR + 1}`]: 0, '1_12': 40 },
    },
  });
  await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
    for (const v of [closedTonight, quietHere]) {
      const r = await p.predictBusyness(v, WX, TS);
      assert.deepStrictEqual(r, todaysAnswer(v, WX, TS), v.place_id);
    }
    // No rows near this hour: only the probe could tell, and it asked.
    assert.ok(db.presence().some((s) => s.params[0] === closedTonight.place_id));
    // Zero rows at this hour: the slot lookup read them, which answered the
    // question, so nothing was probed.
    assert.ok(!db.presence().some((s) => s.params[0] === quietHere.place_id));
    // And the strip of the venue whose curve is zero tonight is today's too.
    for (const h of await p.predictHourlyForecast(quietHere, WX, HOUR, 1, TS)) {
      assert.equal(h.predictionMethod, 'rule_engine_no_baseline', h.hour);
    }
  });
});

test('only the corpus gap: a refused or failed lookup, a popular_times payload or no usable place id keeps today\'s answer and sends no probe', async () => {
  // A refused lookup. A user id that is not an id is refused by the budget,
  // and the slot's zero is then the budget's, not the corpus's.
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    const v = venue();
    const r = await p.predictBusyness(v, WX, TS, { userId: 'not-an-account' });
    assert.deepStrictEqual(r, todaysAnswer(v, WX, TS, 'rule_engine_baseline_refused'));
    assert.equal(db.presence().length, 0);
  });
  // A lookup that threw.
  await withPredictor({
    db: scriptedDb({ fail: /FROM ml_venue_baselines WHERE google_place_id = \$1 AND \(/ }),
    env: { [SWITCH]: ON },
  }, async (p, db) => {
    const v = venue();
    const errors = [];
    const real = console.error;
    console.error = (...a) => { errors.push(a.join(' ')); };
    let r;
    try { r = await p.predictBusyness(v, WX, TS); } finally { console.error = real; }
    assert.deepStrictEqual(r, todaysAnswer(v, WX, TS, 'rule_engine_baseline_error'));
    assert.equal(db.presence().length, 0);
    assert.ok(errors.some((e) => /Baseline lookup failed/.test(e)));
  });
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    // The venue's own popular_times said zero at this hour: its own pattern.
    const zero = Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(0) }));
    const own = venue({ popular_times: zero });
    assert.deepStrictEqual(await p.predictBusyness(own, WX, TS), todaysAnswer(own, WX, TS));
    // No place id, or one that cannot be a Google place id: nothing can say
    // the venue has no curve, so nothing is served as if it had none.
    for (const placeId of [null, undefined, '', 'x', 'has spaces in it']) {
      const v = venue({ place_id: placeId });
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS), String(placeId));
    }
    assert.equal(db.presence().length, 0, 'none of those reached the probe');
  });
});

test('an unknown category key or a value that is not a finite number keeps today\'s answer', async () => {
  const key = `bar_${DOW}_${HOUR}`;
  const edits = [
    ['the key removed', (t) => { const c = { ...t }; delete c[key]; return c; }],
    ['null', (t) => ({ ...t, [key]: null })],
    ['a word', (t) => ({ ...t, [key]: 'busy' })],
    ['"NaN"', (t) => ({ ...t, [key]: 'NaN' })],
    ['an object', (t) => ({ ...t, [key]: { v: 60 } })],
    ['true', (t) => ({ ...t, [key]: true })],
    ['no table at all', () => undefined],
  ];
  for (const [what, edit] of edits) {
    await withPredictor({
      env: { [SWITCH]: ON },
      mutateMeta: (m) => ({ ...m, category_baselines: edit(m.category_baselines) }),
    }, async (p, db) => {
      const v = venue();
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS), what);
      assert.equal(db.presence().length, 0, `${what}: refused before the probe`);
    });
  }
});

test('another artifact\'s table has not been measured, so another version keeps today\'s answer', async () => {
  assert.equal(META.model_version, '3.0.0-starling', 'the shipped artifact is the one the table was measured on');
  // The artifacts before it too: 2.8.0-starling's and v2.6.0-starling's tables
  // were measured, but neither is the table this artifact carries.
  for (const version of ['2.9.0-candidate', '2.8.0-starling', '3.0.0', '2.6.0-starling', '', undefined]) {
    await withPredictor({
      env: { [SWITCH]: ON },
      mutateMeta: (m) => ({ ...m, model_version: version }),
    }, async (p, db) => {
      const v = venue();
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS), String(version));
      assert.equal(db.presence().length, 0);
    });
  }
});

// ---------------------------------------------------------------------------
// 3. The presence probe.
// ---------------------------------------------------------------------------

test('the presence probe: a no is trusted for a few minutes and a yes a day, and a refusal or a failure is not remembered', async () => {
  const curved = placeIdFor('C');
  const bare = placeIdFor('B');
  const db = scriptedDb({ curves: { [curved]: { '5_21': 60 } } });
  await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    const realNow = Date.now;
    let shift = 0;
    Date.now = () => realNow() + shift;
    try {
      assert.equal(await I.venueHasCurve(bare), false);
      assert.equal(await I.venueHasCurve(curved), true);
      assert.equal(db.presence().length, 2);
      // Inside the recheck window both are answered from memory.
      shift = I.CURVE_ABSENT_RECHECK_MS - 1000;
      assert.equal(await I.venueHasCurve(bare), false);
      assert.equal(await I.venueHasCurve(curved), true);
      assert.equal(db.presence().length, 2);
      // Past it the no is asked again, and the yes is not.
      shift = I.CURVE_ABSENT_RECHECK_MS + 1000;
      assert.equal(await I.venueHasCurve(bare), false);
      assert.equal(await I.venueHasCurve(curved), true);
      assert.deepStrictEqual(db.presence().slice(2).map((s) => s.params[0]), [bare]);
      // Past the day the yes is asked again.
      shift = I.BASELINE_CACHE_TTL + 1000;
      assert.equal(await I.venueHasCurve(curved), true);
      assert.equal(db.presence().slice(-1)[0].params[0], curved);
    } finally {
      Date.now = realNow;
    }
    // A few minutes: long enough that a venue looked at again and again is
    // probed a handful of times an hour, short enough that a no from before
    // the collector reached the venue does not stand for long.
    assert.ok(I.CURVE_ABSENT_RECHECK_MS >= 60 * 1000 && I.CURVE_ABSENT_RECHECK_MS <= 10 * 60 * 1000);
    assert.ok(I.CURVE_ABSENT_RECHECK_MS < I.BASELINE_CACHE_TTL);
    // A refused caller neither asks nor teaches the cache anything.
    const size = I.curvePresenceCacheSize();
    const sent = db.presence().length;
    assert.equal(await I.venueHasCurve(placeIdFor('R'), 'not-an-account'), null);
    assert.equal(await I.venueHasCurve('not a place id'), null);
    assert.equal(await I.venueHasCurve(null), null);
    assert.equal(db.presence().length, sent);
    assert.equal(I.curvePresenceCacheSize(), size);
  });
  // A probe that throws answers unknown, and the next caller asks again.
  const failing = scriptedDb({ fail: /^SELECT 1 FROM ml_venue_baselines/ });
  await withPredictor({ db: failing, env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    const id = placeIdFor('F');
    const real = console.error;
    console.error = () => {};
    try {
      assert.equal(await I.venueHasCurve(id), null);
      assert.equal(await I.venueHasCurve(id), null);
      // Unknown is not "no curve": the venue keeps today's answer.
      const v = venue({ place_id: placeIdFor('F') });
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS));
    } finally {
      console.error = real;
    }
    assert.equal(failing.presence().filter((s) => s.params[0] === id).length, 2, 'a failure is never cached');
    assert.equal(I.curvePresenceCacheSize(), 0);
  });
});

test('a strip that has just read the venue\'s rows is not overruled by a cached no from before they existed', async () => {
  // 13:30, a card: no rows, so the probe says no and the no is held an hour.
  // 14:05, the collector writes the venue's rows. 14:20, a card again, with
  // its strip: the whole-curve read primes every slot the curve has, and the
  // hours the curve says zero still take the no-baseline exit. They must keep
  // the rule engine, not get the category's level beside the venue's own bars.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const I = p._internals;
    const realNow = Date.now;
    let shift = 0;
    Date.now = () => realNow() + shift;
    try {
      assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD, 'no rows yet');
      assert.equal(db.presence().length, 1);
      // Busy until 9 PM, then closed by the venue's own curve.
      curves[v.place_id] = {
        [`${DOW}_18`]: 40, [`${DOW}_19`]: 55, [`${DOW}_20`]: 60, [`${DOW}_21`]: 0, [`${DOW}_22`]: 0, [`${DOW}_23`]: 0,
      };
      shift = 50 * 60 * 1000; // inside the hour the no is held
      const strip = await p.predictHourlyForecast(v, WX, 18, 6, TS);
      const byHour = Object.fromEntries(strip.map((h) => [h.hour, h.predictionMethod]));
      for (const [hour, method] of Object.entries(byHour)) {
        assert.notEqual(method, METHOD, `${hour}: the venue has a curve now`);
      }
      assert.equal(byHour['6 PM'], 'ml', 'its own curve, where it has one');
      // 10 and 11 PM blend to zero on the venue's own curve: today's answer.
      assert.equal(byHour['10 PM'], 'rule_engine_no_baseline');
      assert.equal(byHour['11 PM'], 'rule_engine_no_baseline');
      // The read answered the question, so nothing was probed for it.
      assert.equal(db.presence().length, 1);
      assert.equal(await I.venueHasCurve(v.place_id), true);
      assert.equal(db.presence().length, 1);
    } finally {
      Date.now = realNow;
    }
  });
  // With the switch off the read writes nothing: the map is the fallback's.
  await withPredictor({ db: scriptedDb({ curves: { [v.place_id]: { [`${DOW}_20`]: 60 } } }) }, async (p) => {
    await p.predictHourlyForecast(v, WX, 18, 6, TS);
    assert.equal(p._internals.curvePresenceCacheSize(), 0);
  });
});

test('a probe is charged to the account like the slot lookup it follows', async () => {
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    I.__resetVenueLookupCaches();
    const uid = 424242;
    const before = I.venueLookupBudgetRemaining(uid);
    const v = venue();
    const r = await p.predictBusyness(v, WX, TS, { userId: uid });
    assert.equal(r.predictionMethod, METHOD);
    // The slot lookup, the feedback lookup and the probe: three lookups.
    assert.equal(before.hourly - I.venueLookupBudgetRemaining(uid).hourly, 3);
    // A cache hit costs nothing.
    await p.predictBusyness(v, WX, TS, { userId: uid });
    assert.equal(before.hourly - I.venueLookupBudgetRemaining(uid).hourly, 3);
  });
});

// ---------------------------------------------------------------------------
// 3b. A no that went stale, and one response, one answer.
//
// The table may only stand on a no that nothing newer contradicts. Once any
// read in this process has seen the venue's rows, no response serves the
// table for it, and inside one response the headline and the strip agree on
// whether the venue has a curve.
// ---------------------------------------------------------------------------

// Date.now, shifted by clock.shift for the length of fn.
async function shiftedClock(fn) {
  const realNow = Date.now;
  const clock = { shift: 0 };
  Date.now = () => realNow() + clock.shift;
  try {
    return await fn(clock);
  } finally {
    Date.now = realNow;
  }
}

test('a presence probe never puts its no over an answer that landed after it was sent', async () => {
  // A headline's probe is sent while the venue has no rows and is slow to
  // come back. Meanwhile the collector writes the rows and a strip reads
  // them, which says yes. The probe then lands with the no it saw. Written
  // last, that no stood for the whole window, and every hour whose slot was
  // still a zero took the category's level over a venue with a curve.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves, holdPresence: true });
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const I = p._internals;
    const headline = p.predictBusyness(v, WX, TS);
    // The probe is held, so the headline cannot answer before it is sent. One
    // that answers anyway sent none, and waiting for it would wait forever:
    // that is what a retrained artifact did (its own table is not measured,
    // so the fallback is off for its version), and the suite hung here at the
    // 2026-11-05 rehearsal instead of failing.
    const first = await Promise.race([
      db.presenceSent().then(() => 'probe sent'),
      headline.then(() => 'answered first', () => 'answered first'),
    ]);
    assert.equal(first, 'probe sent', 'the headline answered without a presence probe, so the fallback did not run');
    curves[v.place_id] = allSlots(50);
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 3, TS);
    for (const h of strip) assert.equal(h.predictionMethod, 'ml', `${h.hour}: the strip read the rows`);
    db.releasePresence();
    const r = await headline;
    assert.notEqual(r.predictionMethod, METHOD, 'the probe\'s no is older than the strip\'s yes');
    // Its own slot lookup ran before the rows existed, so the rule engine
    // answers it, exactly as before the fallback existed.
    assert.equal(r.predictionMethod, 'rule_engine_no_baseline');
    // The yes stands, and is answered from memory.
    assert.equal(await I.venueHasCurve(v.place_id), true);
    assert.equal(db.presence().length, 1);
  });
});

test('a remembered curve with rows says the venue has a curve, as the read that fetched it did', async () => {
  // A strip remembers a venue's rows for ten minutes and replays them instead
  // of reading again. The replay is the same evidence as the read: rows, so a
  // curve. Here the rows were read while the switch was off, so that read
  // answered nothing, and the no from before the collector reached the venue
  // is still held when the switch is back on.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const I = p._internals;
    process.env[SWITCH] = ON;
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD, 'no rows yet: the probe says no');
    assert.equal(db.presence().length, 1);
    // Busy until 9 PM, then closed by the venue's own curve.
    curves[v.place_id] = {
      [`${DOW}_18`]: 40, [`${DOW}_19`]: 55, [`${DOW}_20`]: 60, [`${DOW}_21`]: 0, [`${DOW}_22`]: 0, [`${DOW}_23`]: 0,
    };
    delete process.env[SWITCH];
    await p.predictHourlyForecast(v, WX, 18, 6, TS);
    assert.equal(db.curveReads(), 1);
    process.env[SWITCH] = ON;
    const strip = await p.predictHourlyForecast(v, WX, 18, 6, TS);
    assert.equal(db.curveReads(), 1, 'the remembered rows were replayed, not read again');
    const byHour = Object.fromEntries(strip.map((h) => [h.hour, h.predictionMethod]));
    for (const [hour, method] of Object.entries(byHour)) assert.notEqual(method, METHOD, `${hour}: the venue has a curve`);
    assert.equal(byHour['10 PM'], 'rule_engine_no_baseline');
    assert.equal(byHour['11 PM'], 'rule_engine_no_baseline');
    assert.equal(db.presence().length, 1, 'the replay answered it, so nothing was probed');
    assert.equal(await I.venueHasCurve(v.place_id), true);
  });
});

test('an empty remembered curve is not a fresh no: past the recheck window the gate asks again', async () => {
  // A strip reads a venue with no rows: that read's no is noted, and the empty
  // curve is remembered for ten minutes. The collector then writes the
  // venue's first rows. Replaying the remembered empty curve says nothing new,
  // so it must not make the old no look fresh: past the recheck window the
  // gate asks again, and the venue keeps the rule engine.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    assert.equal(typeof I.CURVE_ABSENT_RECHECK_MS, 'number');
    await shiftedClock(async (clock) => {
      for (const h of await p.predictHourlyForecast(v, WX, 18, 4, TS)) assert.equal(h.predictionMethod, METHOD, h.hour);
      assert.equal(db.curveReads(), 1);
      assert.equal(db.presence().length, 0, 'the read answered the question');
      // Rows away from these hours: their slots stay cached zeros and the
      // remembered curve is empty, so only a fresh presence answer can tell.
      curves[v.place_id] = { '1_12': 40, '1_13': 55 };
      clock.shift = I.CURVE_ABSENT_RECHECK_MS - 1000;
      for (const h of await p.predictHourlyForecast(v, WX, 18, 4, TS)) assert.equal(h.predictionMethod, METHOD, h.hour);
      assert.equal(db.presence().length, 0, 'inside the window the no stands, from memory');
      clock.shift = I.CURVE_ABSENT_RECHECK_MS + 1000;
      assert.ok(clock.shift < I.CURVE_CACHE_TTL, 'the empty curve is still remembered');
      const later = await p.predictHourlyForecast(v, WX, 18, 4, TS);
      assert.equal(db.curveReads(), 1, 'the remembered empty curve was replayed, not read again');
      for (const h of later) assert.equal(h.predictionMethod, 'rule_engine_no_baseline', h.hour);
      assert.equal(db.presence().length, 1, 'one probe, and then its yes is held');
    });
  });
});

test('a no older than the recheck window is asked again where the table would be served, and charged like the lookups beside it', async () => {
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    I.__resetVenueLookupCaches();
    assert.equal(typeof I.CURVE_ABSENT_RECHECK_MS, 'number');
    const uid = 434343;
    const start = I.venueLookupBudgetRemaining(uid).hourly;
    const spent = () => start - I.venueLookupBudgetRemaining(uid).hourly;
    await shiftedClock(async (clock) => {
      assert.equal((await p.predictBusyness(v, WX, TS, { userId: uid })).predictionMethod, METHOD);
      assert.equal(db.presence().length, 1);
      assert.equal(spent(), 3, 'the slot lookup, the feedback lookup and the probe');
      // The collector writes rows away from this hour: the slot stays a
      // cached zero, and only the presence answer can tell.
      curves[v.place_id] = { '1_12': 40 };
      clock.shift = I.CURVE_ABSENT_RECHECK_MS - 1000;
      assert.equal((await p.predictBusyness(v, WX, TS, { userId: uid })).predictionMethod, METHOD);
      assert.equal(db.presence().length, 1);
      assert.equal(spent(), 3, 'answered from memory, free');
      clock.shift = I.CURVE_ABSENT_RECHECK_MS + 1000;
      const r = await p.predictBusyness(v, WX, TS, { userId: uid });
      assert.equal(r.predictionMethod, 'rule_engine_no_baseline', 'asked again, and the venue has a curve now');
      assert.equal(db.presence().length, 2);
      assert.equal(spent(), 4, 'one unit for the probe');
      // The yes is then held a day.
      clock.shift = 3 * I.CURVE_ABSENT_RECHECK_MS;
      assert.equal((await p.predictBusyness(v, WX, TS, { userId: uid })).predictionMethod, 'rule_engine_no_baseline');
      assert.equal(db.presence().length, 2);
    });
  });
  // A probe the account may not make answers unknown, and unknown is not a
  // no: past the window the venue keeps the rule engine rather than standing
  // on the old no.
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    const I = p._internals;
    const w = venue();
    await shiftedClock(async (clock) => {
      assert.equal((await p.predictBusyness(w, WX, TS)).predictionMethod, METHOD);
      clock.shift = I.CURVE_ABSENT_RECHECK_MS + 1000;
      const refused = await p.predictBusyness(w, WX, TS, { userId: 'not-an-account' });
      assert.equal(refused.predictionMethod, 'rule_engine_no_baseline');
      assert.equal(db.presence().length, 1, 'refused, so nothing was sent');
    });
  });
});

test('the slot lookup that finds the venue\'s rows says the venue has a curve too', async () => {
  // A no is held from before the collector reached the venue. A headline for
  // another hour then reads that hour's three rows and finds the neighbours:
  // the venue has a curve, zero at this hour, and that read is newer than the
  // no. The table must not be put over it.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD, 'no rows: the probe says no');
    // Rows either side of 7 PM and none at 7 PM, so 7 PM blends to zero.
    curves[v.place_id] = { [`${DOW}_18`]: 40, [`${DOW}_20`]: 60 };
    const seven = new Date(TS);
    seven.setHours(19);
    const r = await p.predictBusyness(v, WX, seven);
    assert.equal(r.predictionMethod, 'rule_engine_no_baseline', 'zero at 7 PM on a curve it has');
    assert.equal(db.presence().length, 1, 'the slot lookup answered it, so nothing was probed');
    assert.equal(await I.venueHasCurve(v.place_id), true);
  });
});

test('a venue\'s rows counted when its owner saves the profile say it has a curve too', async () => {
  // routes/venueProfile.js counts a claimed venue's rows on every save
  // (services/venueCorpus.js checkCorpusMembership). That count is a read of
  // the same table, so it is the same yes.
  const CORPUS = require.resolve('../services/venueCorpus');
  const freshCorpus = () => {
    delete require.cache[CORPUS];
    return require(CORPUS);
  };
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  try {
    await withPredictor({ db, env: { [SWITCH]: ON } }, async (p) => {
      const corpus = freshCorpus();
      assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD, 'no rows: the probe says no');
      // Rows away from this hour, so only a presence answer can tell.
      curves[v.place_id] = { '1_12': 40, '1_13': 55 };
      assert.deepStrictEqual(await corpus.checkCorpusMembership(v.place_id), { status: 'baselines', baselineRows: 2 });
      assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, 'rule_engine_no_baseline');
      assert.equal(db.presence().length, 1, 'the count answered it, so nothing was probed');
    });
    // Switched off, the count keeps nothing, and a count of none says nothing.
    await withPredictor({ db: scriptedDb({ curves: { [v.place_id]: { '1_12': 40 } } }) }, async (p) => {
      const corpus = freshCorpus();
      assert.equal((await corpus.checkCorpusMembership(v.place_id)).status, 'baselines');
      assert.equal(p._internals.curvePresenceCacheSize(), 0);
    });
    await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
      const corpus = freshCorpus();
      assert.equal((await corpus.checkCorpusMembership(venue().place_id)).status, 'absent');
      assert.equal(p._internals.curvePresenceCacheSize(), 0);
    });
  } finally {
    delete require.cache[CORPUS];
  }
});

test('one response: a headline that came back the table before its strip read the curve is scored again, and counted once', async () => {
  const v = venue();
  const curves = {};
  // The strip's whole-curve read is slow, so the headline decides first, the
  // way the card and the venue dashboard start the two together.
  const db = scriptedDb({ curves, curveDelayMs: 25 });
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    // An earlier request, before the collector reached the venue: the probe's
    // no is held and this hour's slot is a cached zero.
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD);
    curves[v.place_id] = allSlots(50);
    const before = p.predictionCoverage();
    const [headline, strip] = await Promise.all([
      p.predictBusyness(v, WX, TS),
      p.predictHourlyForecast(v, WX, HOUR, 4, TS),
    ]);
    assert.equal(headline.predictionMethod, METHOD, 'the headline decided before the strip read the curve');
    assert.equal(strip[0].predictionMethod, 'ml');
    const agreed = await p.agreeWithStrip(headline, strip, v, WX, TS);
    assert.equal(agreed.predictionMethod, 'ml');
    assert.equal(agreed.score, strip[0].score, 'the dial and the Now bar are one number again');
    assert.equal(crowdEngine.describeServedArithmetic(agreed), strip[0].numberSource);
    const after = p.predictionCoverage();
    assert.equal(after.total - before.total, 1 + 4, 'one headline and four hours: the replaced answer is not counted');
    assert.equal(after.categoryCurve, before.categoryCurve);
    // A headline its strip agrees with comes back as it went in, with nothing read.
    const sent = db.sent.length;
    assert.strictEqual(await p.agreeWithStrip(agreed, strip, v, WX, TS), agreed);
    assert.equal(db.sent.length, sent);
  });
  // The table stays where the strip found no curve either: same object back.
  await withPredictor({ env: { [SWITCH]: ON } }, async (p, db) => {
    const w = venue();
    const headline = await p.predictBusyness(w, WX, TS);
    const strip = await p.predictHourlyForecast(w, WX, HOUR, 3, TS);
    for (const h of strip) assert.equal(h.predictionMethod, METHOD, h.hour);
    const sent = db.sent.length;
    assert.strictEqual(await p.agreeWithStrip(headline, strip, w, WX, TS), headline);
    assert.equal(db.sent.length, sent);
  });
});

// The collector writes `curve` for the venue right after its next whole-curve
// read comes back: after a strip's read and before the strip's first hour.
// That read still answers with what the table held when it was sent.
function landsAfterCurveRead(db, curves, placeId, curve) {
  const send = db.query;
  db.query = async (text, params = []) => {
    const answer = await send(text, params);
    if (!curves[placeId] && params[0] === placeId && CURVE_READ.test(String(text).replace(/\s+/g, ' ').trim())) {
      curves[placeId] = curve;
    }
    return answer;
  };
  return db;
}

const SLOT_READ = /FROM ml_venue_baselines WHERE google_place_id = \$1 AND \(/;

// ONE STRIP, ONE READ (2026-11-22). The strip's whole-curve read now answers
// every hour it shows, the hours it has no row for included
// (mlPredictor.fillUnmeasuredStripSlots), so a curve the collector writes
// after that read no longer reaches the strip's later hours through queries of
// their own: those queries were 24 sequential round trips on a cold card. The
// strip is one answer, the read's, and the rows are picked up by the next
// whole-curve read (CURVE_CACHE_TTL, ten minutes) or, sooner, once any read in
// this process has seen them, which is what agreeWithStrip repairs from.
test('one strip, one read: a curve that lands during a strip leaves every hour on the strip\'s own read, and once the rows are seen the repair scores every hour and the headline from them', async () => {
  const v = venue();
  const curves = {};
  const db = landsAfterCurveRead(scriptedDb({ curves }), curves, v.place_id, allSlots(50));
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    // An earlier request: the probe's no is held and this hour's slot is a
    // cached zero.
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD);
    const before = p.predictionCoverage();
    const headline = await p.predictBusyness(v, WX, TS);
    const sentBefore = db.sent.length;
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 4, TS);
    assert.equal(headline.predictionMethod, METHOD, 'setup: the headline decided before the rows');
    assert.ok(curves[v.place_id], 'setup: the rows landed after the strip\'s curve read');
    assert.deepEqual(strip.map((h) => h.predictionMethod), [METHOD, METHOD, METHOD, METHOD],
      'every hour stands on the read the strip made');
    assert.deepEqual(db.sent.slice(sentBefore).filter((s) => SLOT_READ.test(s.sql)), [],
      'no hour asked for its own slot after the whole-curve read');
    // That strip and its headline agree already: the same object back, nothing read.
    const quiet = db.sent.length;
    assert.strictEqual(await p.agreeWithStrip(headline, strip, v, WX, TS), headline);
    assert.equal(db.sent.length, quiet);
    // A read elsewhere in this process counts the rows (a profile save does;
    // services/venueCorpus.js), and the repair scores every hour of the array
    // the caller was handed from them.
    p.noteCurveRowsSeen(v.place_id);
    const agreed = await p.agreeWithStrip(headline, strip, v, WX, TS);
    for (const h of strip) assert.equal(h.predictionMethod, 'ml', h.hour);
    assert.deepEqual(Object.keys(strip[0]), Object.keys(strip[1]), 'the hours written back have the keys of the hours beside them');
    assert.equal(agreed.predictionMethod, 'ml');
    assert.equal(agreed.score, strip[0].score, 'the dial and the Now bar are one number');
    assert.equal(crowdEngine.describeServedArithmetic(agreed), strip[0].numberSource);
    const after = p.predictionCoverage();
    assert.equal(after.total - before.total, 1 + 4, 'one headline and four hours: the replaced answers are not counted');
    assert.equal(after.categoryCurve, before.categoryCurve);
    // Agreed, it comes back as it went in, with nothing read.
    const settled = db.sent.length;
    assert.strictEqual(await p.agreeWithStrip(agreed, strip, v, WX, TS), agreed);
    assert.equal(db.sent.length, settled);
  });
});

test('one strip, one read: a venue with no curve costs the strip its whole-curve read and nothing more, and every hour gets the answer its own slot read would have', async () => {
  const v = venue();
  // Switch off, the production configuration: the read and the cache, nothing else.
  await withPredictor({ env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p, db) => {
    const I = p._internals;
    const sentBefore = db.sent.length;
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 24, TS);
    const sent = db.sent.slice(sentBefore);
    assert.equal(strip.length, 24);
    assert.equal(sent.filter((s) => CURVE_READ.test(s.sql)).length, 1, 'one whole-curve read');
    assert.deepEqual(sent.filter((s) => SLOT_READ.test(s.sql)), [], 'and no slot reads: they were 24 before');
    for (const h of strip) assert.equal(h.predictionMethod, 'rule_engine_no_baseline', h.hour);
    // Each slot holds exactly what getBaseline caches for a slot with no row.
    const entry = I.baselineCacheEntry(v.place_id, DOW, HOUR);
    assert.equal(entry.data, 0);
    assert.equal(entry.meta, null);
    // And the headline for that hour is answered from it: no query.
    const quiet = db.sent.length;
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, 'rule_engine_no_baseline');
    assert.equal(db.sent.filter((s, i) => i >= quiet && SLOT_READ.test(s.sql)).length, 0);
  });
});

// The hour `h` of TS's day (h past 23 runs into the next day).
const tsAt = (h) => { const d = new Date(TS); d.setHours(h); return d; };

test('one strip, one read: on a full cache the fill never writes a zero over a later hour\'s real baseline that its own writes evicted', async () => {
  // Review of bb5bb9b7 (2026-11-22): deciding each slot as it wrote, the fill's
  // first writes evicted the oldest cache entry, which was a later hour of the
  // same strip holding a real baseline, and when the loop reached that hour it
  // wrote a zero there. Every slot is decided first now, so an evicted hour is
  // a plain miss and its own query answers it.
  const v = venue();
  const curves = { [v.place_id]: allSlots(70) };
  // The whole-curve read answers from a snapshot taken before the rows landed
  // (empty), while a slot read sees them: the one way a fresh read can lack a
  // slot the cache already holds a real answer for.
  const db = scriptedDb({ curves });
  const send = db.query;
  db.query = async (text, params = []) => {
    if (params[0] === v.place_id && CURVE_READ.test(String(text).replace(/\s+/g, ' ').trim())) {
      db.sent.push({ sql: String(text).replace(/\s+/g, ' ').trim(), params });
      return { rows: [] };
    }
    return send(text, params);
  };
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const I = p._internals;
    // The 11 PM headline reads its slot first and holds 70.
    assert.equal((await p.predictBusyness(v, WX, tsAt(23))).predictionMethod, 'ml', 'setup');
    assert.equal(I.baselineCacheEntry(v.place_id, DOW, 23).data, 70, 'setup');
    // Other venues fill the cache until that 11 PM entry is the oldest one left.
    let k = 0;
    while (I.baselineCacheSize() < 2000) p.primeBaselineCache(`ChIJfiller${String(++k).padStart(6, '0')}`, [{ day_of_week: 0, hour: 0, baseline: 10 }]);
    assert.equal(I.baselineCacheEntry(v.place_id, DOW, 23).data, 70, 'setup: the 11 PM baseline is still held');
    // The strip's own read comes back empty, so 9, 10 and 12 are filled.
    const sentBefore = db.sent.length;
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 4, TS);
    assert.equal(strip[2].hour, '11 PM');
    assert.equal(strip[2].predictionMethod, 'ml', 'the 11 PM hour is scored from its real baseline, not a written zero');
    assert.equal(I.baselineCacheEntry(v.place_id, DOW, 23).data, 70);
    const slotReads = db.sent.slice(sentBefore).filter((s) => SLOT_READ.test(s.sql)).map((s) => s.params.slice(0, 3));
    assert.deepEqual(slotReads, [[v.place_id, DOW, 23]], 'the evicted hour asked its own slot, and only it did');
  });
});

test('one strip, one read: a remembered empty read that a later slot read contradicts is dropped, so the next strip reads again and finds the rows (switch off, as in production)', async () => {
  // Review of bb5bb9b7: the next strip replayed the remembered empty read and
  // filled zeros beside the one hour that had read the rows.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    await p.predictHourlyForecast(v, WX, 12, 2, TS);
    curves[v.place_id] = allSlots(50);
    assert.equal((await p.predictBusyness(v, WX, tsAt(15))).predictionMethod, 'ml', 'setup: 3 PM read its slot and found the rows');
    const strip = await p.predictHourlyForecast(v, WX, 14, 4, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml', 'ml', 'ml']);
  });
});

test('one strip, one read: a remembered PARTIAL read that a later slot read contradicts is dropped too, with the switch off and on', async () => {
  for (const env of [{ CROWD_SERVE_MODE: 'curve_offset' }, { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' }]) {
    const v = venue();
    const evening = {};
    for (let h = 18; h < 24; h++) evening[`${DOW}_${h}`] = 60;
    const curves = { [v.place_id]: { ...evening } };
    const db = scriptedDb({ curves });
    await withPredictor({ db, env }, async (p) => {
      await p.predictHourlyForecast(v, WX, 18, 2, TS);
      for (let h = 12; h < 18; h++) curves[v.place_id][`${DOW}_${h}`] = 50;
      assert.equal((await p.predictBusyness(v, WX, tsAt(15))).predictionMethod, 'ml', 'setup');
      const strip = await p.predictHourlyForecast(v, WX, 14, 4, TS);
      assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml', 'ml', 'ml'], JSON.stringify(env));
    });
  }
});

test('one strip, one read: a whole-curve read still in flight when another read finds rows is never filled from, so its strip reads the rows hour by hour', async () => {
  // Round 2 of the review: the read was sent before the rows landed, a slot
  // read found them while it was out, and then it landed and was remembered.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  let curveSent;
  const sentSignal = new Promise((resolve) => { curveSent = resolve; });
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const send = db.query;
  db.query = async (text, params = []) => {
    if (params[0] === v.place_id && CURVE_READ.test(String(text).replace(/\s+/g, ' ').trim())) {
      // Answered with what the table held when it was sent, held until released.
      const answer = send(text, params);
      curveSent();
      await released;
      return answer;
    }
    return send(text, params);
  };
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const pending = p.predictHourlyForecast(v, WX, 12, 2, TS);
    await sentSignal;
    curves[v.place_id] = allSlots(50);
    assert.equal((await p.predictBusyness(v, WX, tsAt(15))).predictionMethod, 'ml', 'setup: 3 PM read the rows while the curve read was out');
    // Round 3: fifty other venues' whole-curve reads finish while it is still
    // out, which once evicted its mark from a bounded map.
    for (let i = 0; i < 60; i++) {
      const id = `ChIJnocurveBUSY${String(i).padStart(6, '0')}`;
      curves[id] = { [`${DOW}_12`]: 30 };
      await p.venueCurveRows(id);
    }
    release();
    const strip = await pending;
    assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml']);
  });
});

test('one strip, one read: the fill\'s thirty seconds run from when the read was sent, so a slow read cannot stretch them', async () => {
  // Round 4 of the review: an empty snapshot took 10 s to come back, the rows
  // landed while it was out, and a strip 35 s after it was sent still filled
  // zeros because its completion was only 25 s old.
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  let curveSent;
  const sentSignal = new Promise((resolve) => { curveSent = resolve; });
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const send = db.query;
  let held = false;
  db.query = async (text, params = []) => {
    if (!held && params[0] === v.place_id && CURVE_READ.test(String(text).replace(/\s+/g, ' ').trim())) {
      held = true;
      const answer = send(text, params);
      curveSent();
      await released;
      return answer;
    }
    return send(text, params);
  };
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    try {
      const first = p.predictHourlyForecast(v, WX, 12, 2, TS);
      await sentSignal;
      offset = 10 * 1000;
      curves[v.place_id] = allSlots(50);
      release();
      await first;
      offset = 35 * 1000;
      const strip = await p.predictHourlyForecast(v, WX, 14, 2, TS);
      assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml']);
    } finally {
      Date.now = realNow;
    }
  });
});

test('one strip, one read: rows the self-baseline read sees contradict a remembered partial read too', async () => {
  const v = venue();
  const evening = {};
  for (let h = 18; h < 24; h++) evening[`${DOW}_${h}`] = 60;
  const curves = { [v.place_id]: { ...evening } };
  const db = scriptedDb({ curves });
  const send = db.query;
  db.query = async (text, params = []) => {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    if (params[0] === v.place_id && /JOIN ml_venue_baselines b ON b\.google_place_id = v\.google_place_id WHERE v\.google_place_id = \$1/.test(sql)) {
      db.sent.push({ sql, params });
      return { rows: Object.entries(curves[v.place_id]).map(([k, b]) => {
        const [dow, hour] = k.split('_').map(Number);
        return { lat: v.location.latitude, lng: v.location.longitude, dow, hour, baseline: String(b) };
      }) };
    }
    return send(text, params);
  };
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const I = p._internals;
    await p.predictHourlyForecast(v, WX, 18, 2, TS);
    for (let h = 12; h < 18; h++) curves[v.place_id][`${DOW}_${h}`] = 50;
    I.__resetNeighborCaches();
    assert.ok(await I.getSelfBaselines(v.place_id), 'setup: the self read saw the afternoon rows');
    const strip = await p.predictHourlyForecast(v, WX, 14, 4, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml', 'ml', 'ml']);
  });
});

test('one strip, one read: from a fresh read the fill gives every hour exactly what the per-slot path gives it, on a partial curve over midnight', async () => {
  // Rows at some hours and not others, neighbours with rows around empty
  // hours, and a strip that runs into the next weekday. The per-slot path is
  // the same strip once its remembered read is older than the fill trusts
  // (FILL_READ_MAX_AGE_MS), so every unheld hour asks its own slot.
  const tomorrow = (DOW + 1) % 7;
  const curveOf = () => ({ [`${DOW}_18`]: 40, [`${DOW}_20`]: 60, [`${DOW}_21`]: 70, [`${DOW}_23`]: 30, [`${tomorrow}_1`]: 25 });
  for (const env of [{ CROWD_SERVE_MODE: 'curve_offset' }, { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' }]) {
    const run = async (perSlot) => {
      const v = { ...venue(), place_id: `ChIJnocurveEQUIV${perSlot ? 'S' : 'F'}${JSON.stringify(env).length}` };
      const db = scriptedDb({ curves: { [v.place_id]: curveOf() } });
      return withPredictor({ db, env }, async (p) => {
        const I = p._internals;
        const realNow = Date.now;
        try {
          if (perSlot) {
            // A one-hour strip at a measured hour remembers the read and fills nothing.
            await p.predictHourlyForecast(v, WX, 20, 1, TS);
            Date.now = () => realNow() + 31 * 1000;
          }
          const sentBefore = db.sent.length;
          const strip = await p.predictHourlyForecast(v, WX, 17, 12, TS);
          const out = strip.map((h) => ({ hour: h.hour, m: h.predictionMethod, s: h.score, b: h.baselineScore, src: h.numberSource }));
          const entries = [];
          for (let i = 0; i < 12; i++) {
            const t = tsAt(17 + i);
            const e = I.baselineCacheEntry(v.place_id, t.getDay(), t.getHours());
            // asOf is the row's updated_at, which this test's database stamps
            // at each query; everything else in the provenance must match.
            const meta = e && e.meta ? (({ asOf, ...rest }) => rest)(e.meta) : (e ? e.meta : undefined);
            entries.push(e ? { data: e.data, meta } : null, I.baselineMissFor(v.place_id, t.getDay(), t.getHours()));
          }
          const slotReads = db.sent.slice(sentBefore).filter((s) => SLOT_READ.test(s.sql)).length;
          return { out, entries, slotReads };
        } finally {
          Date.now = realNow;
        }
      });
    };
    const fill = await run(false);
    const perSlot = await run(true);
    assert.deepEqual(fill.out, perSlot.out, JSON.stringify(env));
    assert.deepEqual(fill.entries, perSlot.entries, JSON.stringify(env));
    assert.equal(fill.slotReads, 0, 'the fill path reads no slots');
    assert.ok(perSlot.slotReads > 0, 'setup: the per-slot path did read slots');
  }
});

test('one strip: a headline scored after the rows are seen, on the slot the strip answered, is scored again with every hour, so the dial and that bar read one slot', async () => {
  // The strip first, on its own read, then a read elsewhere sees the rows, and
  // the headline after that reads the strip's cached miss under the yes, so it
  // comes back as the rule engine rather than the table.
  const v = venue();
  const curves = {};
  const db = landsAfterCurveRead(scriptedDb({ curves }), curves, v.place_id, allSlots(50));
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    assert.equal((await p.predictBusyness(v, WX, TS)).predictionMethod, METHOD);
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 3, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), [METHOD, METHOD, METHOD], 'setup: one read, one answer');
    p.noteCurveRowsSeen(v.place_id);
    const headline = await p.predictBusyness(v, WX, TS);
    assert.equal(headline.predictionMethod, 'rule_engine_no_baseline', 'setup: the same miss, read after the yes');
    const before = p.predictionCoverage();
    const agreed = await p.agreeWithStrip(headline, strip, v, WX, TS);
    for (const h of strip) assert.notEqual(h.predictionMethod, METHOD, h.hour);
    assert.equal(agreed.predictionMethod, 'ml');
    assert.equal(agreed.score, strip[0].score);
    const after = p.predictionCoverage();
    assert.equal(after.total, before.total, 'both replaced answers are taken back out');
    assert.equal(after.byMethod.rule_engine_no_baseline || 0, (before.byMethod.rule_engine_no_baseline || 0) - 1);
  });
});

test('one strip: once any read has seen the venue\'s rows, every hour the table answered is scored again from them', async () => {
  const v = venue();
  const curves = {};
  const db = scriptedDb({ curves });
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset' } }, async (p) => {
    const headline = await p.predictBusyness(v, WX, TS);
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 3, TS);
    for (const h of strip) assert.equal(h.predictionMethod, METHOD, h.hour);
    // The collector reaches the venue and a read elsewhere in this process
    // counts its rows (a profile save does; services/venueCorpus.js). No hour
    // of this strip read them.
    curves[v.place_id] = allSlots(50);
    p.noteCurveRowsSeen(v.place_id);
    const agreed = await p.agreeWithStrip(headline, strip, v, WX, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml', 'ml']);
    assert.equal(agreed.predictionMethod, 'ml');
    assert.equal(agreed.score, strip[0].score);
  });
});

// The venue's row in ml_venue_recent_deviation as the nowcast reads it: no
// offset, and `readings` as its newest live readings ({ d, h, v }).
function withRecentReadings(db, placeId, readings) {
  const send = db.query;
  db.query = async (text, params = []) => {
    if (params[0] === placeId && /FROM ml_venue_recent_deviation WHERE google_place_id = \$1/.test(String(text).replace(/\s+/g, ' '))) {
      db.sent.push({ sql: String(text).replace(/\s+/g, ' ').trim(), params });
      return { rows: [{ offset_pct: null, n_readings: 0, updated_at: new Date(), recent_readings: readings, offset_readings: null }] };
    }
    return send(text, params);
  };
  return db;
}

// A whole-week curve as the rows primeBaselineCache takes.
const curveRowsOf = (curve) => Object.entries(curve).map(([k, baseline]) => {
  const [d, h] = k.split('_').map(Number);
  return { day_of_week: d, hour: h, baseline: String(baseline) };
});

test('one strip: an answer the agreement replaces takes back every count it added, so the coverage block counts each venue-hour once', async () => {
  // Three hours on the table; then the venue's curve is loaded and primed
  // before the headline, so the headline is already the curve's number, made
  // under curve_offset with an hour-old reading blended in. The agreement
  // scores the three hours again, and the headline with them because its own
  // hour was one of them. Each replaced answer has to take back what it
  // added: its method, its curve_offset answer and its nowcast lag bucket.
  const v = venue();
  const curves = {};
  const db = withRecentReadings(scriptedDb({ curves }), v.place_id, [{ d: '2026-09-04', h: HOUR - 1, v: 80 }]);
  await withPredictor({ db, env: { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset', CROWD_NOWCAST_ENABLED: 'true' } }, async (p) => {
    const strip = await p.predictHourlyForecast(v, WX, HOUR, 3, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), [METHOD, METHOD, METHOD], 'setup: no curve yet');
    curves[v.place_id] = allSlots(50);
    p.primeBaselineCache(v.place_id, curveRowsOf(curves[v.place_id]));
    const headline = await p.predictBusyness(v, WX, TS);
    assert.equal(headline.predictionMethod, 'ml', 'setup: the headline read the primed curve');
    assert.equal(headline.serveMode, 'curve_offset');
    assert.equal(headline.nowcast && headline.nowcast.bucket, 1, 'setup: an hour-old reading moved it');
    const agreed = await p.agreeWithStrip(headline, strip, v, WX, TS);
    assert.deepEqual(strip.map((h) => h.predictionMethod), ['ml', 'ml', 'ml']);
    assert.equal(agreed.predictionMethod, 'ml');
    assert.equal(agreed.score, strip[0].score);
    // Four venue-hours, three bars and the headline, every one the curve's
    // number with a reading 1, 2, 3 and 1 hours old in it. Since 2026-10-14
    // the curve_offset table weights a reading 2 or 3 hours old at zero, so
    // only the two hour-old readings moved a number and are counted; the
    // replaced headline must still take its own lag-1 count back.
    const c = p.predictionCoverage();
    assert.equal(c.total, 4);
    assert.equal(c.ml, 4);
    assert.equal(c.categoryCurve, 0);
    assert.deepEqual(c.byMethod, { ml: 4 });
    assert.equal(c.curveOffsetAnswers, 4, 'a replaced answer left its curve_offset count behind');
    assert.deepEqual(c.nowcastAnswersByLag, { 1: 2, 2: 0, 3: 0, 4: 0 }, 'a replaced answer left its nowcast count behind');
  });
});

test('switched off, the agreement step and every read leave nothing behind: the same headline, no statement, no presence answer', async () => {
  const v = venue();
  const db = scriptedDb({ curves: { [v.place_id]: { [`${DOW}_18`]: 40, [`${DOW}_20`]: 60 } } });
  await withPredictor({ db, env: { CROWD_SERVE_MODE: 'curve_offset', CROWD_NOWCAST_ENABLED: 'true' } }, async (p) => {
    const I = p._internals;
    const [headline, strip] = await Promise.all([
      p.predictBusyness(v, WX, TS),
      p.predictHourlyForecast(v, WX, 18, 6, TS),
    ]);
    const sent = db.sent.length;
    assert.strictEqual(await p.agreeWithStrip(headline, strip, v, WX, TS), headline);
    assert.equal(db.sent.length, sent, 'nothing read');
    // The slot lookup found rows, the strip read the curve, the strip below
    // replays it from memory, and a caller primes the cache the advisor's
    // way: none of it writes a presence answer while the switch is off.
    const seven = new Date(TS);
    seven.setHours(19);
    await p.predictBusyness(v, WX, seven);
    await p.predictHourlyForecast(v, WX, 18, 6, TS);
    p.primeBaselineCache(v.place_id, [{ day_of_week: DOW, hour: 12, baseline: '30' }]);
    assert.equal(I.curvePresenceCacheSize(), 0);
    assert.equal(db.presence().length, 0);
  });
});

// ---------------------------------------------------------------------------
// 4. The strip, the counter, the figure.
// ---------------------------------------------------------------------------

test('the strip carries the table\'s number hour by hour, names it, and ranks the hours on it', async () => {
  for (const env of [{ [SWITCH]: ON }, { [SWITCH]: ON, CROWD_SERVE_MODE: 'curve_offset', CROWD_NOWCAST_ENABLED: 'true' }]) {
    await withPredictor({ env }, async (p) => {
      assert.equal(p._internals.hourlyAttributionOn(), true);
      const v = venue();
      const strip = await p.predictHourlyForecast(v, WX, 18, 6, TS);
      assert.equal(strip.length, 6);
      strip.forEach((h, i) => {
        const value = Math.round(tableValue('bar', DOW, 18 + i));
        assert.equal(h.predictionMethod, METHOD, h.hour);
        assert.equal(h.score, value, h.hour);
        assert.equal(h.baselineScore, value, h.hour);
        assert.equal(h.numberSource, 'category_typical', h.hour);
        // A plain no on every hour, with the serving switches off too: the
        // fallback is a switch, and while it is on each hour says what made
        // it, which is what lets the venue dashboard's strip name a peak the
        // table made instead of captioning it as the crowd model's.
        assert.equal(h.liveReadings, false, `${h.hour}: no live reading reached it`);
      });
      // Every hour has the table's value as its ordering axis, so best time
      // and peak rank on it rather than falling back to model scores.
      assert.equal(crowdEngine.orderingAxis(strip).basis, 'baseline');
    });
  }
});

test('the coverage counter gives the table its own leg, and the three legs add up', async () => {
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    await p.predictBusyness(venue(), WX, TS);
    await p.predictBusyness(venue(), WX, TS);
    await p.predictBusyness(venue({ user_ratings_total: 20 }), WX, TS);
    const c = p.predictionCoverage();
    assert.equal(c.categoryCurve, 2);
    assert.equal(c.byMethod[METHOD], 2);
    assert.equal(c.byMethod.rule_engine_no_baseline, 1);
    assert.equal(c.ruleEngine, 1);
    assert.equal(c.ml + c.categoryCurve + c.ruleEngine, c.total);
    assert.equal(c.modelShare, 0, 'none of it is a venue\'s own data');
    assert.equal(c.noCurveFallback, true);
  });
});

test('the coverage block calls the fallback on only while the table can be served, by the gate\'s own rule, and says why not', async () => {
  // Served: the switch, a loaded model, and the artifact the table was measured on.
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    const c = p.predictionCoverage();
    assert.equal(c.noCurveFallback, true);
    assert.equal(c.noCurveFallbackSwitch, true);
    assert.equal(c.noCurveFallbackOff, null);
    assert.equal(c.noCurveFallbackFittedOn, '3.0.0-starling');
  });
  // Off: nothing set, nothing to explain.
  await withPredictor({}, async (p) => {
    const c = p.predictionCoverage();
    assert.equal(c.noCurveFallback, false);
    assert.equal(c.noCurveFallbackSwitch, false);
    assert.equal(c.noCurveFallbackOff, null);
  });
  // The switch set beside another artifact: the panel's answer and the gate's
  // are the same answer, so the venue keeps the rule engine.
  for (const version of ['2.9.0-candidate', '2.8.0', '2.6.0-starling', '']) {
    await withPredictor({ env: { [SWITCH]: ON }, mutateMeta: (m) => ({ ...m, model_version: version }) }, async (p, db) => {
      const c = p.predictionCoverage();
      assert.equal(c.noCurveFallback, false, JSON.stringify(version));
      assert.equal(c.noCurveFallbackSwitch, true);
      assert.equal(c.noCurveFallbackOff, 'model_version');
      assert.equal(c.modelVersion, version || null, 'the version it found travels beside the reason');
      const v = venue();
      assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS));
      assert.equal(db.presence().length, 0);
    });
  }
  // The switch set with no model loaded: every forecast is the rule engine's.
  await withPredictor({ env: { [SWITCH]: ON }, modelLoads: false }, async (p, db) => {
    const c = p.predictionCoverage();
    assert.equal(c.modelLoaded, false);
    assert.equal(c.noCurveFallback, false);
    assert.equal(c.noCurveFallbackSwitch, true);
    assert.equal(c.noCurveFallbackOff, 'model_not_loaded');
    const r = await p.predictBusyness(venue(), WX, TS);
    assert.equal(r.predictionMethod, 'rule_engine');
    assert.equal(db.presence().length, 0);
  });
});

test('the table\'s figure is a record of real readings, and still never published', async () => {
  await withPredictor({ env: { [SWITCH]: ON } }, async (p) => {
    const I = p._internals;
    // What the check of 2026-11-28 measured for 3.0.0-starling's table, on
    // real readings, kept as the record of what serving it rests on. (2.8.0's
    // check of 2026-11-26, within 15 76.0 on 159,163 readings, was on readings
    // the data provider generated, and is in mlPredictor's notes only.)
    assert.deepStrictEqual({ ...I.NO_CURVE_FALLBACK_MEASURED }, { within15: 37.2, rows: 146217, readings: 'real' });
    assert.ok(Object.isFrozen(I.NO_CURVE_FALLBACK_MEASURED));
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /2026-09-01\.\.10-12/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /^real live readings/);
    assert.doesNotMatch(I.NO_CURVE_FALLBACK_POPULATION, /generated/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /Philadelphia/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /Lehigh and Miami/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /own curve withheld/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /200\+ Google reviews/);
    assert.match(I.NO_CURVE_FALLBACK_POPULATION, /first three Google types name one of its categories/);
    // The gate that decides serving is unchanged.
    assert.equal(I.NO_CURVE_FALLBACK_MIN_REVIEWS, 200);
    assert.equal(I.NO_CURVE_FALLBACK_FITTED_ON, '3.0.0-starling');
    assert.equal(I.NO_CURVE_FALLBACK_SWITCH, ON);
    assert.equal(I.NO_CURVE_FALLBACK_METHOD, METHOD);
    // The integer on the card is the venue's input-completeness ladder, with
    // or without a weather reading (the ladder prices that itself), and the
    // block beside it claims no measurement.
    for (const weather of [WX, null]) {
      const v = venue();
      const r = await p.predictBusyness(v, weather, TS);
      const m = r.confidenceMeasurement;
      assert.equal(r.predictionMethod, METHOD);
      assert.equal(m.status, 'unmeasured');
      assert.equal(m.means, 'input_completeness');
      assert.equal(m.measuredPercent, null);
      assert.equal(m.population, null);
      assert.equal(m.weatherPenalty, 0);
      assert.equal(r.confidence, crowdEngine.calculateCrowdScore(v, weather, TS).confidence);
      assert.notEqual(r.confidence, 76, 'the old figure is not published');
    }
  });
});

// ---------------------------------------------------------------------------
// 5. The words.
// ---------------------------------------------------------------------------

test('its name starts with rule_engine, so app builds already shipped never show it as LIVE', () => {
  // The venue card in the iOS builds people already have shows LIVE over any
  // method that does not start with rule_engine, and a fresh lastUpdated. That
  // rule, as it reads in those builds (ConsumerVenueCard isLiveNow before
  // "only 'ml' is LIVE"):
  const shippedIsLive = (cd) => {
    if (!cd?.lastUpdated) return false;
    const method = String(cd.predictionMethod || '');
    if (!method || method.startsWith('rule_engine')) return false;
    if (cd.numberSource === 'venue_pattern') return false;
    return Date.now() - Date.parse(cd.lastUpdated) < 30 * 60 * 1000;
  };
  const card = { predictionMethod: crowdEngine.NO_CURVE_FALLBACK_METHOD, numberSource: 'category_typical', lastUpdated: new Date().toISOString() };
  assert.equal(shippedIsLive(card), false, 'a category prior is never LIVE, on any build');
  assert.ok(crowdEngine.NO_CURVE_FALLBACK_METHOD.startsWith('rule_engine_'));
  // And it is still its own name: nothing that has to tell it from the rule
  // engine reads a prefix (the words below, the coverage counter's own leg).
  assert.ok(!['rule_engine', 'rule_engine_no_baseline', 'rule_engine_baseline_refused', 'rule_engine_baseline_error',
    'rule_engine_no_weather_norm', 'rule_engine_fallback'].includes(crowdEngine.NO_CURVE_FALLBACK_METHOD));
});

test('crowdEngine hedges it as a category prior, says its confidence is input completeness, and names it category_typical', () => {
  assert.equal(crowdEngine.NO_CURVE_FALLBACK_METHOD, METHOD);
  const support = crowdEngine.describePredictionSupport(METHOD, 0);
  // Since 2026-11-27 the integer beside it is the ladder, not a hit rate.
  assert.deepStrictEqual(support, { basis: 'category_pattern', supported: false, confidenceMeans: 'input_completeness' });
  for (const score of [10, 30, 55, 75, 95]) {
    assert.equal(crowdEngine.publishedLabel(score, support), `Usually ${crowdEngine.getLabel(score).toLowerCase()}`);
  }
  // Verified reporters outrank it exactly as they outrank every other basis.
  assert.equal(crowdEngine.describePredictionSupport(METHOD, crowdEngine.MIN_CALIBRATION_REPORTERS).basis, 'user_reports');
  assert.equal(crowdEngine.describePredictionSupport(METHOD, crowdEngine.MIN_CALIBRATION_REPORTERS - 1).basis, 'category_pattern');
  // The rule engine's own words are untouched.
  assert.deepStrictEqual(crowdEngine.describePredictionSupport('rule_engine_no_baseline', 0),
    { basis: 'category_pattern', supported: false, confidenceMeans: 'input_completeness' });

  // Named by what it is, whatever a switch left on the response, and adjusted
  // only when reporters moved it; an owner's reading names its own source.
  const r = { predictionMethod: METHOD, dataSourcesUsed: ['google_places', 'category_curve'] };
  assert.equal(crowdEngine.describeServedArithmetic(r), 'category_typical');
  assert.equal(crowdEngine.describeServedArithmetic({ ...r, serveMode: 'curve_offset', nowcast: { weight: 1, lagHours: 1 } }), 'category_typical');
  assert.equal(crowdEngine.describePublishedArithmetic(r), 'category_typical');
  assert.equal(crowdEngine.describePublishedArithmetic(r, { reportsBlended: true }), 'category_typical_adjusted');
  assert.equal(crowdEngine.describePublishedArithmetic(r, { ownerReading: true }), null);
  assert.equal(crowdEngine.describeServedArithmetic({ predictionMethod: 'rule_engine_no_baseline' }), null);
});

// ---------------------------------------------------------------------------
// 6. The re-measure a retrain needs (scripts/ml/train/noCurveFallbackEval.js).
// ---------------------------------------------------------------------------

const EVAL = require.resolve('../scripts/ml/train/noCurveFallbackEval');
const CANDIDATE = '2.9.0-starling';

test('the no-curve eval refuses a retrained artifact by default, and --allow-version=<its version> scores that artifact\'s own table while production keeps refusing it', async () => {
  const os = require('os');
  const crypto = require('crypto');
  const exporter = require('../scripts/ml/train/export_training_data');
  const evalScript = require(EVAL);
  const FITTED = META.model_version;
  assert.equal(FITTED, '3.0.0-starling', 'the shipped artifact is the one the table was measured on');

  // The flag, read and checked on its own.
  assert.equal(evalScript.parseArgs(['--csv=a.csv']).allowVersion, null, 'off unless given');
  assert.equal(evalScript.parseArgs(['--csv=a.csv', `--allow-version=${CANDIDATE}`]).allowVersion, CANDIDATE);
  assert.throws(() => evalScript.parseArgs(['--csv=a.csv', '--allow-version=']), /--allow-version needs the exact model_version/);
  assert.throws(() => evalScript.parseArgs(['--csv=a.csv', '--allow-versions=x']), /unknown option --allow-versions/);
  assert.deepStrictEqual(evalScript.versionGate(FITTED, FITTED), { analysisOnly: false });
  assert.throws(() => evalScript.versionGate(CANDIDATE, FITTED),
    /the loaded artifact is 2\.9\.0-starling; the switch serves the table only beside 3\.0\.0-starling, so this would score a table production never shows/);
  assert.deepStrictEqual(evalScript.versionGate(CANDIDATE, FITTED, CANDIDATE), { analysisOnly: true });
  // The flag admits only the artifact it names, never "any version".
  assert.throws(() => evalScript.versionGate(CANDIDATE, FITTED, '2.9.1-starling'), /names another artifact than the one loaded \(2\.9\.0-starling\)/);
  assert.throws(() => evalScript.versionGate(FITTED, FITTED, CANDIDATE), /names another artifact than the one loaded \(3\.0\.0-starling\)/);

  // End to end, on a candidate whose table differs from 3.0.0's at the one
  // slot scored: a bar on a Friday at 9 PM with no curve and 900 reviews.
  // Dated before the quarantined window (services/labelQuarantine.js): a live
  // row from 23 October to 25 November is not read as a reading at all.
  const date = '2026-10-09';
  const hour = 21;
  const y = 40;
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const key = `bar_${dow}_${hour}`;
  assert.ok(Number.isFinite(META.category_baselines[key]), `3.0.0's table has a ${key} cell`);
  assert.notEqual(Math.abs(Math.round(META.category_baselines[key]) - y), Math.abs(5 - y),
    '3.0.0\'s table must score this reading differently from the candidate\'s, or the check below proves nothing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-nocurve-eval-'));
  const models = path.join(dir, 'models');
  fs.mkdirSync(models);
  fs.writeFileSync(path.join(models, 'crowd_model.onnx'), 'never opened: onnxruntime is stubbed');
  fs.writeFileSync(path.join(models, 'model_metadata.json'), JSON.stringify({
    ...META, model_version: CANDIDATE, category_baselines: { ...META.category_baselines, [key]: 4.6 },
  }));
  const csv = path.join(dir, 'export.csv');
  fs.writeFileSync(csv, `${exporter.HEADER}\n${exporter.rowToCsv({
    venue_id: 9301, day_of_week: dow, hour, month: 10, season: 'fall',
    venue_category: 'bar', price_level: 2, rating: 4.4, review_count: 900,
    temperature: 55, humidity: 60, wind_speed: 5, weather_condition: 'clear sky', weather_condition_code: 800, is_raining: false,
    events_observed: false, baseline_busyness: 0, collection_mode: 'realtime', busyness_pct: y, city: 'philly',
    google_types: ['bar', 'restaurant', 'food'], latitude: 39.95, longitude: -75.16,
    avg_user_crowd: 0, user_feedback_count: 0, avg_prediction_error: 0,
    stored_observed_date: date, label_source: 'live', vendor_forecast_pct: 50,
  })}\n`);
  const out = path.join(dir, 'report.json');
  const args = [`--csv=${csv}`, `--models=${models}`, `--out=${out}`];
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const watched = [META_FILE, path.join(models, 'model_metadata.json'), path.join(models, 'crowd_model.onnx')];
  const before = watched.map(sha);

  // The eval loads the artifact through the serving code; the model itself
  // never runs (stubOrt throws if it does) and no database is reachable. It
  // rewrites the database keys (bandEval.isolateFromDatabases) and TZ
  // (bandEval.pinUtcClock); every one of them is put back after.
  const ENV_KEYS = ['DATABASE_URL', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE', 'PGSERVICE', 'TZ'];
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const savedOrt = require.cache[ORT];
  const savedDb = require.cache[DB];
  const log = console.log;
  let report;
  try {
    require.cache[ORT] = { id: ORT, filename: ORT, loaded: true, exports: stubOrt() };
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: scriptedDb() };
    console.log = () => {};
    // The version is checked before the export is read, so a refused run
    // never opens a --csv: here, one that does not exist.
    const unread = [`--csv=${path.join(dir, 'never-read.csv')}`, `--models=${models}`, `--out=${out}`];
    await assert.rejects(() => evalScript.main(unread),
      /the loaded artifact is 2\.9\.0-starling; the switch serves the table only beside 3\.0\.0-starling/);
    await assert.rejects(() => evalScript.main([...unread, '--allow-version=2.9.1-starling']),
      /names another artifact than the one loaded \(2\.9\.0-starling\)/);
    await assert.rejects(() => evalScript.main(args),
      /the loaded artifact is 2\.9\.0-starling; the switch serves the table only beside 3\.0\.0-starling/);
    await assert.rejects(() => evalScript.main([...args, '--allow-version=2.9.1-starling']),
      /--allow-version=2\.9\.1-starling names another artifact than the one loaded \(2\.9\.0-starling\)/);
    assert.equal(fs.existsSync(out), false, 'a refused run writes no report');
    report = await evalScript.main([...args, `--allow-version=${CANDIDATE}`]);
  } finally {
    console.log = log;
    if (savedOrt) require.cache[ORT] = savedOrt; else delete require.cache[ORT];
    if (savedDb) require.cache[DB] = savedDb; else delete require.cache[DB];
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    // A failure above never reaches the cleanup below.
    if (report === undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
  try {
    assert.equal(report.artifact, CANDIDATE);
    assert.deepStrictEqual(report.version_gate, { production_serves_table_beside: FITTED, allow_version: CANDIDATE, analysis_only: true });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(out, 'utf8')).version_gate, report.version_gate);
    // The candidate's own table answered: its cell, served as 5, against the reading of 40.
    assert.equal(report.cities.philly.all.rows, 1);
    assert.equal(report.cities.philly.all.mae.table, Math.abs(5 - y));
    assert.deepStrictEqual(watched.map(sha), before, 'the eval writes no artifact, the shipped one included');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // What production serves is untouched: an artifact that says it is
  // 2.9.0-starling, loaded by the server with the switch on, still sends a
  // venue with no curve to the rule engine.
  await withPredictor({
    env: { [SWITCH]: ON },
    mutateMeta: (m) => ({ ...m, model_version: CANDIDATE }),
  }, async (p, db) => {
    assert.equal(p._internals.NO_CURVE_FALLBACK_FITTED_ON, FITTED);
    assert.deepStrictEqual(p._internals.noCurveFallbackState(), { serving: false, switchSet: true, offReason: 'model_version' });
    const v = venue();
    assert.deepStrictEqual(await p.predictBusyness(v, WX, TS), todaysAnswer(v, WX, TS));
    assert.equal(db.presence().length, 0);
  });
});
