// Run: node --test (from backend/)
process.env.JWT_SECRET = 'user-search-ranking-test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { Client } = require('pg');
const { realDb } = require('./helpers/toRealDb');

const db = realDb('userSearchRanking');

// Deliberately far above every seeded row.
const CALLER_ID = 9999;

// The route destructures `authenticate` at require time, so the stub has to be installed
// before routes/users.js is loaded.
const pool = require('../config/database');
const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => {
  req.user = { id: CALLER_ID, name: 'Caller', role: 'user' };
  next();
};

let client;
let base;

// The route's own pool, redirected. Anything the route asks for is asked of the
// embedded server verbatim; nothing is interpreted on the way past.
const realQuery = pool.query;

const usersRouter = require('../routes/users');
const { resetSearchProbeBudget } = usersRouter.__testing;

test.before(async () => {
  await db.open();
  client = new Client({ connectionString: db.url });
  await client.connect();

  // Only the columns this route reads. A wider table would not make the test
  // stronger and would make it a duplicate of the schema.
  await client.query(`CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    profile_image_url TEXT,
    is_banned BOOLEAN DEFAULT FALSE
  )`);
  await client.query(`CREATE TABLE user_blocks (
    blocker_id INTEGER NOT NULL,
    blocked_id INTEGER NOT NULL
  )`);

  pool.query = (text, params) => client.query(text, params);

  const app = express();
  app.use(express.json());
  app.use('/api/users', usersRouter);
  base = await db.serve(app);
});

test.after(async () => {
  pool.query = realQuery;
  if (client) await client.end().catch(() => {});
  await db.stop(pool);
});

test.beforeEach(async () => {
  resetSearchProbeBudget();
  await client.query('TRUNCATE users RESTART IDENTITY');
  await client.query('TRUNCATE user_blocks');
});

async function seed(names) {
  for (const n of names) {
    await client.query('INSERT INTO users (name) VALUES ($1)', [n]);
  }
}

async function search(q) {
  const res = await fetch(`${base}/api/users/search?q=${encodeURIComponent(q)}`);
  const body = await res.json();
  return { status: res.status, names: (body.users || []).map((u) => u.name), body };
}

test('the exact name is first, even when twenty other rows matched before it', async () => {
  // Ann is inserted LAST on purpose.
  const crowd = [];
  for (let i = 0; i < 20; i++) crowd.push(`Joanna Number ${i}`);
  await seed([...crowd, 'Ann']);

  const { status, names } = await search('Ann');
  assert.equal(status, 200);
  assert.equal(names[0], 'Ann',
    'searching a friend\'s exact name did not put that friend first');
  assert.ok(names.includes('Ann'));
});

test('the buckets are exact, then starts-with, then contains', async () => {
  await seed(['Roseanne Carter', 'Annabel Yu', 'Ann', 'Deanna Ross']);
  const { names } = await search('ann');

  assert.equal(names[0], 'Ann', 'the whole-name match is not first');
  assert.equal(names[1], 'Annabel Yu', 'a name STARTING with the term is not second');
  // The remaining two only contain it, and inside that bucket the shorter name
  // is the closer match.
  assert.deepEqual(names.slice(2), ['Deanna Ross', 'Roseanne Carter']);
});

test('the ranking is case-insensitive on both sides, so SHOUTING still ranks first', async () => {
  await seed(['Joanna Reyes', 'noor haddad']);
  const { names } = await search('NOOR HADDAD');
  assert.equal(names[0], 'noor haddad');
});

test('the same search twice gives the same twenty rows, in the same order', async () => {
  // Rows sharing a bucket AND a length are broken by name and then id.
  const names = [];
  for (let i = 0; i < 40; i++) names.push(`Sam Person ${String(i).padStart(2, '0')}`);
  await seed(names);

  const a = await search('sam');
  const b = await search('sam');
  assert.equal(a.names.length, 20);
  assert.deepEqual(a.names, b.names);
});

// The non-breaking space is an escape because sourceHealth refuses a literal one.
for (const [what, accounts, term, found] of [
  ['a doubled space still finds them', ['John Smith'], 'John  Smith', ['John Smith']],
  ['a non-breaking space still finds them', ['John Smith'], 'John\u00A0Smith', ['John Smith']],
  ['a full-width name still finds them', ['Daniel'], 'Ｄａｎｉｅｌ', ['Daniel']],
  ['leading and trailing space is not part of the name', ['Maya Okafor'], '   Maya   ', ['Maya Okafor']],
  ['a percent sign is not a wildcard', ['Alice', 'Bob', 'Carol'], '%', []],
  ['an underscore is not a wildcard', ['Alice', 'Bob', 'A_lice'], 'A_l', ['A_lice']],
  ['a backslash does not break the pattern', ['Back\\slash'], 'Back\\slash', ['Back\\slash']],
]) {
  test(what, async () => {
    await seed(accounts);
    assert.deepEqual((await search(term)).names, found);
  });
}

test('the caller, banned accounts and blocked pairs are still absent, and still are not ranked in', async () => {
  await client.query(`INSERT INTO users (id, name) VALUES (${CALLER_ID}, 'Ann Caller')`);
  await client.query("INSERT INTO users (id, name, is_banned) VALUES (2, 'Ann Banned', TRUE)");
  await client.query("INSERT INTO users (id, name) VALUES (3, 'Ann Blocked')");
  await client.query("INSERT INTO users (id, name) VALUES (4, 'Ann Blocker')");
  await client.query("INSERT INTO users (id, name) VALUES (5, 'Ann Visible')");
  // One direction each: the caller blocked 3, and 4 blocked the caller.
  await client.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${CALLER_ID}, 3), (4, ${CALLER_ID})`);

  const { names } = await search('Ann');
  assert.deepEqual(names, ['Ann Visible'],
    'a hidden account came back once the rows were sorted');
});

test('an exact-name match that is banned does not get promoted to the top of the list', async () => {
  await client.query("INSERT INTO users (id, name, is_banned) VALUES (2, 'Ann', TRUE)");
  await client.query("INSERT INTO users (id, name) VALUES (5, 'Annabel')");
  const { names } = await search('Ann');
  assert.deepEqual(names, ['Annabel']);
});

test('a term nobody matches is an empty list and not an error', async () => {
  await seed(['Alice', 'Bob']);
  const { status, body } = await search('zzzzzz-nobody');
  assert.equal(status, 200);
  assert.deepEqual(body, { users: [] });
});
