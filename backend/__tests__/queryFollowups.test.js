// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'invite-row-ceiling-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const pool = require('../config/database');

// The two ceilings in routes/flocks.js. Literals, because neither constant is
// exported; if either moves, the tests below fail loudly rather than drifting.
const MAX_FLOCK_MEMBERSHIPS = 50;
const MAX_FLOCK_ROWS = 200;

const FLOCK_ID = 7;
const ME = 1;

let members;   // Map<user_id, status> — the flock_members table for FLOCK_ID
let log;       // every statement, flattened
let writes;
let unknown;
let memberVotes;       // rows the venue_votes tally returns
let guestVotes;        // rows the guest_votes tally returns
let guestVoteFailure;  // an Error the guest-vote query rejects with, or null

function reset() {
  members = new Map([[ME, 'accepted']]);
  log = [];
  writes = [];
  unknown = [];
  memberVotes = [{ venue_name: 'The Fig', venue_id: 'ChIJfig', member_count: 1, voter_rows: [{ id: ME, name: 'Ava' }] }];
  guestVotes = [{ venue_name: 'The Fig', guest_count: 2 }];
  guestVoteFailure = null;
  flocksRouter.__resetBudgets();
}

const pgError = (code) => Object.assign(new Error(`pg ${code}`), { code });

function evalPredicate(where, params) {
  // Flock scoping. `flock_id = $1` against the parameter actually passed.
  const flockMatch = /flock_id = \$(\d+)/.exec(where);
  if (!flockMatch) throw new Error(`roster-size predicate is not scoped to a flock: ${where}`);
  if (Number(params[Number(flockMatch[1]) - 1]) !== FLOCK_ID) return () => false;

  // Optional status filter: IN ('a', 'b').
  const statusMatch = /status IN \(([^)]*)\)/.exec(where);
  const allowed = statusMatch
    ? statusMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''))
    : null;

  return (status) => (allowed === null ? true : allowed.includes(status));
}

function rosterSizeRow(flat, params) {
  // The table may be aliased or not; the predicate is what is being read.
  const sub = /\(SELECT COUNT\(\*\)::int FROM flock_members(?: \w+)? WHERE (.*?)\) AS total/.exec(flat);
  const outer = /COUNT\(\*\)::int AS n FROM flock_members(?: \w+)? WHERE (.+?)$/.exec(flat);
  assert.ok(sub, `no total-rows subquery in the roster-size statement: ${flat}`);
  assert.ok(outer, `no seat COUNT in the roster-size statement: ${flat}`);

  const countsTotal = evalPredicate(sub[1], params);
  const countsSeat = evalPredicate(outer[1], params);

  let total = 0;
  let n = 0;
  for (const status of members.values()) {
    if (countsTotal(status)) total += 1;
    if (countsSeat(status)) n += 1;
  }
  return { total, n };
}

// ── Fixture-backed pool ─────────────────────────────────────────────────────
pool.query = async (text, params = []) => {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, params });
  const has = (f) => flat.includes(f);
  if (/^(INSERT|UPDATE|DELETE)/i.test(flat)) writes.push({ sql: flat, params });

  if (has("SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'")) {
    const ok = Number(params[0]) === FLOCK_ID && members.get(Number(params[1])) === 'accepted';
    return { rows: ok ? [{ id: 1 }] : [], rowCount: ok ? 1 : 0 };
  }
  if (has('SELECT id, name, status FROM flocks WHERE id = $1')) {
    return Number(params[0]) === FLOCK_ID
      ? { rows: [{ id: FLOCK_ID, name: 'Friday', status: 'planning' }], rowCount: 1 }
      : { rows: [], rowCount: 0 };
  }
  if (has('AS total') && has('FROM flock_members')) {
    return { rows: [rosterSizeRow(flat, params)], rowCount: 1 };
  }
  // The invite path reads the roster, the directory and the block set ONE set at a time
  // now, not one row at a time.
  if (has('SELECT user_id, status FROM flock_members WHERE flock_id = $1 AND user_id = ANY($2::int[])')) {
    // Scoped to the flock the same way Postgres would scope it: asked about
    // another flock, this table has nothing to say.
    if (Number(params[0]) !== FLOCK_ID) return { rows: [], rowCount: 0 };
    const asked = new Set((params[1] || []).map(Number));
    const rows = [...members.entries()]
      .filter(([uid]) => asked.has(uid))
      .map(([user_id, status]) => ({ user_id, status }));
    return { rows, rowCount: rows.length };
  }
  if (has('SELECT id, name FROM users WHERE id = ANY($1::int[])')) {
    const rows = (params[0] || []).map((id) => ({ id: Number(id), name: `User${Number(id)}` }));
    return { rows, rowCount: rows.length };
  }
  if (has('FROM user_blocks')) return { rows: [], rowCount: 0 };

  // ── routes/venues.js, collectVoteRows ────────────────────────────────────
  if (has('FROM flock_venue_options vo')) return { rows: [], rowCount: 0 };
  if (has('FROM venue_votes vv')) return { rows: memberVotes, rowCount: memberVotes.length };
  if (has('FROM guest_votes gv')) {
    if (guestVoteFailure) throw guestVoteFailure;
    return { rows: guestVotes, rowCount: guestVotes.length };
  }
  // routes/venues.js, voteDealsFor (utils/venueDeals.js) Each option's deal, read once
  // for the tally.
  if (has('FROM venue_promotions p')) return { rows: [], rowCount: 0 };

  if (has('INSERT INTO flock_members')) {
    // An id that already has a row is not a new row — unchanged, just applied to each id
    // instead of to the only id.
    const ids = Array.isArray(params[1]) ? params[1].map(Number) : [Number(params[1])];
    const written = [];
    for (const uid of ids) {
      if (members.has(uid)) continue;
      members.set(uid, 'invited');
      written.push(uid);
    }
    return { rows: written.map((user_id) => ({ user_id })), rowCount: written.length };
  }
  if (has("UPDATE flock_members SET status = 'invited'")) {
    // Honour the statement's own `AND status = 'declined'` guard, so the SQL predicate is
    // exercised rather than merely present.
    assert.match(flat, /WHERE flock_id = \$1 AND/,
      'the re-invite UPDATE must still be scoped to one flock');
    if (Number(params[0]) !== FLOCK_ID) return { rows: [], rowCount: 0 };
    const ids = Array.isArray(params[1]) ? params[1].map(Number) : [Number(params[1])];
    const guarded = /AND status = 'declined'/.test(flat);
    const written = [];
    for (const uid of ids) {
      if (!members.has(uid)) continue;
      if (guarded && members.get(uid) !== 'declined') continue;
      members.set(uid, 'invited');
      written.push(uid);
    }
    return { rows: written.map((user_id) => ({ user_id })), rowCount: written.length };
  }

  unknown.push(flat);
  return { rows: [], rowCount: 0 };
};
pool.connect = async () => ({ query: pool.query, release() {} });

// Replaced BEFORE the router is required — it destructures at module load.
const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => {
  req.user = { id: ME, name: 'Ava', email_verified: true, role: 'user' };
  next();
};

const flocksRouter = require('../routes/flocks');
const venuesRouter = require('../routes/venues');

const app = express();
app.use(express.json());
app.set('io', null); // no fan-out and no push: this file counts the route's own work
// Both routers under /api/flocks, exactly as server.js mounts them.
app.use('/api/flocks', flocksRouter);
app.use('/api/flocks', venuesRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));
test.beforeEach(reset);

async function getVotes() {
  const res = await fetch(`${base}/api/flocks/${FLOCK_ID}/votes`, { headers: { 'Content-Type': 'application/json' } });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body, text };
}

async function invite(ids) {
  const res = await fetch(`${base}/api/flocks/${FLOCK_ID}/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_ids: ids }),
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body, text };
}

const assertQueriesUnderstood = () =>
  assert.deepStrictEqual(unknown, [], 'the fixture did not model one of the queries the route ran');

// Fill the flock with `n` declined rows, ids starting at 1000. Declined rows
// hold no seat, so this moves the ROW count and nothing else.
function fillDeclined(n, from = 1000) {
  for (let i = 0; i < n; i++) members.set(from + i, 'declined');
}


test('the seat count and the row count come back from ONE round trip', async () => {
  fillDeclined(10);
  const res = await invite([500]);
  assert.strictEqual(res.status, 200, res.text);

  const rosterQueries = log.filter((q) => /AS total/.test(q.sql) && /FROM flock_members/.test(q.sql));
  assert.strictEqual(rosterQueries.length, 1,
    'a second ceiling must not cost a second query — this read is on the hot path of every invite');
  assertQueriesUnderstood();
});

test('the two counts ask DIFFERENT questions of the same table', async () => {
  // Seats used = 1, rows used = 11.
  fillDeclined(10);
  await invite([500]);

  const flat = log.find((q) => /AS total/.test(q.sql)).sql;
  const params = log.find((q) => /AS total/.test(q.sql)).params;
  const { n, total } = rosterSizeRow(flat, params);
  assert.strictEqual(n, 2, 'seats: the accepted host plus the one just invited');
  assert.strictEqual(total, 12, 'rows: the same two, plus the ten declines');
  assert.notStrictEqual(n, total, 'a declined row costs a row and no seat — that is the whole distinction');
});

// Declined rows still give the seat back (the property that made the hole)

test('declining still returns the seat, so a churned flock keeps inviting', async () => {
  fillDeclined(20);                       // 21 rows, 1 seat used
  const res = await invite(Array.from({ length: 10 }, (_, i) => 600 + i));
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.invited.length, 10,
    'the seat cap counts invited+accepted only; 20 declines must not have consumed 20 of 50 seats');
  assert.strictEqual(res.body.full, undefined);
  assertQueriesUnderstood();
});


test('a brand-new invite is refused once the flock is out of ROWS, with seats to spare', async () => {
  fillDeclined(MAX_FLOCK_ROWS - 1);       // 200 rows exactly, 1 seat used
  assert.strictEqual(members.size, MAX_FLOCK_ROWS);

  const res = await invite([500]);
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /as many people as it can hold/);
  assert.ok(!writes.some((w) => /INSERT INTO flock_members/.test(w.sql)),
    'no row may be written past the ceiling');

  // And it really was the ROW ceiling: 49 of the 50 seats were free.
  const { n } = rosterSizeRow(log.find((q) => /AS total/.test(q.sql)).sql,
    log.find((q) => /AS total/.test(q.sql)).params);
  assert.strictEqual(MAX_FLOCK_MEMBERSHIPS - n, 49, 'the seat cap was nowhere near being reached');
  assertQueriesUnderstood();
});

test('the person who declined can still be re-invited at the ceiling', async () => {
  fillDeclined(MAX_FLOCK_ROWS - 1);
  const someoneWhoDeclined = 1000;
  assert.strictEqual(members.get(someoneWhoDeclined), 'declined');

  const res = await invite([someoneWhoDeclined]);
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.invited, [{ user_id: someoneWhoDeclined, user_name: 'User1000' }]);
  assert.strictEqual(members.get(someoneWhoDeclined), 'invited');

  // Re-invite is an UPDATE of the existing row, never an INSERT of a new one.
  assert.ok(writes.some((w) => /UPDATE flock_members SET status = 'invited'/.test(w.sql)));
  assert.ok(!writes.some((w) => /INSERT INTO flock_members/.test(w.sql)));
  assert.strictEqual(members.size, MAX_FLOCK_ROWS, 'and the table did not grow');
  assertQueriesUnderstood();
});

test('in one call, the re-invite survives the ceiling and the brand-new id does not', async () => {
  // The mixed case is where `break` would have been wrong: refusing 500 must not also
  // refuse 1000, whose row already exists.
  fillDeclined(MAX_FLOCK_ROWS - 1);
  const res = await invite([500, 1000]);

  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.invited.map((i) => i.user_id), [1000],
    'the new row is refused; the reused one goes through');
  assert.strictEqual(res.body.full, true, 'and the caller is told the flock is out of room');
  assert.ok(!members.has(500));
  assert.strictEqual(members.get(1000), 'invited');
  assertQueriesUnderstood();
});

test('the ceiling is charged as rows are created, not only as the request starts', async () => {
  // A ceiling read once and never decremented would have let all six through, since the
  // roster read at the top of the request says there is room.
  fillDeclined(MAX_FLOCK_ROWS - 5);       // 196 rows, 1 seat used
  const res = await invite([701, 702, 703, 704, 705, 706]);

  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.invited.map((i) => i.user_id), [701, 702, 703, 704]);
  assert.strictEqual(res.body.full, true);
  assert.strictEqual(members.size, MAX_FLOCK_ROWS);
  assertQueriesUnderstood();
});

test('re-invites in the same call do not eat the rows the new people need', async () => {
  fillDeclined(MAX_FLOCK_ROWS - 3);       // 198 rows, 2 to spare, 1 seat used
  const res = await invite([1000, 1001, 500]);

  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.invited.map((i) => i.user_id), [1000, 1001, 500],
    'two reused rows and one new one fit in a flock with two rows left');
  assert.strictEqual(res.body.full, undefined, 'nothing was refused');
  assert.strictEqual(members.size, MAX_FLOCK_ROWS - 1,
    'and only ONE row was actually added: 198 rows in, 199 out, not 201');
  assertQueriesUnderstood();
});


test('out of seats and out of rows are the same answer', async () => {
  // Two different facts about a flock, one of which ("how many people have said
  // no to this") is nobody's business. Same status, same body.
  for (let i = 0; i < MAX_FLOCK_MEMBERSHIPS - 1; i++) members.set(2000 + i, 'invited');
  const seatFull = await invite([500]);

  reset();
  fillDeclined(MAX_FLOCK_ROWS - 1);
  const rowFull = await invite([500]);

  assert.strictEqual(seatFull.status, 400);
  assert.strictEqual(rowFull.status, 400);
  assert.deepStrictEqual(seatFull.body, rowFull.body);
  assertQueriesUnderstood();
});

// collectVoteRows' guest-vote query ended in `.catch(() => ({ rows: [] }))`.

test('guest votes count toward the tally members see, up to what the members have cast', async () => {
  // This fixture has one member vote, so two guest votes weigh one between them.
  const res = await getVotes();
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.votes, [{
    venue_name: 'The Fig', venue_id: 'ChIJfig', vote_count: 2, guest_count: 2,
    voters: [{ id: ME, name: 'Ava' }],
  }]);
  assertQueriesUnderstood();
});

test('an unmigrated database still answers, with the member votes it does have', async () => {
  for (const code of ['42P01', '42703']) {
    reset();
    guestVoteFailure = pgError(code);
    const res = await getVotes();
    assert.strictEqual(res.status, 200, `${code}: ${res.text}`);
    assert.strictEqual(res.body.votes.length, 1, code);
    assert.strictEqual(res.body.votes[0].guest_count, 0, `${code}: there are no guest votes to report`);
    assert.strictEqual(res.body.votes[0].vote_count, 1, `${code}: the member votes are still counted`);
  }
});

test('a connection failure is an error, not a tally with the guests quietly removed', async () => {
  for (const failure of [pgError('ECONNRESET'), pgError('57014'), new Error('Connection terminated unexpectedly')]) {
    reset();
    guestVoteFailure = failure;
    const res = await getVotes();
    assert.strictEqual(res.status, 500,
      `a ${failure.code || 'codeless'} failure must not be served as a complete tally`);
    assert.ok(!res.text.includes('vote_count'), 'and no tally may be handed back at all');
  }
});
