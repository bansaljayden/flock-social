// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');

const {
  recordPlacesResult,
  isPlaceNotFoundAnswer,
  placesHealthStatus,
  __resetPlacesHealth,
  FAILURE_STREAK_ALARM,
} = require('../utils/placesHealth');

test.beforeEach(() => __resetPlacesHealth());

test('a quiet app is not an alarm', () => {
  // Zero calls attempted is nobody using the app, and silence is the correct answer.
  const h = placesHealthStatus();
  assert.strictEqual(h.unhealthy, false);
  assert.strictEqual(h.consecutiveFailures, 0);
  assert.strictEqual(h.failingSince, null);
  assert.strictEqual(h.failingForMs, 0);
});

test('one failure is a blip, not an outage', () => {
  // A single timeout, one transient 5xx, one aborted request on a slow night.
  recordPlacesResult(false, 'unreachable');
  assert.strictEqual(placesHealthStatus().unhealthy, false);
});

test('a RUN of failures with no success between them is the alarm', () => {
  for (let i = 0; i < FAILURE_STREAK_ALARM; i += 1) recordPlacesResult(false, 'HTTP 429');
  const h = placesHealthStatus();
  assert.strictEqual(h.unhealthy, true);
  assert.strictEqual(h.consecutiveFailures, FAILURE_STREAK_ALARM);
  assert.deepStrictEqual(h.reasons, ['HTTP 429'], 'one reason repeated is one reason');
});

test('this is exactly what September looked like, and it fires', () => {
  // The demo path logged the same line over and over for five days. Any one of
  // those was enough to arm this; there were thousands.
  for (let i = 0; i < 500; i += 1) recordPlacesResult(false, 'HTTP 429');
  assert.strictEqual(placesHealthStatus().unhealthy, true);
});

test('a success breaks the streak, because recovery must silence it', () => {
  for (let i = 0; i < FAILURE_STREAK_ALARM; i += 1) recordPlacesResult(false, 'HTTP 429');
  assert.strictEqual(placesHealthStatus().unhealthy, true);

  recordPlacesResult(true);
  const h = placesHealthStatus();
  assert.strictEqual(h.unhealthy, false);
  assert.strictEqual(h.consecutiveFailures, 0);
  assert.strictEqual(h.failingSince, null, 'the "since" clears with the streak');
});

test('an intermittent upstream never reaches the alarm', () => {
  // Fail, succeed, fail, succeed. Ugly, but not the five-day blackout this
  // exists for, and paging somebody for it teaches them to ignore the page.
  for (let i = 0; i < 20; i += 1) {
    recordPlacesResult(false, 'HTTP 500');
    recordPlacesResult(true);
  }
  const h = placesHealthStatus();
  assert.strictEqual(h.unhealthy, false);
  assert.strictEqual(h.totalFailed, 20, 'the failures are still counted');
  assert.strictEqual(h.totalOk, 20);
});

test('failingSince is when the CURRENT run began, not the first failure ever', () => {
  const t0 = 1_000_000;
  recordPlacesResult(false, 'HTTP 429');
  recordPlacesResult(true);          // clears it
  const before = placesHealthStatus(t0).failingSince;
  assert.strictEqual(before, null);

  recordPlacesResult(false, 'HTTP 429');
  const h = placesHealthStatus(t0);
  assert.ok(h.failingSince !== null, 'a new run starts a new clock');
  assert.ok(h.failingSince <= Date.now());
});

test('reasons are deduped and newest first, so the alert says WHAT broke', () => {
  recordPlacesResult(false, 'HTTP 429');
  recordPlacesResult(false, 'HTTP 429');
  recordPlacesResult(false, 'unreachable');
  assert.deepStrictEqual(placesHealthStatus().reasons, ['unreachable', 'HTTP 429']);
});

test('the status carries a `day`, or the money watch goes silent forever', () => {
  // Every other leg's status reader returns one; this one must too.
  const h = placesHealthStatus();
  assert.strictEqual(typeof h.day, 'string');
  assert.match(h.day, /^\d{4}-\d{2}-\d{2}$/);
});

test('recording never throws, whatever it is handed', () => {
  // A watchdog that can break the thing it watches is worse than no watchdog.
  // These calls sit inside live request paths.
  assert.doesNotThrow(() => {
    recordPlacesResult(false);
    recordPlacesResult(false, undefined);
    recordPlacesResult(false, null);
    recordPlacesResult(true, 'ignored on success');
    recordPlacesResult(1);
    recordPlacesResult(0, 'falsy ok is a failure');
  });
});

test('every Places call site records an outcome', () => {
  // A new Places call site added later that logs its own error and tells the health
  // counter nothing.
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');

  // scripts/ml/ is excluded on purpose.
  const PLACES_FETCHERS = [];
  for (const dir of ['routes', 'services']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (!f.endsWith('.js')) continue;
      const rel = `${dir}/${f}`;
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      // The fetch itself, not a mention in a comment.
      if (/fetch\(\s*[`'"]https:\/\/places\.googleapis\.com/.test(src)) PLACES_FETCHERS.push(rel);
    }
  }
  assert.ok(
    PLACES_FETCHERS.length >= 6,
    `expected to find the known Places callers, found ${PLACES_FETCHERS.length}: ${PLACES_FETCHERS}`,
  );

  // Three recording shapes, all correct.
  const SUCCESS = /recordPlacesResult\(\s*(true\b|[A-Za-z_$][\w$]*\.ok\b)/;
  const FAILURE = /recordPlacesResult\(\s*(false\b|[A-Za-z_$][\w$]*\.ok\b)/;

  for (const rel of PLACES_FETCHERS) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(
      /require\('\.\.\/utils\/placesHealth'\)/.test(src),
      `${rel} calls Google Places and must record outcomes`,
    );
    assert.ok(
      SUCCESS.test(src),
      `${rel} must record SUCCESS too, or the streak never clears and the alarm sticks on`,
    );
    assert.ok(FAILURE.test(src), `${rel} must record failures`);
  }
});

test('a cached Places answer is never recorded as health', () => {
  // The record therefore sits INSIDE the branch that actually asked Google, next to the
  // setCache call, not after the join.
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'crowd.js'), 'utf8');

  const setCacheAt = src.indexOf('if (searchResponse.ok && !searchData.error) setCache(searchCacheKey');
  const recordAt = src.indexOf('recordPlacesResult(searchResponse.ok');
  assert.ok(setCacheAt > 0, 'the alternatives cache write is still there');
  assert.ok(recordAt > setCacheAt, 'the record follows the real fetch, not the cache hit');

  // And it must be above the shared failure check, which both branches reach.
  const sharedCheck = src.indexOf('if (!searchResponse.ok || searchData.error) {');
  assert.ok(sharedCheck > recordAt, 'the record is inside the else branch, not after the join');
});

test('only NOT_FOUND, or an INVALID_ARGUMENT naming the place id, is read as Google answering about it', () => {
  // A retired id answers NOT_FOUND, and that is Google working.
  const keyInfo = (reason) => [
    { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com', metadata: { service: 'places.googleapis.com' } },
  ];
  for (const [httpStatus, error, want, what] of [
    [404, { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' }, true, 'Places (New) NOT_FOUND'],
    [0, { status: 'NOT_FOUND' }, true, 'NOT_FOUND with no HTTP status to hand'],
    [0, { code: 404, message: 'not found' }, true, 'a 404 code with no status word'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'Not a valid Place ID: ChIJmadeUpByTheModel' }, true, 'an id that does not decode'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'The provided Place ID is no longer valid. Please refresh cached Place IDs.' }, true, 'a stale id answered as INVALID_ARGUMENT'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'Invalid placeId.' }, true, 'the camel-cased spelling'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' }, false, 'a dead API key'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: keyInfo('API_KEY_INVALID') }, false, 'a dead API key, with its ErrorInfo'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'Place ID lookup refused for this key.', details: keyInfo('API_KEY_EXPIRED') }, false, 'a key reason wins even when the wording names a place id'],
    [400, { code: 400, status: 'INVALID_ARGUMENT', message: 'Invalid field mask: places.id is not a field of Place.' }, false, 'a field mask complaint about places.id'],
    [400, { code: 400, status: 'INVALID_ARGUMENT' }, false, 'INVALID_ARGUMENT with no message to read'],
    [403, { code: 403, status: 'PERMISSION_DENIED', message: 'Place ID requests are blocked for this project.' }, false, 'only INVALID_ARGUMENT is read by its message'],
    [429, { code: 429, status: 'RESOURCE_EXHAUSTED' }, false, 'the September quota clamp'],
    [403, { code: 403, status: 'PERMISSION_DENIED' }, false, 'billing or key restriction'],
    [503, { code: 503, status: 'UNAVAILABLE' }, false, 'Google down'],
    [404, null, false, 'no error body at all'],
    [200, undefined, false, 'a success'],
  ]) {
    assert.strictEqual(isPlaceNotFoundAnswer(httpStatus, error), want, what);
  }
});

test('every Place Details caller that reads Google\'s error body counts NOT_FOUND as health', () => {
  // routes/publicCrowd.js did this first, inline (`resp.status === 404`). The
  // others share the one predicate so they cannot drift apart again.
  const fs = require('fs');
  const path = require('path');
  // routes/ai.js is not listed: Birdie's crowd lookup reads Place Details through
  // services/placeDetailsCache.js, so the cache's check covers it.
  for (const rel of ['services/placeDetailsCache.js', 'routes/badge.js', 'routes/publicCrowd.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    assert.match(src, /isPlaceNotFoundAnswer\(/, `${rel} records a retired place id as a Places failure again`);
  }
});

test('a missing API key is NOT an outage', () => {
  // services/placeDetailsCache.js returns kind:'unconfigured' when GOOGLE_PLACES_API_KEY
  // is unset, and deliberately does not record it.
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'services', 'placeDetailsCache.js'), 'utf8',
  );
  assert.match(src, /kind !== 'unconfigured'/);
});
