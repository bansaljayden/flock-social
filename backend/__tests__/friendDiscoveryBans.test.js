// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'friend-discovery-bans-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT; // push stays a no-op

const pool = require('../config/database');
const { signUserToken } = require('../middleware/auth');

// ── Fixture ─────────────────────────────────────────────────────────────────
const ME = {
  id: 1, email: 'ava@example.com', name: 'Ava', role: 'user',
  profile_image_url: null, email_verified: true, is_banned: false, token_version: 0,
};

// id 2 is ordinary, id 3 is banned, id 4 does not exist at all. 3 and 4 are the
// pair the probe tests compare: their answers must be indistinguishable.
const OK_ID = 2;
const BANNED_ID = 3;
const MISSING_ID = 4;

let friendships;   // [{ id, requester_id, addressee_id, status }]
let nextRowId;
let statements;    // every non-auth statement text
let blockedPairs;  // [[a, b]]: a blocked b. Honoured by the pair check only.

const AUTH_SQL = /^SELECT id, email, name, role,.*FROM users WHERE id = \$1$/i;

function directoryRow(id) {
  if (Number(id) === ME.id) return { id: ME.id, name: ME.name, is_banned: false };
  if (Number(id) === OK_ID) return { id: OK_ID, name: 'Bo', is_banned: false };
  if (Number(id) === BANNED_ID) return { id: BANNED_ID, name: 'Cal', is_banned: true };
  return null;
}

// users.friend_code as the fixture holds it.
const FRIEND_CODES = {
  [ME.id]: 'FLOCK-AVA2345A',
  [OK_ID]: 'FLOCK-BQ7KX9MZ',
  [BANNED_ID]: 'FLOCK-CAZ4W8PN',
  [MISSING_ID]: 'FLOCK-NBDY6TRH',
};
const codeFor = (id) => FRIEND_CODES[id];

// The code lookup answers from the same directory the id lookup does, so a
// code whose id has no row (MISSING_ID) finds nobody.
function directoryRowByCode(code) {
  const id = Object.keys(FRIEND_CODES).find((k) => FRIEND_CODES[k] === code);
  return id === undefined ? null : directoryRow(id);
}

function dispatch(text, params = []) {
  const sql = String(text).replace(/\s+/g, ' ').trim();
  if (AUTH_SQL.test(sql)) return Promise.resolve({ rows: [ME], rowCount: 1 });
  statements.push(sql);

  if (/^SELECT id, name, is_banned FROM users WHERE id = \$1$/i.test(sql)) {
    const row = directoryRow(params[0]);
    return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
  }
  // POST /add-by-code: the same columns, found by the stored code instead.
  if (/^SELECT id, name, is_banned FROM users WHERE friend_code = \$1/i.test(sql)) {
    const row = directoryRowByCode(params[0]);
    return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
  }
  // utils/blocks.js isBlockedBetween, the one pair question, answered from blockedPairs
  // in either direction.
  if (/^SELECT 1 FROM user_blocks WHERE \(blocker_id = \$1 AND blocked_id = \$2\)/i.test(sql)) {
    const [a, b] = [Number(params[0]), Number(params[1])];
    const hit = blockedPairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    return Promise.resolve({ rows: hit ? [{ '?column?': 1 }] : [], rowCount: hit ? 1 : 0 });
  }
  if (/FROM user_blocks/i.test(sql)) return Promise.resolve({ rows: [], rowCount: 0 });

  if (/^SELECT f\.status, f\.requester_id FROM friendships f JOIN users u ON u\.id = \$2/i.test(sql)) {
    const [a, b] = [Number(params[0]), Number(params[1])];
    const gated = sql.includes('COALESCE(u.is_banned, FALSE) = FALSE');
    const other = directoryRow(b);
    if (!other || (gated && other.is_banned)) return Promise.resolve({ rows: [], rowCount: 0 });
    const rows = friendships
      .filter((r) => (r.requester_id === a && r.addressee_id === b) || (r.requester_id === b && r.addressee_id === a))
      .map((r) => ({ status: r.status, requester_id: r.requester_id }));
    return Promise.resolve({ rows, rowCount: rows.length });
  }

  if (/SELECT id, status, requester_id FROM friendships/i.test(sql)
    || /SELECT status FROM friendships/i.test(sql)) {
    const [a, b] = [Number(params[0]), Number(params[1])];
    const rows = friendships
      .filter((r) => (r.requester_id === a && r.addressee_id === b)
        || (r.requester_id === b && r.addressee_id === a))
      .sort((x, y) => (x.status === 'accepted' ? 0 : 1) - (y.status === 'accepted' ? 0 : 1) || x.id - y.id);
    return Promise.resolve({ rows: rows.slice(0, 1), rowCount: Math.min(rows.length, 1) });
  }

  // POST /accept. The ban gate is the EXISTS in the statement itself, so the
  // fixture has to honour it or the test proves nothing.
  if (/^UPDATE friendships SET status = 'accepted' WHERE requester_id/i.test(sql)) {
    const requester = Number(params[0]);
    const addressee = Number(params[1]);
    const gated = /EXISTS \(SELECT 1 FROM users u WHERE u\.id = \$1/i.test(sql);
    const requesterRow = directoryRow(requester);
    const banned = !requesterRow || requesterRow.is_banned;
    const row = friendships.find((r) =>
      r.requester_id === requester && r.addressee_id === addressee && r.status === 'pending');
    if (!row || (gated && banned)) return Promise.resolve({ rows: [], rowCount: 0 });
    row.status = 'accepted';
    return Promise.resolve({ rows: [row], rowCount: 1 });
  }

  if (/^INSERT INTO friendships/i.test(sql)) {
    const [a, b] = [Number(params[0]), Number(params[1])];
    if (friendships.some((r) => r.requester_id === a && r.addressee_id === b)) {
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    const row = { id: nextRowId++, requester_id: a, addressee_id: b, status: 'pending' };
    friendships.push(row);
    return Promise.resolve({ rows: [{ id: row.id }], rowCount: 1 });
  }

  if (/^DELETE FROM friendships/i.test(sql)) return Promise.resolve({ rows: [], rowCount: 0 });

  return Promise.resolve({ rows: [], rowCount: 0 });
}
pool.query = (text, params) => dispatch(text, params);
pool.connect = async () => ({ query: (t, p) => dispatch(t, p), release: () => {} });

const friendsRouter = require('../routes/friends');
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/friends', friendsRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((r) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
test.after(() => new Promise((r) => server.close(() => r())));

test.beforeEach(() => {
  friendships = [];
  statements = [];
  blockedPairs = [];
  nextRowId = 500;
  friendsRouter.__resetBudgets();
});

async function call(method, pathname, payload) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signUserToken(ME)}` },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, body };
}


test('a friend request at a banned account is refused, and no row is written', async () => {
  const res = await call('POST', '/api/friends/request', { user_id: BANNED_ID });
  assert.strictEqual(res.status, 404, res.text);
  assert.strictEqual(friendships.length, 0,
    'a pending row was minted against an account that can never sign in to accept it');
});

test('the banned answer is byte-identical to the answer for an id nobody holds', async () => {
  // The whole point of folding it into the existing miss.
  const banned = await call('POST', '/api/friends/request', { user_id: BANNED_ID });
  const missing = await call('POST', '/api/friends/request', { user_id: MISSING_ID });
  assert.strictEqual(banned.status, missing.status);
  assert.strictEqual(banned.text, missing.text);
});

test('a banned target costs a probe, so it is not a free lane through the budget', async () => {
  const limits = friendsRouter.__budgetLimits().friendProbe;
  for (let i = 0; i < limits.hourly; i++) {
    await call('POST', '/api/friends/request', { user_id: BANNED_ID });
  }
  // The budget is now spent, so a request at a REAL stranger misses too.
  const spent = await call('POST', '/api/friends/request', { user_id: OK_ID });
  assert.strictEqual(spent.status, 404, spent.text);
  assert.strictEqual(friendships.length, 0);
});

test('a friend code pointing at a banned account is "no user found with this code"', async () => {
  const banned = await call('POST', '/api/friends/add-by-code', { code: codeFor(BANNED_ID) });
  const missing = await call('POST', '/api/friends/add-by-code', { code: codeFor(MISSING_ID) });
  assert.strictEqual(banned.status, 404, banned.text);
  assert.strictEqual(banned.text, missing.text,
    'a friend code separates a banned account from an unused one');
  assert.strictEqual(friendships.length, 0);
});

test('a banned code costs a probe too, so the code door is not a free lane either', async () => {
  const limits = friendsRouter.__budgetLimits().friendProbe;
  for (let i = 0; i < limits.hourly; i++) {
    await call('POST', '/api/friends/add-by-code', { code: codeFor(BANNED_ID) });
  }
  const spent = await call('POST', '/api/friends/add-by-code', { code: codeFor(OK_ID) });
  assert.strictEqual(spent.status, 404, spent.text);
  assert.strictEqual(friendships.length, 0);
});

test('an ordinary account is still reachable through both doors', async () => {
  // The control. A ban filter that also refuses everybody is not a fix.
  const req = await call('POST', '/api/friends/request', { user_id: OK_ID });
  assert.strictEqual(req.status, 200, req.text);
  assert.strictEqual(req.body.status, 'pending');
  assert.strictEqual(friendships.length, 1);

  friendships = [];
  const byCode = await call('POST', '/api/friends/add-by-code', { code: codeFor(OK_ID) });
  assert.strictEqual(byCode.status, 200, byCode.text);
  assert.strictEqual(friendships.length, 1);
});


test('accepting a request from an account banned since it was sent is refused', async () => {
  friendships.push({ id: 500, requester_id: BANNED_ID, addressee_id: ME.id, status: 'pending' });

  const res = await call('POST', '/api/friends/accept', { user_id: BANNED_ID });
  assert.strictEqual(res.status, 404, res.text);
  assert.strictEqual(res.body.error, 'No pending request from this user',
    'the refusal is not the same sentence a missing request already gets');
  assert.strictEqual(friendships[0].status, 'pending',
    'the friendship was accepted across a ban');
});

test('the pending row is left alone, because a ban can be lifted', async () => {
  // Unlike the BLOCK path one branch above, which deletes: a block is the user's own
  // permanent decision, a ban is moderation's and it expires.
  friendships.push({ id: 500, requester_id: BANNED_ID, addressee_id: ME.id, status: 'pending' });
  await call('POST', '/api/friends/accept', { user_id: BANNED_ID });
  assert.strictEqual(friendships.length, 1, 'the request was deleted rather than withheld');
});

test('an ordinary pending request still accepts', async () => {
  friendships.push({ id: 501, requester_id: OK_ID, addressee_id: ME.id, status: 'pending' });
  const res = await call('POST', '/api/friends/accept', { user_id: OK_ID });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(friendships[0].status, 'accepted');
});


const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'routes', 'friends.js'), 'utf8');

// Every list statement in friends.js that JOINs a counterparty, and the anchor
// that identifies it. Each must carry the ban predicate NOT_BANNED_SQL builds.
const LISTS = [
  ["GET /api/friends, the friends list", "AND f.status = 'accepted'"],
  ['GET /api/friends/pending, incoming requests', 'WHERE f.addressee_id = $1'],
  ['GET /api/friends/outgoing, sent requests', 'WHERE f.requester_id = $1'],
  ['GET /api/friends/suggestions, mutual friends', 'AND u.id != $1'],
  ['GET /api/friends/suggestions, the shared-flock fallback', 'WHERE fm1.user_id = $1'],
];

test('every list that hands over a counterparty filters banned accounts', () => {
  for (const [what, anchor] of LISTS) {
    const at = SOURCE.indexOf(anchor);
    assert.notStrictEqual(at, -1, `${what}: the anchor "${anchor}" is gone. Retarget this test`);
    // The predicate sits on the line after the anchor in every one of these
    // statements, so a small window is enough and keeps the assertion specific.
    const window = SOURCE.slice(at, at + 260);
    assert.ok(window.includes('${NOT_BANNED_SQL}'),
      `${what} does not filter banned accounts. A ban has to reach every surface that hands one person to another.`);
  }
});

test('NOT_BANNED_SQL is the one definition, and it reads the column it claims to', () => {
  assert.match(SOURCE, /const NOT_BANNED_SQL = 'COALESCE\(u\.is_banned, FALSE\) = FALSE'/,
    'the ban predicate was rewritten or copied; there must be exactly one of it');
});

const USERS_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'routes', 'users.js'), 'utf8');

const USER_LISTS = [
  ['GET /api/users/search, every people-search box in the app', 'WHERE name ILIKE $1 AND id != $2', 'COALESCE(is_banned, FALSE) = FALSE'],
  ['GET /api/users/suggested, the people-you-may-know row', "WHERE fm1.user_id = $1 AND fm1.status = 'accepted'", 'COALESCE(u.is_banned, FALSE) = FALSE'],
];

test('the user search routes filter banned accounts too', () => {
  for (const [what, anchor, predicate] of USER_LISTS) {
    const at = USERS_SOURCE.indexOf(anchor);
    assert.notStrictEqual(at, -1, `${what}: the anchor "${anchor}" is gone. Retarget this test`);
    const window = USERS_SOURCE.slice(at, at + 260);
    assert.ok(window.includes(predicate),
      `${what} does not filter banned accounts. A removed account was still being offered by name, with a face, to anyone searching.`);
  }
});

// The answer for a blocked or banned pair is now byte-identical to an id with no row.

test('a blocked pair reads as no relationship, in either direction, with no requester_id', async () => {
  // Bo declined Ava's request, then one of them blocked the other. The
  // declined row survives the block route's delete, which is the live shape.
  friendships.push({ id: 700, requester_id: ME.id, addressee_id: OK_ID, status: 'declined' });
  const none = await call('GET', `/api/friends/status/${MISSING_ID}`);
  assert.deepStrictEqual(none.body, { status: 'none' }, 'fixture precondition: the answer for nobody');

  for (const pair of [[ME.id, OK_ID], [OK_ID, ME.id]]) {
    blockedPairs = [pair];
    const res = await call('GET', `/api/friends/status/${OK_ID}`);
    assert.strictEqual(res.status, 200, res.text);
    assert.strictEqual(res.text, none.text,
      `a block ${pair[0]} -> ${pair[1]} still let the pair read their friendship and whose request it was`);
  }

  // The control: with no block the row is still read, masked as before.
  blockedPairs = [];
  const open = await call('GET', `/api/friends/status/${OK_ID}`);
  assert.deepStrictEqual(open.body, { status: 'pending', requester_id: ME.id });
});

test('an accepted friendship across a block reads as none too', async () => {
  // A row the block route would have deleted, left by a race or by data older
  // than the delete: the block decides, not whatever row happens to exist.
  friendships.push({ id: 701, requester_id: OK_ID, addressee_id: ME.id, status: 'accepted' });
  blockedPairs = [[OK_ID, ME.id]];
  const res = await call('GET', `/api/friends/status/${OK_ID}`);
  assert.deepStrictEqual(res.body, { status: 'none' });
});

test('a banned counterpart reads exactly like an id nobody holds', async () => {
  // The rule this file's header sets: a ban reaches every place a block does.
  friendships.push({ id: 702, requester_id: ME.id, addressee_id: BANNED_ID, status: 'accepted' });
  const banned = await call('GET', `/api/friends/status/${BANNED_ID}`);
  const missing = await call('GET', `/api/friends/status/${MISSING_ID}`);
  assert.strictEqual(banned.status, 200);
  assert.strictEqual(banned.text, missing.text);
});
