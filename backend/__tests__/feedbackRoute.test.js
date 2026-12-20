// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'test-secret-for-feedback-route-tests';

const pool = require('../config/database');

// ── Fixture state ───────────────────────────────────────────────────────────
let state;
let queries;      // every statement the route issued, in order
let inserted;     // parameters of the INSERT, if it happened
let unknown;      // unmodelled statements

function reset() {
  state = {
    memberships: [{ flock_id: 10, user_id: 1 }], // user 1 belongs to flock 10
    flockStatus: { 10: 'completed' },            // flocks.status by id
    recentCount: 0,          // rows in the last hour for this user
    signedNfcCheckin: false, // an HMAC-signed tap at this venue in the last 3h
    qualifyingFlock: false,  // accepted membership in a >=2-person, non-cancelled flock here
    timezone: null,          // ml_venues.timezone for the place id
    tzQueryFails: false,     // the timezone lookup errors out
    // served_predictions rows for (user, venue), NEWEST FIRST.
    servedRows: [],
    servedQueryFails: false, // the served-prediction lookup errors out
    aggregate: null,         // row returned by the GET overall query
    byDay: [],
  };
  queries = [];
  inserted = null;
  unknown = [];
}
reset();

function dispatch(sql, params) {
  const text = String(sql).replace(/\s+/g, ' ').trim();
  queries.push({ text, params });

  if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(text)) return Promise.resolve({ rows: [] });
  if (/pg_advisory_xact_lock/i.test(text)) return Promise.resolve({ rows: [{}] });

  // The plan window's read (PLAN_FACTS_SQL).
  if (/FROM flocks f JOIN flock_members fm/i.test(text)) {
    return Promise.resolve({ rows: [] });
  }
  if (/FROM flock_members WHERE flock_id/i.test(text)) {
    const [flockId, userId] = params;
    const hit = state.memberships.some((m) => m.flock_id === Number(flockId) && m.user_id === Number(userId));
    // The membership read carries the plan's status in a scalar subquery, so
    // the row answers with it the way Postgres would.
    const row = /AS flock_status/i.test(text)
      ? { flock_status: state.flockStatus[Number(flockId)] ?? null }
      : { '?column?': 1 };
    return Promise.resolve({ rows: hit ? [row] : [], rowCount: hit ? 1 : 0 });
  }
  if (/^DELETE FROM venue_feedback/i.test(text)) {
    return Promise.resolve({ rows: [], rowCount: 0 });
  }
  if (/SELECT COUNT\(\*\)::int AS n FROM venue_feedback/i.test(text)) {
    return Promise.resolve({ rows: [{ n: state.recentCount }] });
  }
  if (/FROM ml_venues WHERE google_place_id/i.test(text)) {
    if (state.tzQueryFails) return Promise.reject(new Error('relation "ml_venues" does not exist'));
    return Promise.resolve({ rows: state.timezone ? [{ timezone: state.timezone }] : [] });
  }
  if (/FROM served_predictions/i.test(text)) {
    if (state.servedQueryFails) return Promise.reject(new Error('relation "served_predictions" does not exist'));
    // The four clauses the route ships, applied for real.
    const [, , day, hour] = params;
    const qualifying = state.servedRows.filter((r) => (
      r.source === 'detail' && r.local_day === day && r.local_hour === hour
    ));
    // servedRows is newest-first, so element 0 IS `ORDER BY served_at DESC`.
    return Promise.resolve({ rows: qualifying.length ? [{ id: qualifying[0].id, score: qualifying[0].score }] : [] });
  }
  if (/FROM venue_checkins/i.test(text) && /flock_members fm/i.test(text)) {
    return Promise.resolve({ rows: [{ verified: state.signedNfcCheckin || state.qualifyingFlock }] });
  }
  if (/^INSERT INTO venue_feedback/i.test(text)) {
    inserted = params;
    return Promise.resolve({
      rows: [{
        id: 1,
        user_id: params[0],
        flock_id: params[1],
        venue_place_id: params[2],
        venue_name: params[3],
        crowd_level: params[4],
        price_worth: params[5],
        rating: params[6],
        predicted_score: params[7],
        predicted_score_source: params[8],
        client_predicted_score: params[9],
        served_prediction_id: params[10],
        day_of_week: params[11],
        hour: params[12],
        verified: params[13],
        observed_at: params[14],
      }],
    });
  }
  if (/COUNT\(\*\) FILTER \(WHERE verified\)/i.test(text)) {
    return Promise.resolve({ rows: [state.aggregate] });
  }
  if (/GROUP BY day_of_week/i.test(text)) {
    return Promise.resolve({ rows: state.byDay });
  }

  unknown.push(text);
  return Promise.reject(new Error(`unscripted query: ${text.slice(0, 140)}`));
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => dispatch(sql, params),
  release: () => {},
});

// Auth is stubbed before the router is required (it destructures at load).
const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

// utils/places is real — the shape rule under test is the shared one.
const feedbackRouter = require('../routes/feedback');
const { venueLocalDayHour } = feedbackRouter.__testables;

const app = express();
app.use(express.json());
app.use('/api/feedback', feedbackRouter);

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
test.beforeEach(() => { reset(); CURRENT_USER = { id: 1, name: 'Ava', role: 'user' }; });

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';
const base_payload = () => ({
  venue_place_id: PLACE,
  venue_name: 'The Vault',
  crowd_level: 2,
});

// The venue-local clock these provenance cases are pinned to.
const CLOCK = { day: 5, hour: 20 }; // Friday, 8pm
const clocked_payload = () => ({ ...base_payload(), local_day: CLOCK.day, local_hour: CLOCK.hour });

// One row of the serve log. Defaults to the row that SHOULD win: the detail
// card, scored on the venue's own clock, at the hour being reported on.
const servedRow = (o = {}) => ({
  id: 4001,
  score: 40,
  source: 'detail',
  local_day: CLOCK.day,
  local_hour: CLOCK.hour,
  ...o,
});

// This is the single highest-volume path in the feature.
test('explicit nulls for the optional fields are accepted, not 400', async () => {
  const r = await call('POST', '/api/feedback', {
    ...base_payload(),
    price_worth: null,
    rating: null,
    predicted_score: null,
    flock_id: null,
  });
  assert.equal(r.status, 201, r.text);
  assert.notEqual(inserted, null);
  assert.equal(inserted[5], null); // price_worth
  assert.equal(inserted[6], null); // rating
  assert.equal(inserted[7], null); // predicted_score
  assert.equal(inserted[1], null); // flock_id
});

test('a real value in an optional field is still validated', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), rating: 9 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /rating/);
});

// ── Id typing and int4 bounds ───────────────────────────────────────────────
test('a flock_id past the int4 ceiling is a 400, not a 500', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: 2147483648 });
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /flock_id/);
  assert.equal(inserted, null, 'must be refused before any INSERT');
});

test('a non-numeric flock_id is a 400', async () => {
  for (const bad of ['abc', 1.5, -3, {}, []]) {
    const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: bad });
    assert.equal(r.status, 400, `flock_id=${JSON.stringify(bad)} -> ${r.text}`);
  }
});

test('an array value in any scalar field is a 400 and never reaches SQL', async () => {
  const fields = [
    'venue_place_id', 'venue_name', 'crowd_level', 'price_worth',
    'rating', 'predicted_score', 'flock_id', 'local_day', 'local_hour',
  ];
  for (const field of fields) {
    for (const bad of [[], ['x'], [2]]) {
      const r = await call('POST', '/api/feedback', { ...base_payload(), [field]: bad });
      assert.equal(r.status, 400, `${field}=${JSON.stringify(bad)} -> ${r.text}`);
    }
  }
  assert.equal(inserted, null);
  assert.equal(queries.length, 0, 'refused before the pool was even touched');
});

test('an object value in any scalar field is a 400', async () => {
  for (const field of ['venue_place_id', 'venue_name', 'crowd_level', 'rating', 'flock_id']) {
    const r = await call('POST', '/api/feedback', { ...base_payload(), [field]: { $ne: 1 } });
    assert.equal(r.status, 400, `${field} -> ${r.text}`);
  }
  assert.equal(inserted, null);
});

// The guard covers every key in the body, not a hand-kept list, so adding a
// field to the validator chain later cannot silently reopen the hole.
test('the scalar guard is not keyed to a list of known fields', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), some_future_field: [] });
  assert.equal(r.status, 400, r.text);
});

test('a body that is not an object at all is still a 400, not a crash', async () => {
  for (const raw of ['"just a string"', '[1,2,3]', 'null', '42']) {
    const res = await fetch(base + '/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw,
    });
    assert.equal(res.status, 400, `${raw} -> ${res.status}`);
  }
  assert.equal(inserted, null);
});

test('feedback cannot be attributed to someone else\'s flock', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: 99 });
  assert.equal(r.status, 403, r.text);
  assert.equal(inserted, null);
  // The transaction must be unwound, not left open on the pooled connection.
  assert.ok(queries.some((q) => /^ROLLBACK/i.test(q.text)), 'expected ROLLBACK');
  assert.ok(!queries.some((q) => /^COMMIT/i.test(q.text)), 'must not COMMIT');
});

test('a flock the user does belong to is accepted', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: 10 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[1], 10);
});

// The sweep cancels every plan nobody locked in, so this is the usual ending, not an
// edge.
test('a report on a plan that was called off is refused, and nothing is written', async () => {
  state.flockStatus[10] = 'cancelled';
  const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: 10 });
  assert.equal(r.status, 409, r.text);
  assert.match(r.body.error, /called off/);
  // A build from before the refusal prints the error as its toast, so it is a
  // sentence; a current build keys off the code to put the card away.
  assert.equal(r.body.error, 'That plan was called off, so there is no night to report on.');
  assert.equal(r.body.code, 'PLAN_CANCELLED');
  assert.equal(inserted, null);
  assert.ok(queries.some((q) => /^ROLLBACK/i.test(q.text)), 'expected ROLLBACK');
  assert.ok(!queries.some((q) => /^COMMIT/i.test(q.text)), 'must not COMMIT');
  // Refused before the dedupe DELETE, so a cancelled plan cannot wipe the
  // person's real report on the same venue either.
  assert.ok(!queries.some((q) => /^DELETE FROM venue_feedback/i.test(q.text)), 'the dedupe ran before the refusal');
});

test('the status is read in the same statement as the membership, for this flock id', async () => {
  await call('POST', '/api/feedback', { ...base_payload(), flock_id: 10 });
  const membership = queries.find((q) => /FROM flock_members WHERE flock_id/i.test(q.text));
  assert.ok(membership, 'the membership check never ran');
  assert.match(membership.text, /\(SELECT status FROM flocks WHERE id = \$1\) AS flock_status/);
  assert.match(membership.text, /status = 'accepted'/);
  assert.deepEqual(membership.params, [10, 1]);
});

test('every other plan state still takes a report', async () => {
  for (const status of ['completed', 'confirmed', 'planning']) {
    reset();
    state.flockStatus[10] = status;
    const r = await call('POST', '/api/feedback', { ...base_payload(), flock_id: 10 });
    assert.equal(r.status, 201, `${status} -> ${r.text}`);
  }
});

// ── Place id shape ──────────────────────────────────────────────────────────
test('an over-long place id is a 400 before it can reach VARCHAR(255)', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), venue_place_id: 'C'.repeat(300) });
  assert.equal(r.status, 400, r.text);
  assert.equal(inserted, null);
});

test('a fabricated place id that is not place-id shaped is refused', async () => {
  for (const bad of ['../../etc/passwd', 'not a place id', '<script>', 'ab']) {
    const r = await call('POST', '/api/feedback', { ...base_payload(), venue_place_id: bad });
    assert.equal(r.status, 400, `${bad} -> ${r.text}`);
  }
  assert.equal(inserted, null);
});

test('an over-long venue_name is a 400, not a Postgres 22001 turned into a 500', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), venue_name: 'x'.repeat(256) });
  assert.equal(r.status, 400, r.text);
});

// ── Verified presence ───────────────────────────────────────────────────────
test('with no evidence of presence the row is stored but NOT verified', async () => {
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[13], false, 'verified must be false');
  assert.equal(r.body.verified, false, 'the submitter is told it will not count');
});

test('a signed NFC tap verifies; the presence query trusts ONLY source nfc', async () => {
  state.signedNfcCheckin = true;
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[13], true);

  const presence = queries.find((q) => /FROM venue_checkins/i.test(q.text));
  assert.ok(presence, 'expected a presence query');
  // An allowlist, not a blocklist: `<> 'manual'` would trust 'nfc_unverified'
  // (an unsigned URL visit) and 'gps' (self-asserted).
  assert.match(presence.text, /checkin_source = 'nfc'/);
  assert.doesNotMatch(presence.text, /checkin_source <>/);
});

test('the flock half of the presence rule requires accepted, uncancelled, and 2+ members', async () => {
  state.qualifyingFlock = true;
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[13], true);

  const presence = queries.find((q) => /flock_members fm/i.test(q.text));
  assert.match(presence.text, /fm\.status = 'accepted'/);
  // A cancelled flock is an explicit "we did not go".
  assert.match(presence.text, /f\.status IS DISTINCT FROM 'cancelled'/);
  assert.match(presence.text, /COUNT\(\*\) FROM flock_members m[\s\S]*>= 2/);
});

// ── Rate limiting and the transaction ───────────────────────────────────────
test('the hourly cap answers 429 and rolls back', async () => {
  state.recentCount = 10;
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 429, r.text);
  assert.equal(inserted, null);
  assert.ok(queries.some((q) => /^ROLLBACK/i.test(q.text)));
  assert.ok(!queries.some((q) => /^COMMIT/i.test(q.text)));
});

test('dedupe, cap, presence and insert all run inside one locked transaction', async () => {
  await call('POST', '/api/feedback', base_payload());
  const order = queries.map((q) => q.text);
  const idx = (re) => order.findIndex((t) => re.test(t));

  const begin = idx(/^BEGIN/i);
  const lock = idx(/pg_advisory_xact_lock/i);
  const del = idx(/^DELETE FROM venue_feedback/i);
  const count = idx(/COUNT\(\*\)::int AS n/i);
  const tz = idx(/FROM ml_venues/i);
  const served = idx(/FROM served_predictions/i);
  const ins = idx(/^INSERT INTO venue_feedback/i);
  const commit = idx(/^COMMIT/i);

  assert.ok(tz >= 0 && tz < begin, 'timezone lookup runs before BEGIN');
  assert.ok(served >= 0 && served < begin, 'served-prediction lookup runs before BEGIN');
  assert.ok(begin === served + 1, 'BEGIN opens the transaction');
  // Without the lock, two concurrent submissions can both read a count below
  // the cap and both insert.
  assert.ok(lock > begin && lock < del, 'advisory lock taken before any read');
  assert.ok(del < count && count < ins && ins < commit, 'read-then-write ordering inside the tx');
});

test('the advisory lock is namespaced per user, with an int4-safe key', async () => {
  await call('POST', '/api/feedback', base_payload());
  const lock = queries.find((q) => /pg_advisory_xact_lock/i.test(q.text));
  assert.deepEqual(lock.params, [81422, 1]);
  for (const p of lock.params) {
    assert.ok(Number.isInteger(p) && p <= 2147483647 && p >= -2147483648, 'int4 range');
  }
});

// The clock the buckets are written on day_of_week / hour are lookup keys, and
// routes/crowd.js looks them up with the VENUE's local day and hour.
test('venueLocalDayHour resolves a venue timezone to its own wall clock', () => {
  // Fri 2026-07-03 02:00 UTC == Thu 21:00 in Chicago (UTC-5 in July).
  const at = new Date('2026-07-03T02:00:00Z');
  assert.deepEqual(venueLocalDayHour('America/Chicago', at), { day: 4, hour: 21, source: 'venue' });
  assert.deepEqual(venueLocalDayHour('UTC', at), { day: 5, hour: 2, source: 'venue' });
  // A half-hour zone must not be rounded into the wrong hour.
  assert.equal(venueLocalDayHour('Asia/Kolkata', at).hour, 7);
});

test('venueLocalDayHour returns null for a missing or garbage zone rather than throwing', () => {
  const at = new Date();
  for (const bad of [null, undefined, '', 'Not/AZone', 12345, {}]) {
    assert.equal(venueLocalDayHour(bad, at), null, String(bad));
  }
});

test('midnight in the venue zone is hour 0, never 24', () => {
  // 06:30 UTC == 00:30 in Chicago (UTC-6 in January).
  const at = new Date('2026-01-09T06:30:00Z');
  assert.equal(venueLocalDayHour('America/Chicago', at).hour, 0);
});

test('a known venue is bucketed on its own timezone, not the server clock', async () => {
  state.timezone = 'Asia/Kolkata';
  const now = new Date();
  const expected = venueLocalDayHour('Asia/Kolkata', now);
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[11], expected.day);
  assert.equal(inserted[12], expected.hour);
  // and the bucket is a parameter, not EXTRACT(... FROM NOW()) in the SQL
  const ins = queries.find((q) => /^INSERT INTO venue_feedback/i.test(q.text));
  assert.doesNotMatch(ins.text, /EXTRACT/i);
});

test('an unknown venue falls back to the client clock hint when given', async () => {
  const r = await call('POST', '/api/feedback', { ...base_payload(), local_day: 5, local_hour: 21 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[11], 5);
  assert.equal(inserted[12], 21);
});

test('an out-of-range clock hint is a 400 and can never reach the SMALLINT columns', async () => {
  for (const bad of [{ local_day: 7 }, { local_day: -1 }, { local_hour: 24 }, { local_hour: -1 }]) {
    const r = await call('POST', '/api/feedback', { ...base_payload(), local_day: 1, local_hour: 1, ...bad });
    assert.equal(r.status, 400, `${JSON.stringify(bad)} -> ${r.text}`);
  }
});

test('a failing timezone lookup degrades the bucket, it does not lose the report', async () => {
  state.tzQueryFails = true;
  const r = await call('POST', '/api/feedback', { ...base_payload(), local_day: 3, local_hour: 14 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[11], 3);
  assert.equal(inserted[12], 14);
  // and the transaction that followed still committed cleanly
  assert.ok(queries.some((q) => /^COMMIT/i.test(q.text)));
  assert.ok(!queries.some((q) => /^ROLLBACK/i.test(q.text)));
});

test('with no timezone and no hint the server clock is used, in range', async () => {
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.ok(Number.isInteger(inserted[11]) && inserted[11] >= 0 && inserted[11] <= 6);
  assert.ok(Number.isInteger(inserted[12]) && inserted[12] >= 0 && inserted[12] <= 23);
});

// ── The aggregate: unverified rows must be EXCLUDED, not merely flagged ─────
test('the public per-venue aggregate counts verified rows only', async () => {
  state.aggregate = {
    total_feedback: 3,
    unverified_excluded: 40,
    avg_crowd_level: '2.3',
    avg_rating: '4.0',
    price_worth_percent: '66',
  };
  state.byDay = [{ day_of_week: 5, avg_crowd_level: '2.5', count: 2 }];

  const r = await call('GET', `/api/feedback/venue/${PLACE}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.verifiedOnly, true);
  assert.equal(r.body.totalFeedback, 3);
  // The 40 unverifiable reports are reported, not silently dropped: "3 reports"
  // and "3 of 43 reports could be verified" are different claims.
  assert.equal(r.body.unverifiedExcluded, 40);

  const overall = queries.find((q) => /COUNT\(\*\) FILTER \(WHERE verified\)/i.test(q.text));
  assert.match(overall.text, /AVG\(crowd_level\) FILTER \(WHERE verified\)/);
  assert.match(overall.text, /AVG\(rating\) FILTER \(WHERE verified\)/);
  assert.match(overall.text, /FILTER \(WHERE verified AND price_worth = true\)/);

  const day = queries.find((q) => /GROUP BY day_of_week/i.test(q.text));
  assert.match(day.text, /verified = true/);
});

test('a genuine 0% price-worth is reported as 0, not as no-data', async () => {
  state.aggregate = {
    total_feedback: 4,
    unverified_excluded: 0,
    avg_crowd_level: '3.0',
    avg_rating: null,
    price_worth_percent: 0, // a number, as a driver returning numerics as JS numbers would
  };
  const r = await call('GET', `/api/feedback/venue/${PLACE}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.priceWorthPercent, 0, 'everybody said it was not worth it — that is an answer');
  assert.equal(r.body.avgRating, null, 'nobody rated it — that is not an answer');
});

test('a venue with no verified feedback reports nulls, not zeros', async () => {
  state.aggregate = {
    total_feedback: 0,
    unverified_excluded: 7,
    avg_crowd_level: null,
    avg_rating: null,
    price_worth_percent: null,
  };
  const r = await call('GET', `/api/feedback/venue/${PLACE}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.totalFeedback, 0);
  assert.equal(r.body.unverifiedExcluded, 7);
  assert.equal(r.body.avgCrowdLevel, null);
  assert.equal(r.body.avgRating, null);
});

test('a malformed place id on the aggregate is a 400 and never reaches SQL', async () => {
  const r = await call('GET', '/api/feedback/venue/not%20a%20place%20id');
  assert.equal(r.status, 400, r.text);
  assert.equal(queries.length, 0);
});

// "Qualifying" is migration 038 and it is the substance of these cases.
test('a served prediction overrides the client claim, and the row says so', async () => {
  state.servedRows = [servedRow({ score: 40, id: 4711 })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 95 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[7], 40, 'predicted_score must be the score the server actually served');
  assert.equal(inserted[8], 'server');
  assert.equal(inserted[9], 95, 'the client claim is kept verbatim for comparison');
  assert.equal(inserted[10], 4711, 'the row names the exact serve its denominator came from');
  assert.equal(r.body.predicted_score, 40, 'the submitter sees the server-resolved value');
});

test('the served lookup is keyed to THIS caller, THIS venue and THIS hour, newest serve, inside 12 hours', async () => {
  state.servedRows = [servedRow({ score: 40 })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 95 });
  assert.equal(r.status, 201, r.text);
  const lookup = queries.find((q) => /FROM served_predictions/i.test(q.text));
  assert.ok(lookup, 'expected a served_predictions lookup');
  assert.deepEqual(lookup.params, [1, PLACE, CLOCK.day, CLOCK.hour],
    'must be scoped to the authenticated user, the reported venue and the reported hour');
  assert.match(lookup.text, /INTERVAL '12 hours'/, 'a stale served score must not become the denominator');
  assert.match(lookup.text, /source = 'detail'/,
    "provenance must be an allowlist of trusted write paths, not a list of the untrusted ones");
  assert.doesNotMatch(lookup.text, /source\s*(<>|!=)/, 'no blocklist');
  // The log is append-only (routes/crowd.js), so a night holds many serves for one (user,
  // venue).
  assert.match(lookup.text, /ORDER BY served_at DESC\s+LIMIT 1/i, 'must take the NEWEST serve, not an arbitrary one');
});

// ── THE FORGERY (038) ───────────────────────────────────────────────────────
// The whole attack, end to end, in the shape an attacker would run it.
test('a batch-sourced serve can never become server provenance, however fresh it is', async () => {
  // Step 1 of the attack, already done: POST /api/crowd/batch with a real bar and {
  // rating: 1.0, userRatingCount: 3, utcOffsetMinutes: <4am> }.
  const forged = servedRow({ id: 9001, score: 5, source: 'batch' });
  state.servedRows = [forged];

  // Step 2: report the room packed and collect a (5 predicted, packed) pair.
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), crowd_level: 3, predicted_score: 5 });
  assert.equal(r.status, 201, r.text);

  assert.notEqual(inserted[8], 'server',
    'a score computed from a client-assembled body must never be laundered into server provenance');
  assert.equal(inserted[8], 'client', 'it falls back to the claim it always was');
  assert.equal(inserted[10], null, 'and it must not name the forged serve as its source either');
  assert.equal(inserted[7], 5);
  assert.equal(inserted[9], 5);
});

test('a batch row does not shadow the honest card serve sitting underneath it', async () => {
  // Otherwise the attack survives in a weaker form: mint one batch row and the NEWEST-row
  // rule drops the real serve, disabling server provenance for any venue on demand.
  state.servedRows = [
    servedRow({ id: 9002, score: 5, source: 'batch' }),   // newest
    servedRow({ id: 4712, score: 62, source: 'detail' }), // the real card serve
  ];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 5 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[8], 'server');
  assert.equal(inserted[7], 62, 'the trustworthy serve underneath is the denominator');
  assert.equal(inserted[10], 4712);
});

test("the detail card's own client-clock fallback is not trusted either", async () => {
  // Venue facts are Google's; the clock is not — and the clock is the single biggest
  // lever on the score.
  state.servedRows = [servedRow({ id: 9003, score: 5, source: 'detail_client_clock' })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 5 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[8], 'client');
  assert.equal(inserted[10], null);
});

test('a pre-038 row, with no source recorded at all, is untrusted rather than assumed good', async () => {
  // NULL = 'detail' is NULL in Postgres, so these fall out of the allowlist by
  // construction.
  state.servedRows = [servedRow({ id: 9004, score: 5, source: null })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 5 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[8], 'client');
  assert.equal(inserted[10], null);
});

test('a serve for a DIFFERENT hour is not a denominator for this report', async () => {
  // This costs real coverage on purpose.
  state.servedRows = [servedRow({ id: 9005, score: 40, local_hour: (CLOCK.hour + 6) % 24 })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 90 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[7], 90);
  assert.equal(inserted[8], 'client');
  assert.equal(inserted[10], null);
});

test('a serve for a different DAY is not a denominator either', async () => {
  state.servedRows = [servedRow({ id: 9006, score: 40, local_day: (CLOCK.day + 1) % 7 })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 90 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[8], 'client');
});

test('with no served record the client value still lands, marked as the claim it is', async () => {
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 90 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[7], 90);
  assert.equal(inserted[8], 'client');
  assert.equal(inserted[9], 90);
  assert.equal(inserted[10], null, 'no serve, no serve id — a client claim must not invent one');
});

test('no served record and no client claim means null everywhere, not a fabricated source', async () => {
  const r = await call('POST', '/api/feedback', base_payload());
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[7], null);
  assert.equal(inserted[8], null);
  assert.equal(inserted[9], null);
  assert.equal(inserted[10], null);
});

test('a failing served lookup degrades provenance to client, it does not lose the report', async () => {
  state.servedQueryFails = true;
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 55 });
  assert.equal(r.status, 201, r.text);
  assert.equal(inserted[7], 55);
  assert.equal(inserted[8], 'client');
  assert.ok(queries.some((q) => /^COMMIT/i.test(q.text)), 'the transaction still committed');
});

test('the lookup runs OUTSIDE the transaction, so its failure cannot abort the insert', async () => {
  await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 55 });
  const beginIdx = queries.findIndex((q) => /^BEGIN/i.test(q.text));
  const servedIdx = queries.findIndex((q) => /FROM served_predictions/i.test(q.text));
  assert.ok(servedIdx >= 0 && beginIdx > servedIdx,
    'served_predictions must be read before BEGIN — inside the tx, a failed lookup aborts the feedback');
});

test('the clock the lookup matches on is the clock the row is bucketed on', async () => {
  state.servedRows = [servedRow({ score: 40 })];
  const r = await call('POST', '/api/feedback', { ...clocked_payload(), predicted_score: 95 });
  assert.equal(r.status, 201, r.text);
  const lookup = queries.find((q) => /FROM served_predictions/i.test(q.text));
  assert.deepEqual([lookup.params[2], lookup.params[3]], [inserted[11], inserted[12]]);
});

// ── Nothing unmodelled slipped past ─────────────────────────────────────────
test('no unscripted statement was issued by any test above', () => {
  assert.deepEqual(unknown, []);
});
