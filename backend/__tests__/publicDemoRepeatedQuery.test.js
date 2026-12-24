// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { serve } = require('./helpers/toServe');

process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.WEATHER_API_KEY = 'test-weather-key';
delete process.env.PAYWALL_ENABLED;

const pool = require('../config/database');
pool.query = async () => ({ rows: [], rowCount: 0 });

let googleCalls = 0;
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:')) return realFetch(url, opts);
  googleCalls += 1;
  throw new Error(`outbound call from a test: ${u}`);
};

const publicCrowd = require('../routes/publicCrowd');
const app = express();
app.use('/api/public', publicCrowd);
const api = serve(app);

test('a repeated q is refused as a bad request before anything is spent', async () => {
  publicCrowd.__testables.resetDemoLimitsForTest();
  const res = await fetch(`${api.base}/api/public/demo/venues?lat=40.71&lng=-74.00&q=bars&q=pubs&localHour=20&localDay=5`);
  const text = await res.text();
  assert.strictEqual(res.status, 400, text);
  assert.strictEqual(googleCalls, 0);
});

test('so is a repeated lat or lng, which reached a paid search with a null coordinate', async () => {
  for (const qs of ['lat=40.71&lat=41.0&lng=-74.00', 'lat=40.71&lng=-74.00&lng=-73.9']) {
    publicCrowd.__testables.resetDemoLimitsForTest();
    const res = await fetch(`${api.base}/api/public/demo/venues?${qs}&localHour=20&localDay=5`);
    const text = await res.text();
    assert.strictEqual(res.status, 400, `${qs}: ${text}`);
  }
  assert.strictEqual(googleCalls, 0);
});
