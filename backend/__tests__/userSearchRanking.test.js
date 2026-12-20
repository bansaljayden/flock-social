// Run: node --test (from backend/)
process.env.JWT_SECRET = 'user-search-ranking-test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { Client } = require('pg');
const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('userSearchRanking');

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
let pg;
let dataDir;
let base;
let server;

// The route's own pool, redirected. Anything the route asks for is asked of the
// embedded server verbatim; nothing is interpreted on the way past.
const realQuery = pool.query;

const usersRouter = require('../routes/users');
const { resetSearchProbeBudget } = usersRouter.__testing;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-usersearch-pg-'));
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'userSearchRanking', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  client = new Client({
    host: '127.0.0.1', port: PG_PORT, user: 'postgres', password: 'postgres', database: 'postgres',
  });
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
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  }));
});

test.after(async () => {
  pool.query = realQuery;
  if (server) await new Promise((resolve) => server.close(resolve));
  if (client) await client.end().catch(() => {});
  if (pg) await pg.stop().catch(() => {});
  removeTempDir(dataDir, 'userSearchRanking');
  await pool.end().catch(() => {});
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


test('a doubled space still finds them, because it is the same name on screen', async () => {
  await seed(['John Smith']);
  const { names } = await search('John  Smith');
  assert.deepEqual(names, ['John Smith']);
});

test('a non-breaking space still finds them, because a phone keyboard inserts one', async () => {
  await seed(['John Smith']);
  // Written as an escape on purpose: a literal U+00A0 is invisible in every
  // editor, and __tests__/sourceHealth.test.js refuses one in backend source.
  const { names } = await search('John\u00A0Smith');
  assert.deepEqual(names, ['John Smith']);
});

test('a full-width name still finds them, because a keyboard layout can type one', async () => {
  await seed(['Daniel']);
  const { names } = await search('Ｄａｎｉｅｌ');
  assert.deepEqual(names, ['Daniel'], 'NFKC folding is not being applied to the term');
});

test('leading and trailing space is not part of the name', async () => {
  await seed(['Maya Okafor']);
  const { names } = await search('   Maya   ');
  assert.deepEqual(names, ['Maya Okafor']);
});


test('a percent sign is a character somebody typed, not a wildcard', async () => {
  // The regression this guards: `q=%` built '%%%' and returned twenty arbitrary accounts.
  await seed(['Alice', 'Bob', 'Carol']);
  const { names } = await search('%');
  assert.deepEqual(names, [], 'a percent sign is still being read as a wildcard');
});

test('an underscore is a character somebody typed, not a single-character wildcard', async () => {
  await seed(['Alice', 'Bob', 'A_lice']);
  const { names } = await search('A_l');
  assert.deepEqual(names, ['A_lice']);
});

test('a backslash does not break the pattern or the ranking', async () => {
  await seed(['Back\\slash']);
  const { names } = await search('Back\\slash');
  assert.deepEqual(names, ['Back\\slash']);
});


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
