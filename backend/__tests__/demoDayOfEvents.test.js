// A new area in the home page demo: how many event lookups it makes, and when.
// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const { NO_MODEL } = require('./helpers/trainedModel');

process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.TICKETMASTER_API_KEY = 'demo-events-test-key';
delete process.env.WEATHER_API_KEY;
delete process.env.PAYWALL_ENABLED;

const pool = require('../config/database');
pool.query = async () => ({ rows: [], rowCount: 0 });

const place = (id, latitude, longitude) => ({
  id,
  displayName: { text: id },
  formattedAddress: '1 Main St',
  location: { latitude, longitude },
  types: ['bar'],
  rating: 4.4,
  userRatingCount: 300,
  utcOffsetMinutes: -300,
});

let places = [];
let eventCalls = [];
let ticketmaster = null;
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:')) return realFetch(url, opts);
  if (u.includes('ticketmaster')) { eventCalls.push(new URL(u).searchParams); return ticketmaster(); }
  if (u.includes('places:searchText')) return { ok: true, status: 200, json: async () => ({ places }) };
  return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
};
test.after(() => { global.fetch = realFetch; });

const mlPredictor = require('../services/mlPredictor');
const publicCrowd = require('../routes/publicCrowd');
const app = express();
app.use('/api/public', publicCrowd);
let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => server.close(() => resolve())));

test.beforeEach(() => {
  eventCalls = [];
  ticketmaster = async () => ({ ok: true, status: 200, json: async () => ({}) });
  mlPredictor._internals.__resetEventBudget();
  publicCrowd.__testables.resetDemoLimitsForTest();
});

const area = async (lat, lng) => {
  const res = await fetch(`${base}/api/public/demo/venues?lat=${lat}&lng=${lng}&localHour=20&localDay=5`);
  const body = await res.json();
  assert.strictEqual(res.status, 200, JSON.stringify(body));
  return body;
};

test('the pins and the big card are scored from one lookup per neighbourhood', { skip: NO_MODEL }, async () => {
  places = [place('one', 40.711, -74.001), place('two', 40.712, -74.002), place('far', 40.761, -73.981)];
  const body = await area(40.71, -74.0);
  assert.strictEqual(body.venues.length, 3);
  assert.strictEqual(body.card.hourly.length, 12, 'the card came with it');
  assert.strictEqual(eventCalls.length, 2, 'two neighbourhoods, two lookups, and none for the card');
  for (const q of eventCalls) {
    const hours = (Date.parse(q.get('endDateTime')) - Date.parse(q.get('startDateTime'))) / 3600000;
    assert.ok(hours > 24, `each asks for the whole day, not one hour (${hours.toFixed(1)} h)`);
  }
});

test('a failing event service leaves the pins and the card standing', async () => {
  places = [place('three', 41.881, -87.631), place('four', 41.882, -87.632)];
  ticketmaster = async () => { throw new Error('unreachable'); };
  const body = await area(41.88, -87.63);
  assert.strictEqual(body.venues.length, 2);
  assert.strictEqual(body.card.hourly.length, 12);
  assert.ok(eventCalls.length <= 2, `it stops asking after two failures (${eventCalls.length})`);
});

test('a place whose clock cannot be read does not break the lookup', async () => {
  await mlPredictor.prefetchStripEvents(null, 20, 24, new Date());
  await mlPredictor.prefetchStripEvents({ location: null }, 20, 24, 'not a time');
  assert.strictEqual(eventCalls.length, 0);
});

test('a neighbourhood whose current hour is stored buys no day for its pins', { skip: NO_MODEL }, async () => {
  places = [place('five', 42.361, -71.061), place('six', 42.401, -71.101), place('seven', 42.441, -71.141)];
  for (const p of places) {
    await mlPredictor._internals.getNearbyEvents(p.location.latitude, p.location.longitude, new Date());
  }
  eventCalls = [];
  const body = await area(42.36, -71.06);
  assert.strictEqual(body.venues.length, 3);
  assert.strictEqual(eventCalls.length, 1, 'only the big card needs the rest of the day');
});

test('without the model, which is what reads events, nothing is bought', async () => {
  const id = require.resolve('../services/mlPredictor');
  const ortId = require.resolve('onnxruntime-node');
  const kept = [require.cache[id], require.cache[ortId]];
  delete require.cache[id];
  require.cache[ortId] = { id: ortId, loaded: true, exports: { get InferenceSession() { throw new Error('no runtime'); } } };
  try {
    const venue = { location: { latitude: 44.98, longitude: -93.27 }, utcOffsetMinutes: -360 };
    const ruleEngine = require('../services/mlPredictor');
    await ruleEngine.prefetchStripEvents(venue, 20, 24, new Date(), { anonymous: true });
    assert.strictEqual((await ruleEngine.predictHourlyForecast(venue, null, 20, 12, new Date(), { anonymous: true })).length, 12);
    assert.strictEqual(eventCalls.length, 0);
  } finally {
    require.cache[id] = kept[0];
    if (kept[1]) require.cache[ortId] = kept[1]; else delete require.cache[ortId];
  }
});
