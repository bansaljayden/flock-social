// The two-question survey: who is asked, one answer each, changing it, putting it off, and the console's counts.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const { listen } = require('./helpers/testServer');
const realDb = require('./helpers/realDb');

const db = realDb('outingSurveyRealDb');
process.env.JWT_SECRET = 'test-secret-for-outing-survey';

let pool;
let server;
let base;
let signUserToken;
let seq = 0;

test.before(async () => {
  pool = await db.start();
  ({ signUserToken } = require('../middleware/auth'));
  const app = express();
  app.use(express.json());
  app.use('/api/survey', require('../routes/survey'));
  server = http.createServer(app);
  base = await listen(server);
});
test.after(() => db.stop(server));
test.beforeEach(async () => {
  process.env.FLOCK_SURVEY = 'on';
  await pool.query('DELETE FROM users WHERE id > 0');
});

async function user(days, { role = 'user' } = {}) {
  seq += 1;
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, role, created_at)
     VALUES ($1, 'x', 'Person', true, $2, NOW() - $3 * INTERVAL '1 day') RETURNING *`,
    [`survey${seq}@example.com`, role, days]
  );
  return { ...u, token: signUserToken(u) };
}
async function call(method, path, who, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${who.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const read = async (who) => (await call('GET', '/api/survey', who)).body;
const answer = (who, before, last, more) => call('POST', '/api/survey', who, { before, last_month: last, ...more });
const results = () => require('../services/outingSurvey').surveyResults();

test('everybody is asked, new accounts too, and only while it is on', async () => {
  const old = await user(32);
  const fresh = await user(0);
  const owner = await user(90, { role: 'venue_owner' });
  assert.deepStrictEqual(await read(old), { state: 'open', ask: true });
  assert.deepStrictEqual(await read(fresh), { state: 'open', ask: true });
  assert.deepStrictEqual(await read(owner), { state: 'closed', ask: false });
  assert.strictEqual((await answer(fresh, 1, 2)).status, 201);
  assert.strictEqual((await answer(owner, 1, 2)).status, 409);
  assert.strictEqual((await call('GET', '/api/survey')).status, 401);
  process.env.FLOCK_SURVEY = 'true';
  assert.deepStrictEqual(await read(old), { state: 'closed', ask: false });
  assert.strictEqual((await answer(old, 1, 2)).status, 409);
});

test('one answer each, and the first one stands', async () => {
  const a = await user(40);
  assert.strictEqual((await answer(a, 0, 5)).status, 201);
  assert.strictEqual((await answer(a, 9, 9)).status, 409);
  assert.deepStrictEqual(await read(a), { state: 'answered', ask: false });
  assert.deepStrictEqual((await results()).pairs, [{ before: 0, last_month: 5, people: 1 }]);
});

test('an answer is changed only by its own account, only when that is asked for, and stays one answer', async () => {
  const a = await user(40);
  const b = await user(40);
  const owner = await user(90, { role: 'venue_owner' });
  await answer(a, 0, 5);
  await answer(b, 1, 1);
  for (const again of [false, 'true', 1, null]) assert.strictEqual((await answer(a, 9, 9, { again })).status, 409, String(again));
  assert.strictEqual((await answer(a, 2, 3, { again: true })).status, 201);
  assert.strictEqual((await answer(owner, 2, 3, { again: true })).status, 409);
  assert.strictEqual((await answer(a, -1, 3, { again: true })).status, 400);
  assert.deepStrictEqual((await results()).pairs, [{ before: 1, last_month: 1, people: 1 }, { before: 2, last_month: 3, people: 1 }]);
  process.env.FLOCK_SURVEY = 'off';
  assert.strictEqual((await answer(a, 4, 4, { again: true })).status, 409);
});

test('a number that is not a count is refused', async () => {
  const a = await user(40);
  for (const bad of [-1, 100, 1.5, '3', null, [2], undefined]) {
    assert.strictEqual((await answer(a, bad, 2)).status, 400, String(bad));
    assert.strictEqual((await answer(a, 2, bad)).status, 400, String(bad));
  }
});

test('Not now brings it back once, a week later, and the answer still goes in', async () => {
  const a = await user(40);
  const aWeekOn = () => pool.query("UPDATE outing_survey SET put_off_at = put_off_at - INTERVAL '8 days'");
  await call('POST', '/api/survey/later', a);
  assert.deepStrictEqual(await read(a), { state: 'open', ask: false });
  await aWeekOn();
  assert.deepStrictEqual(await read(a), { state: 'open', ask: true });
  await call('POST', '/api/survey/later', a);
  await aWeekOn();
  assert.deepStrictEqual(await read(a), { state: 'open', ask: false });
  assert.strictEqual((await answer(a, 1, 1)).status, 201);
});

test('the console counts answers, and a deleted account takes its answer with it', async () => {
  const people = [await user(40), await user(50), await user(60), await user(70), await user(5)];
  const none = { answered: 0, before: null, last_month: null };
  assert.deepStrictEqual(await results(), {
    on: true, asked: 5, answered: 0, more: 0, same: 0, fewer: 0, averageBefore: null, averageLastMonth: null, hadAMonth: none, pairs: [],
  });
  await answer(people[0], 1, 4);
  await answer(people[1], 1, 4);
  await answer(people[2], 3, 2);
  await answer(people[4], 1, 1);
  const r = await results();
  assert.deepStrictEqual(r, {
    on: true, asked: 5, answered: 4, more: 2, same: 1, fewer: 1, averageBefore: 1.5, averageLastMonth: 2.8,
    hadAMonth: { answered: 3, before: 1.7, last_month: 3.3 },
    pairs: [{ before: 1, last_month: 1, people: 1 }, { before: 1, last_month: 4, people: 2 }, { before: 3, last_month: 2, people: 1 }],
  });
  await pool.query('DELETE FROM users WHERE id = $1', [people[2].id]);
  assert.strictEqual((await results()).answered, 3);
});
