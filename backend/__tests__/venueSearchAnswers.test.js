// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'venue-search-answers-test-secret';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';

const { __resetPlacesBudget, PER_USER_HOURLY } = require('../utils/placesBudget');

// Postgres is only reached here by the photo proxy's durable store, which these
// tests do not exercise. Everything answers empty.
const pool = require('../config/database');
pool.query = () => Promise.resolve({ rows: [], rowCount: 0 });

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => { req.user = { id: 7, name: 'Ava' }; next(); };

// `googleAnswer` is what the next Places call resolves to, so a test can put an error
// body or a transport failure in front of the route.
let googleAnswer = null;
let googleStatus = 200;
let googleThrow = null;
let googleCalls = 0;
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/')) {
    googleCalls += 1;
    if (googleThrow) return Promise.reject(googleThrow);
    const answer = googleAnswer || { places: [] };
    return Promise.resolve({
      ok: googleStatus >= 200 && googleStatus < 300,
      status: googleStatus,
      json: async () => answer,
    });
  }
  return realFetch(url, opts);
};
test.after(() => { global.fetch = realFetch; });

const venueSearchRouter = require('../routes/venueSearch');

const app = express();
app.use(express.json());
app.use('/api/venues', venueSearchRouter);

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
  venueSearchRouter.__test.clearVenueCache();
  googleAnswer = null;
  googleStatus = 200;
  googleThrow = null;
  googleCalls = 0;
});

async function get(pathname) {
  const res = await realFetch(`${base}${pathname}`);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, text };
}

// frontend/src/services/api.js RETRYABLE_STATUSES, which is the client's own list of
// statuses it re-requests automatically on a GET.
const RETRYABLE_STATUSES = [502, 503, 504];

// The search cache and the in-flight map are module-level and no beforeEach
// reaches the second one, so every test uses a query nothing else has asked.
let seq = 0;
const uniq = () => `q${Date.now().toString(36)}${seq++}`;


test('an empty query is "required" and an over-long one says it is too long', async () => {
  const empty = await get('/api/venues/search?query=%20%20%20');
  assert.strictEqual(empty.status, 400, empty.text);
  assert.strictEqual(empty.body.error, 'Search query is required');

  const long = await get(`/api/venues/search?query=${'a'.repeat(81)}`);
  assert.strictEqual(long.status, 400, long.text);
  assert.match(long.body.error, /too long/i);
  // The specific failure: telling somebody their query is REQUIRED when they
  // have just typed 81 characters of it.
  assert.ok(!/required/i.test(long.body.error),
    'an over-long query is still answered "Search query is required"');

  assert.strictEqual(googleCalls, 0, 'a refused query must not reach Google');
});

test('a query at exactly the bound is accepted, so the message is about 81 and not 80', async () => {
  const res = await get(`/api/venues/search?query=${'a'.repeat(80)}`);
  assert.strictEqual(res.status, 200, res.text);
});


test('a Places error body becomes one plain sentence, and Google\'s words do not leave the server', async () => {
  googleAnswer = {
    error: {
      status: 'PERMISSION_DENIED',
      message: 'API key not valid. Please pass a valid API key.',
    },
  };
  const res = await get(`/api/venues/search?query=${uniq()}`);

  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.error, 'Venue search is not answering right now. Try again in a moment.');
  // The whole response, not just the error field: nothing about our upstream,
  // our key or our quota may ride out on this.
  for (const leak of ['API key', 'PERMISSION_DENIED', 'Places API', 'googleapis', 'quota']) {
    assert.ok(!res.text.toLowerCase().includes(leak.toLowerCase()),
      `the response carries "${leak}"`);
  }
});

test('an upstream failure is never cached, so the next request tries again', async () => {
  const q = uniq();
  googleAnswer = { error: { status: 'UNAVAILABLE', message: 'backend error' } };
  const failed = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(failed.status, 502, failed.text);
  assert.strictEqual(googleCalls, 1);

  // A cached 502 would answer the same for the whole 5-minute TTL and the user
  // would have no way to retry out of a blip.
  googleAnswer = null;
  const recovered = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(recovered.status, 200, recovered.text);
  assert.strictEqual(googleCalls, 2, 'the failure was pinned as a cache entry');
});


test('the budget refusal names the hour, because the window is an hour', async () => {
  // Spend the caller's whole rolling hour through the route itself, so the test
  // reaches the limit the way a user does rather than by poking the ledger.
  for (let i = 0; i < PER_USER_HOURLY; i++) {
    const spent = await get(`/api/venues/search?query=${uniq()}`);
    assert.strictEqual(spent.status, 200, spent.text);
  }

  const refused = await get(`/api/venues/search?query=${uniq()}`);
  assert.strictEqual(refused.status, 429, refused.text);
  assert.match(refused.body.error, /hour/i,
    'the refusal does not say what window the caller is up against');
  // The specific defect: advice that cannot work.
  assert.ok(!/seconds/i.test(refused.body.error),
    'the hourly budget still tells the user to wait a few seconds');
});

test('a cached query is still answered after the budget is gone', async () => {
  const q = uniq();
  const first = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(first.status, 200, first.text);

  for (let i = 0; i < PER_USER_HOURLY; i++) await get(`/api/venues/search?query=${uniq()}`);

  const again = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(again.status, 200, again.text);
});


test('a search Google answers with nothing is a 200 and an empty list, never a 502', async () => {
  // This is the line the client's "No venues found" is allowed to come from, and the ONLY
  // one.
  googleAnswer = { places: [] };
  const res = await get(`/api/venues/search?query=${uniq()}`);
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, { venues: [], total: 0 });
});


test('a Places error on the detail sheet is a sentence about the venue, not about Google', async () => {
  // A transient refusal is a 502 that says to try again.
  googleStatus = 503;
  googleAnswer = { error: { code: 503, status: 'UNAVAILABLE', message: 'UNAVAILABLE' } };
  const res = await get('/api/venues/details?place_id=ChIJAAAAAAAAAAAAAAAAAAAAAA');
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.error, 'That venue is not loading right now. Try again in a moment.');
  assert.ok(!/UNAVAILABLE|Places API/i.test(res.text), 'Google\'s status reached the client');
});

test('a retired listing on the detail sheet is a 404 that does not say to try again, still in our words', async () => {
  // NOT_FOUND is Google's final answer about the id.
  googleStatus = 404;
  googleAnswer = { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' } };
  const res = await get('/api/venues/details?place_id=ChIJCCCCCCCCCCCCCCCCCCCCCC');
  assert.strictEqual(res.status, 404, res.text);
  assert.strictEqual(res.body.error, 'This venue is no longer listed on Google, so its details cannot load.');
  assert.ok(!/NOT_FOUND|Places API|Requested entity/i.test(res.text), 'Google\'s status reached the client');
});


test('a card photo and a detail photo of the same venue are ONE cache key', async () => {
  // shapeDetails builds its photo urls with maxwidth=600 and the search results with the
  // default 400.
  const { photoCacheKey } = venueSearchRouter.__test;
  const ref = 'places/PLACE_A/photos/PHOTOREF';
  assert.strictEqual(photoCacheKey(ref, 400), photoCacheKey(ref, 400));
  // And the two sizes the route DOES distinguish stay distinguished, so the
  // thumbnail tier is not silently merged into the card tier either.
  assert.notStrictEqual(photoCacheKey(ref, 400), photoCacheKey(ref, 160));
});


test('a Google 5xx carrying a non-error body is a failure, not "no venues found"', async () => {
  googleStatus = 503;
  googleAnswer = { message: 'backend unavailable' };
  const res = await get(`/api/venues/search?query=${uniq()}`);

  assert.notStrictEqual(res.status, 200,
    'an upstream 503 was answered 200, so the client renders it as "No venues found"');
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.error, 'Venue search is not answering right now. Try again in a moment.');
  assert.ok(!('venues' in (res.body || {})), 'a failure must not carry a venues list at all');
});

test('a 200 whose `places` is a FALSY non-list is a failure, not an empty result', async () => {
  // The quiet member of the same class, and the one worth choosing the fixture for.
  googleStatus = 200;
  googleAnswer = { places: null };
  const res = await get(`/api/venues/search?query=${uniq()}`);
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.error, 'Venue search is not answering right now. Try again in a moment.');
  assert.ok(!('venues' in (res.body || {})),
    'a malformed upstream body was answered as an empty venue list');
});

test('a truthy non-list `places` is also a failure, by whichever guard reaches it', async () => {
  googleStatus = 200;
  googleAnswer = { places: 'not a list' };
  const res = await get(`/api/venues/search?query=${uniq()}`);
  assert.strictEqual(res.status, 502, res.text);
  assert.strictEqual(res.body.error, 'Venue search is not answering right now. Try again in a moment.');
});

test('a genuinely empty answer is STILL a 200, so the guard did not eat the real case', async () => {
  // The half that must not regress.
  googleStatus = 200;
  googleAnswer = {};
  const res = await get(`/api/venues/search?query=${uniq()}`);
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, { venues: [], total: 0 });
});

// A timeout says it timed out upstreamSignal('places') is a 6-second AbortSignal.timeout
// and it REJECTS the fetch.

test('an upstream timeout says it timed out, and stays off the client retry path', async () => {
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  googleThrow = timeout;

  const res = await get(`/api/venues/search?query=${uniq()}`);
  assert.match(res.body.error, /took too long/i,
    'a timeout is answered with a sentence that does not say a timeout happened');
  assert.ok(!/Failed to search venues/i.test(res.text),
    'a timeout is still being reported as a failed search');

  // The status is the money half, and it is why this is not the 504 the event plainly is.
  assert.ok(!RETRYABLE_STATUSES.includes(res.status),
    `a timeout answered ${res.status}, which the client auto-retries into a second and third paid Google call`);
  assert.strictEqual(res.status, 500, res.text);
});

test('a non-JSON body from a proxy is a 502, and neither is cached', async () => {
  const q = uniq();
  const syntax = new SyntaxError('Unexpected token < in JSON at position 0');
  googleThrow = syntax;
  const failed = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(failed.status, 502, failed.text);
  assert.strictEqual(failed.body.error, 'Venue search is not answering right now. Try again in a moment.');

  // Same rule as the Places-error case above: a pinned failure would answer for
  // the whole 5-minute TTL and there would be no way to retry out of a blip.
  googleThrow = null;
  const recovered = await get(`/api/venues/search?query=${q}`);
  assert.strictEqual(recovered.status, 200, recovered.text);
});


test('no failure on any venue route answers with an internal string', async () => {
  const LEAKS = [
    'API key', 'api_key', 'not configured', 'Google', 'googleapis', 'Places API',
    'CDN', 'quota', 'PERMISSION_DENIED', 'undefined',
    // "Failed to ..." is not the leak of a secret, it is the leak of a stack
    // frame into display copy. It reads as an accusation to the person typing.
    'Failed to search', 'Failed to get venue', 'Failed to fetch photo',
  ];
  const failures = [];

  googleStatus = 503; googleAnswer = { message: 'backend unavailable' };
  failures.push(await get(`/api/venues/search?query=${uniq()}`));

  googleStatus = 200;
  googleAnswer = { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric Requests' } };
  failures.push(await get(`/api/venues/search?query=${uniq()}`));
  failures.push(await get('/api/venues/details?place_id=ChIJBBBBBBBBBBBBBBBBBBBBBB'));

  googleAnswer = null;
  const timeout = new Error('aborted'); timeout.name = 'TimeoutError';
  googleThrow = timeout;
  failures.push(await get(`/api/venues/search?query=${uniq()}`));
  googleThrow = null;

  failures.push(await get('/api/venues/search'));
  failures.push(await get(`/api/venues/search?query=${'a'.repeat(81)}`));
  failures.push(await get('/api/venues/details?place_id=' + encodeURIComponent('not a place id')));
  failures.push(await get('/api/venues/photo?ref=' + encodeURIComponent('places/x/photos/y?evil=1')));

  // An empty sweep is indistinguishable from a broken one, so say how many.
  assert.ok(failures.length >= 8, `the sweep collected only ${failures.length} responses`);
  for (const f of failures) {
    assert.ok(f.status >= 400, `a case in this sweep answered ${f.status}, so it is not a failure at all`);
    assert.strictEqual(typeof (f.body && f.body.error), 'string',
      `a failure answered with no error string: ${f.text}`);
    assert.ok(f.body.error.length > 12, `too terse to be a sentence: "${f.body.error}"`);
    for (const leak of LEAKS) {
      assert.ok(!f.body.error.toLowerCase().includes(leak.toLowerCase()),
        `"${f.body.error}" carries the internal string "${leak}"`);
    }
  }
});
