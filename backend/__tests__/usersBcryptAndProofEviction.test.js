// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests';

// The two libraries, by name, so the parity matrix below is unambiguous about
// which one wrote a hash and which one read it.
const bcryptjs = require('bcryptjs');
const bcryptNative = require('bcrypt');

const BACKEND = path.join(__dirname, '..');
const usersSrc = fs.readFileSync(path.join(BACKEND, 'routes', 'users.js'), 'utf8')
  .replace(/\r\n/g, '\n');

const pool = require('../config/database');
const realQuery = pool.query;
const realConnect = pool.connect;

const usersRouter = require('../routes/users');
const {
  proofFailures, attemptLimiter, ATTEMPT_MAX_KEYS, ATTEMPT_LOW_WATER, SALT_ROUNDS,
} = usersRouter.__testing;

// Fixture Cheap rounds: this is a test, and the cost factor is not what parity is about
// (the prefix and the digest are).
const PASSWORD = 'CorrectHorse1';
const WRONG = 'WrongHorse1';

function reHash(prefix) {
  const written = bcryptjs.hashSync(PASSWORD, 4);
  return prefix + written.slice(4);
}

// The two revisions this application can actually hold.
const HASHES = {
  '$2a$': reHash('$2a$'),
  '$2b$': reHash('$2b$'),
};

let USER;
let served;

function reset(hash = HASHES['$2b$']) {
  USER = {
    id: 1, email: 'alice@example.com', name: 'Alice', role: 'user', email_verified: true,
    is_banned: false, banned_at: null, token_version: 0, password: hash,
    phone: null, interests: [], bio: null, profile_image_url: null,
    venmo_username: null, cashapp_cashtag: null, zelle_identifier: null,
    is_premium: false, oauth_provider: null, oauth_id: null, apple_refresh_token: null,
    terms_accepted_at: '2026-01-01T00:00:00Z', date_of_birth: '2008-05-01',
    reliability_score: '92.50', total_plans_joined: 0, total_plans_attended: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
  served = [];
  proofFailures.clearAll();
}
reset();

// Every SELECT against `users` keyed on the id answers with the fixture row; everything
// else answers empty.
function handle(text, params) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  served.push(flat);
  if (/^SELECT[\s\S]*FROM users WHERE id = \$1/i.test(flat)) {
    return { rows: Number(params?.[0]) === USER.id ? [USER] : [], rowCount: 1 };
  }
  return { rows: [], rowCount: 0 };
}

pool.query = async (text, params) => handle(typeof text === 'string' ? text : text.text, params);
pool.connect = async () => ({
  query: async (text, params) => handle(typeof text === 'string' ? text : text.text, params),
  release() {},
});

const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => server.close(resolve)));
test.after(() => {
  pool.query = realQuery;
  pool.connect = realConnect;
  return pool.end().catch(() => {});
});

function token() {
  return jwt.sign({ userId: USER.id, tv: USER.token_version }, process.env.JWT_SECRET);
}

async function req(method, url, { body, headers = {} } = {}) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token()}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text };
}

// The three proofs, each reduced to the one bit this file is about: did the
// compare accept the password? A 401 is a refusal. Anything else got past it.
const PROOFS = [
  {
    name: 'PUT /api/users/profile',
    ok: (password) => req('PUT', '/api/users/profile', { body: { current_password: password } }),
  },
  {
    name: 'GET /api/users/export',
    ok: (password) => req('GET', '/api/users/export', { headers: { 'X-Export-Password': password } }),
  },
  {
    name: 'DELETE /api/users/me',
    ok: (password) => req('DELETE', '/api/users/me', { body: { password } }),
  },
];


test('routes/users.js runs its password work on the native library, not the pure-JS one', () => {
  const requires = [...usersSrc.matchAll(/require\('(bcrypt(?:js)?)'\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(requires, ['bcrypt'],
    'routes/users.js must require the native `bcrypt`. It runs three compares and a hash, '
    + 'one of them repeatable at apiLimiter\'s ~200/min by anyone with an account, and '
    + '`bcryptjs` runs every round of that on the event loop.');
});

test('no request path is left on bcryptjs', () => {
  // Seed scripts and test fixtures may keep it — they are not on a request
  // path, and it is the rollback path for the hashes in production.
  const OFF_PATH = /^(scripts|seeds|__tests__)\b/;
  const dirs = ['routes', 'services', 'middleware', 'utils', 'sockets'];
  const offenders = [];
  for (const dir of dirs) {
    const abs = path.join(BACKEND, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).filter((n) => n.endsWith('.js'))) {
      const rel = `${dir}/${f}`;
      if (OFF_PATH.test(rel)) continue;
      const src = fs.readFileSync(path.join(abs, f), 'utf8');
      // Comments strip first: this file's own header quotes the library it left.
      if (/require\('bcryptjs'\)/.test(src.replace(/^\s*\/\/.*$/gm, ''))) offenders.push(rel);
    }
  }
  assert.deepStrictEqual(offenders, [],
    `these request-path files still block the event loop on bcryptjs: ${offenders.join(', ')}`);
});

// Hash parity, through this file's own routes The auth suite proved the matrix for the
// login compare.

for (const prefix of Object.keys(HASHES)) {
  test(`a ${prefix} hash written by bcryptjs still verifies on all three proofs`, async () => {
    for (const proof of PROOFS) {
      reset(HASHES[prefix]);
      const good = await proof.ok(PASSWORD);
      assert.notStrictEqual(good.status, 401,
        `${proof.name} rejected a correct password against a ${prefix} hash written by `
        + `bcryptjs — the swap is a lockout for every row carrying that prefix (${good.text})`);

      reset(HASHES[prefix]);
      const bad = await proof.ok(WRONG);
      assert.strictEqual(bad.status, 401,
        `${proof.name} accepted a WRONG password against a ${prefix} hash (${bad.text})`);
    }
  });
}

test('the hash this file WRITES is readable by the rollback library', async () => {
  // PUT /profile is the only place in the file that creates a hash.
  const written = await bcryptNative.hash(PASSWORD, SALT_ROUNDS);
  assert.strictEqual(await bcryptjs.compare(PASSWORD, written), true,
    'a hash written by the native library must verify under bcryptjs, or the rollback is a lockout');
  assert.strictEqual(await bcryptjs.compare(WRONG, written), false);
  assert.strictEqual(written.startsWith('$2b$'), true, 'unexpected prefix from the native library');
});

test('the native library does NOT read $2y or $2x, and nothing here can write one', () => {
  // RECORDED, because SECURITY-AUDIT-auth.md's round-5 parity table lists all four
  // prefixes as verifying under both libraries and that is not what this machine does.
  const relabel = (prefix, hash) => prefix + hash.slice(4);
  const base = bcryptjs.hashSync(PASSWORD, 4);

  assert.strictEqual(bcryptNative.compareSync(PASSWORD, relabel('$2a$', base)), true);
  assert.strictEqual(bcryptNative.compareSync(PASSWORD, relabel('$2b$', base)), true);
  assert.strictEqual(bcryptNative.compareSync(PASSWORD, relabel('$2y$', base)), false,
    'the native library learned to read $2y — update this test and the audit table together');

  // And the reason that is tolerable: every hash this codebase writes is $2b.
  assert.strictEqual(bcryptjs.hashSync(PASSWORD, 4).slice(0, 4), '$2b$');
  assert.strictEqual(bcryptNative.hashSync(PASSWORD, 4).slice(0, 4), '$2b$');
});

test('the edge cases that would have made the swap a silent lockout', async () => {
  const nul = 'abc def';
  const nulHash = bcryptjs.hashSync(nul, 4);
  assert.strictEqual(await bcryptNative.compare(nul, nulHash), true);
  assert.strictEqual(await bcryptNative.compare('abc', nulHash), false,
    'the native library truncated at the NUL byte — every password containing one is now guessable at its prefix');

  // bcrypt ignores everything past 72 bytes. Both libraries must ignore the
  // SAME 72, or a long password stops verifying.
  const long = 'L0ngPassword!'.repeat(8);
  const longHash = bcryptjs.hashSync(long, 4);
  assert.strictEqual(await bcryptNative.compare(long, longHash), true);
  assert.strictEqual(await bcryptNative.compare(long.slice(0, 72), longHash), true,
    'the two libraries disagree about where the 72-byte truncation falls');

  // Non-ASCII, because the byte length and the character length differ.
  const emoji = 'påsswörd🔥1A';
  assert.strictEqual(await bcryptNative.compare(emoji, bcryptjs.hashSync(emoji, 4)), true);

  // And a value that is not a hash at all is false, not a throw: the routes
  // hand user.password straight in.
  assert.strictEqual(await bcryptNative.compare(PASSWORD, 'notahash'), false);
});


// Count event-loop turns while N compares are in flight, the way the audit did.
async function turnsDuring(work) {
  let turns = 0;
  let running = true;
  const tick = () => { if (running) { turns += 1; setImmediate(tick); } };
  setImmediate(tick);
  const started = Date.now();
  const out = await work();
  running = false;
  return { turns, ms: Date.now() - started, out };
}

test('eight concurrent password proofs no longer take the only thread with them', async () => {
  // A5-1's exact request: an account the attacker owns, the password they know, PUT
  // /profile with nothing else in the body, repeated.
  const hash = bcryptjs.hashSync(PASSWORD, SALT_ROUNDS);
  const CONCURRENT = 8;
  const fanOut = (lib) => () => Promise.all(
    Array.from({ length: CONCURRENT }, () => lib.compare(PASSWORD, hash))
  );

  const pure = await turnsDuring(fanOut(bcryptjs));
  const native = await turnsDuring(fanOut(bcryptNative));

  for (const r of [...pure.out, ...native.out]) assert.strictEqual(r, true, 'sanity: both libraries agree');

  assert.ok(native.turns > pure.turns * 100,
    `${CONCURRENT} concurrent compares left the event loop ${native.turns} turns on the native `
    + `library against ${pure.turns} on bcryptjs (${native.ms} ms vs ${pure.ms} ms). Under 100x `
    + 'this file is back on the pure-JS key schedule and every route in the app queues '
    + 'behind a caller who knows their own password.');
  assert.ok(native.turns > 1000,
    `the loop only turned ${native.turns} times: the compares are running ON it`);
});

test('the repeat itself is answered, over and over, without the throttle firing', async () => {
  reset(HASHES['$2b$']);
  for (let i = 0; i < 12; i++) {
    const r = await PROOFS[0].ok(PASSWORD);
    assert.notStrictEqual(r.status, 429, 'the proof throttle fired on a CORRECT password');
    assert.notStrictEqual(r.status, 401, `the account's own password was refused: ${r.text}`);
  }
});


test('the attempt counters evict instead of clearing, and a flood cannot empty them', () => {
  const limiter = attemptLimiter({ limit: 5, windowMs: 15 * 60 * 1000 });
  const t0 = 1700000000000;

  // The victim: an account already throttled.
  for (let i = 0; i < 5; i++) limiter.record('victim', t0);
  assert.ok(limiter.lockedFor('victim', t0 + 1) > 0, 'sanity: the victim is throttled');

  // The flood: distinct keys, one failure each, well past the ceiling.
  for (let i = 0; i < ATTEMPT_MAX_KEYS + 5000; i++) limiter.record(`flood-${i}`, t0 + 10 + i);

  assert.ok(limiter.size() <= ATTEMPT_MAX_KEYS + 1,
    `the map is unbounded: it holds ${limiter.size()} against a ceiling of ${ATTEMPT_MAX_KEYS}`);
  assert.ok(limiter.size() >= ATTEMPT_LOW_WATER,
    `the flood emptied the throttle (${limiter.size()} entries left). A control that gets `
    + 'WEAKER the harder it is pushed is the anti-pattern this whole class of fix is about.');
  assert.ok(limiter.lockedFor('victim', t0 + 20 + ATTEMPT_MAX_KEYS) > 0,
    'the flood displaced the throttled entry — least-consumed-first must delete the '
    + "flooder's own one-hit entries before any spent counter");
});

test('no wholesale clear() survives on a live path in routes/users.js', () => {
  // Comments strip first: the block that documents the bug names the call it
  // removed, and prose is not a call site.
  const src = usersSrc.replace(/^\s*\/\/.*$/gm, '');
  const clears = src.split('\n').filter((l) => /hits\.clear\(\)/.test(l));
  assert.strictEqual(clears.length, 1,
    `hits.clear() appears ${clears.length} times in routes/users.js; it may exist only on the `
    + `test-only clearAll() export:\n${clears.map((l) => l.trim()).join('\n')}`);
  assert.ok(/clearAll\(\)\s*\{\s*hits\.clear\(\);\s*\}/.test(clears[0]),
    `the surviving clear() is not the test-only export: ${clears[0].trim()}`);
});

test('eviction leaves headroom instead of sorting the whole map on every record', () => {
  // Evicting to exactly the ceiling makes a full map sort itself on every
  // single failed proof, which is a CPU lever rather than a memory bound.
  assert.ok(ATTEMPT_LOW_WATER < ATTEMPT_MAX_KEYS,
    'the low water must sit below the ceiling');
  assert.ok(ATTEMPT_MAX_KEYS - ATTEMPT_LOW_WATER >= 1000,
    `only ${ATTEMPT_MAX_KEYS - ATTEMPT_LOW_WATER} entries of headroom: a map held at the `
    + 'ceiling would re-sort every few requests');
});
