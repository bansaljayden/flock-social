// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const { NO_MODEL } = require('./helpers/trainedModel');

// No live upstream: with no key, getNearbyEvents answers observed:false with
// reason 'no_api_key', which is exactly the state under test.
delete process.env.TICKETMASTER_API_KEY;
process.env.JWT_SECRET = 'event-unknown-vs-zero-test-secret';

const pool = require('../config/database');
// predictBusyness reads baselines, feedback and neighbours from the database.
// None of them is under test here and none may reach a real server.
pool.query = async () => ({ rows: [], rowCount: 0 });

const mlPredictor = require('../services/mlPredictor');
const mlInternals = mlPredictor._internals;

const VENUE = {
  place_id: 'event-unknown-test-venue',
  name: 'Test Bar',
  types: ['bar', 'restaurant', 'point_of_interest', 'establishment'],
  rating: 4.2,
  price_level: 2,
  user_ratings_total: 300,
  location: { latitude: 40.71, longitude: -74.0 },
  popular_times: Array.from({ length: 7 }, (_, d) => ({ day: d, data: Array(24).fill(50) })),
};

const WEATHER = { temp: 70, humidity: 55, windSpeed: 4, isRaining: false, conditionId: 800 };
const TS = new Date(2026, 7, 14, 20, 0, 0, 0); // Friday 8 PM, venue wall clock

const EVENT_SLOTS = [
  'has_nearby_event', 'nearest_event_attendance', 'log_nearest_event_attendance',
  'nearest_event_distance_km', 'total_nearby_events', 'total_nearby_attendance',
  'log_total_nearby_attendance', 'large_event_nearby', 'event_x_weekend',
  'event_x_dinner', 'event_x_bar', 'etype_music', 'etype_sports', 'etype_arts',
  'etype_family', 'etype_other',
];

function slots(map) {
  const out = {};
  for (const k of EVENT_SLOTS) out[k] = map[k];
  return out;
}

const OBSERVED_QUIET = {
  observed: true, unavailableReason: null,
  hasEvent: false, nearestAttendance: 0, totalEvents: 0, totalAttendance: 0,
  nearestType: null, nearestDistance: 0, nearestName: null,
};


test('an unobserved lookup fills the event slots the way a quiet night does, and that is the decision', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  const quiet = mlInternals.buildFeatureMap(VENUE, WEATHER, TS, OBSERVED_QUIET, {}, 50, {});
  for (const reason of ['no_api_key', 'budget_exhausted', 'provider_error', 'timeout', 'lookup_failed']) {
    const unknown = mlInternals.buildFeatureMap(
      VENUE, WEATHER, TS,
      { ...OBSERVED_QUIET, observed: false, unavailableReason: reason },
      {}, 50, {});
    assert.deepStrictEqual(slots(unknown), slots(quiet),
      `${reason}: the model has no learned encoding for "unknown", so the vector must stay in distribution`);
  }
});

test('the placeholders on an unobserved shape never reach the vector as numbers', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  // A shape that says observed:false while still carrying figures.
  const map = mlInternals.buildFeatureMap(VENUE, WEATHER, TS, {
    observed: false, unavailableReason: 'provider_error',
    hasEvent: true, nearestAttendance: 30000, totalEvents: 9, totalAttendance: 40000,
    nearestType: 'sports', nearestDistance: 0.4, nearestName: 'stale',
  }, {}, 50, {});
  assert.strictEqual(map.has_nearby_event, 0);
  assert.strictEqual(map.nearest_event_attendance, 0);
  assert.strictEqual(map.total_nearby_events, 0);
  assert.strictEqual(map.total_nearby_attendance, 0);
  assert.strictEqual(map.nearest_event_distance_km, 0);
  assert.strictEqual(map.large_event_nearby, 0);
  assert.strictEqual(map.etype_sports, 0);
});

test('an observed event still lands in the vector unchanged', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  const map = mlInternals.buildFeatureMap(VENUE, WEATHER, TS, {
    observed: true, unavailableReason: null,
    hasEvent: true, nearestAttendance: 8000, totalEvents: 3, totalAttendance: 12000,
    nearestType: 'music', nearestDistance: 1.4, nearestName: 'Test Fest',
  }, {}, 50, {});
  assert.strictEqual(map.has_nearby_event, 1);
  assert.strictEqual(map.nearest_event_attendance, 8000);
  assert.strictEqual(map.total_nearby_events, 3);
  assert.strictEqual(map.nearest_event_distance_km, 1.4);
  assert.strictEqual(map.etype_music, 1);
  assert.strictEqual(map.large_event_nearby, 1);
});

test('a shape with no observed flag keeps its numbers: the vector fires on a stated failure, not on a missing field', { skip: NO_MODEL }, async () => {
  await mlPredictor.init();
  // The opposite polarity to ownerReportContext, on purpose.
  const map = mlInternals.buildFeatureMap(VENUE, WEATHER, TS, {
    hasEvent: true, nearestAttendance: 8000, totalEvents: 3, totalAttendance: 12000,
    nearestType: 'music', nearestDistance: 1.4,
  }, {}, 50, {});
  assert.strictEqual(map.has_nearby_event, 1);
  assert.strictEqual(map.total_nearby_events, 3);
});


test('a prediction made without an event lookup says so, names the reason, and pays for it', { skip: NO_MODEL }, async () => {
  const ready = await mlPredictor.init();
  const r = await mlPredictor.predictBusyness(VENUE, WEATHER, TS);

  assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100,
    'the outage must still produce a prediction');
  assert.strictEqual(r.eventsObserved, false,
    'no key means no lookup, and the response has to be able to say that');
  assert.strictEqual(r.eventsUnavailableReason, 'no_api_key');
  assert.ok(!r.dataSourcesUsed.includes('ticketmaster_events'),
    'a source that was never reached is not a source');
  assert.strictEqual(r.eventAlert, undefined,
    'no event was seen, so no event may be announced');

  if (ready && r.predictionMethod === 'ml') {
    assert.ok(Number.isInteger(r.confidence) && r.confidence >= 0 && r.confidence <= 100);
    assert.ok(!('eventPenalty' in r.confidenceMeasurement),
      'state the missing input, do not price it at a number nobody measured');
  }
});

test('every hour of the strip carries the same honesty, not just the first', async () => {
  const strip = await mlPredictor.predictHourlyForecast(VENUE, WEATHER, 18, 4, TS);
  assert.strictEqual(strip.length, 4);
  for (const entry of strip) {
    assert.ok(Number.isInteger(entry.score) && entry.score >= 0 && entry.score <= 100,
      'an event outage must not cost the strip an hour');
  }
});


test('the hourly strip states the event provenance on every entry, not just the score', async () => {
  const strip = await mlPredictor.predictHourlyForecast(VENUE, WEATHER, 18, 4, TS);
  assert.strictEqual(strip.length, 4);
  for (const entry of strip) {
    assert.ok('eventsObserved' in entry,
      'the field an outage is read off may not be one a consumer has to test for');
    assert.strictEqual(entry.eventsObserved, false,
      'no key means no lookup on any hour, and every hour has to be able to say so');
    assert.strictEqual(typeof entry.eventsUnavailableReason, 'string');
    assert.notStrictEqual(entry.eventsUnavailableReason, null);
    if (entry.predictionMethod === 'ml') {
      assert.strictEqual(entry.eventsUnavailableReason, 'no_api_key',
        'the reason the strip publishes is the reason the lookup gave, not a generic one');
    }
  }
});

test('an observed strip says observed, so the flag distinguishes rather than always warning', { skip: NO_MODEL }, async () => {
  // The other polarity, and the reason it is here: a fix that hardcoded false would pass
  // the test above.
  const listed = { ...VENUE, place_id: 'observed-strip-venue', location: { latitude: 41.88, longitude: -87.63 } };
  const realFetch = global.fetch;
  process.env.TICKETMASTER_API_KEY = 'observed-strip-test-key';
  // Ticketmaster ANSWERING, with nothing on the street.
  global.fetch = async () => ({ ok: true, json: async () => ({ _embedded: { events: [] } }) });
  try {
    const strip = await mlPredictor.predictHourlyForecast(listed, WEATHER, 18, 3, TS);
    assert.strictEqual(strip.length, 3);
    for (const entry of strip) {
      assert.strictEqual(entry.eventsObserved, true,
        'the provider answered, so the strip may say the street was checked');
      assert.strictEqual(entry.eventsUnavailableReason, null,
        'a lookup that happened has no reason to give');
    }
  } finally {
    global.fetch = realFetch;
    delete process.env.TICKETMASTER_API_KEY;
  }
});

test('a strip hour whose prediction threw still states that nothing was checked', async () => {
  // A venue with no coordinates keeps the same read out of the weather branch above the
  // loop, so the throw lands where the test is aiming.
  const noCoords = { ...VENUE, place_id: 'throwing-strip-venue', location: null, latitude: null, longitude: null };
  const hostileOptions = { get userId() { throw new Error('options read failed'); } };
  const strip = await mlPredictor.predictHourlyForecast(noCoords, WEATHER, 18, 2, TS, hostileOptions);
  assert.strictEqual(strip.length, 2, 'a throw must not cost the strip an hour');
  for (const entry of strip) {
    assert.strictEqual(entry.predictionMethod, 'rule_engine_fallback');
    assert.strictEqual(entry.eventsObserved, false,
      'this number came out of the crowd engine and no listing fed it');
    assert.strictEqual(entry.eventsUnavailableReason, 'not_attempted');
  }
});

test('the exception exit of predictBusyness states the provenance the three rule engine exits already did', { skip: NO_MODEL }, async () => {
  const beforeLookup = { ...VENUE, get location() { throw new Error('coords'); } };
  const r1 = await mlPredictor.predictBusyness(beforeLookup, WEATHER, TS);
  assert.strictEqual(r1.predictionMethod, 'rule_engine_fallback');
  assert.strictEqual(r1.eventsObserved, false);
  assert.strictEqual(r1.eventsUnavailableReason, 'not_attempted',
    'the throw beat the lookup, so nothing was attempted and that is what it says');

  // And a throw from AFTER the lookup reports what the lookup actually said,
  // rather than flattening every failure into one word.
  const afterLookup = {
    ...VENUE,
    get popular_times() { throw new Error('baseline read failed'); },
  };
  const r2 = await mlPredictor.predictBusyness(afterLookup, WEATHER, TS);
  assert.strictEqual(r2.predictionMethod, 'rule_engine_fallback');
  assert.strictEqual(r2.eventsObserved, false);
  assert.strictEqual(r2.eventsUnavailableReason, 'no_api_key');
});
