// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'pinned-messages-test-secret';

const pool = require('../config/database');

let handlers = [];
let log = [];

async function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = await fn(params || [], flat);
      return out === undefined ? { rows: [], rowCount: 0 } : out;
    }
  }
  if (/blocked_id AS id FROM user_blocks/.test(flat)) return { rows: [], rowCount: 0 };
  throw new Error(`unscripted query: ${flat.slice(0, 160)}`);
}

pool.query = (sql, params) => dispatch(sql, params);
/* The pin insert runs in a transaction under the flock row lock, so the fake client has
   to answer BEGIN/COMMIT/ROLLBACK the way the real one does. */
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(String(sql))) {
      // LOGGED as well as answered.
      log.push({ sql: String(sql).trim(), params: params || [] });
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    return dispatch(sql, params);
  },
  // Logged too, so a test can tell what ran while the client was still held.
  release: () => { log.push({ sql: 'RELEASE', params: [] }); },
});

function on(re, fn) { handlers.push([re, fn]); }

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', email_verified: true, role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const pushMod = require('../services/pushHelper');
pushMod.pushIfOffline = async () => ({ skipped: true });
pushMod.pushIfOfflineDebounced = async () => ({ skipped: true });

const messagesRouter = require('../routes/messages');

const app = express();
app.use(express.json({ limit: '8mb' }));
app.set('io', null); // no live fan-out in these tests; broadcastPins returns early
app.use('/api', messagesRouter);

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
  handlers = [];
  log = [];
  CURRENT_USER = { id: 1, name: 'Ava', email_verified: true, role: 'user' };
});

async function call(method, url, body) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: parsed, text };
}

/** Membership, the target lookup, the count, the insert and the read back. */
function scriptPin({ member = true, target = true, count = 0, pins = [], seats = null } = {}) {
  const seatRows = seats || Array.from({ length: count }, () => ({ hidden_by_me: false, hidden_by_them: false }));
  on(/FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: member ? [{ id: 1 }] : [] }));
  on(/SELECT id FROM messages WHERE id = \$1 AND flock_id = \$2/, () => ({ rows: target ? [{ id: 5 }] : [] }));
  on(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 7 }] }));
  on(/COUNT\(\*\)::int AS n FROM pinned_messages/, () => ({ rows: [{ n: count }] }));
  on(/INSERT INTO pinned_messages/, () => ({ rows: [], rowCount: 1 }));
  on(/DELETE FROM pinned_messages/, () => ({ rows: [], rowCount: 1 }));
  on(/AS hidden_by_me/, () => ({ rows: seatRows }));
  on(/FROM pinned_messages p/, () => ({ rows: pins }));
}

// One counted pin as the refusal's wording read describes it.
const SEEN = { hidden_by_me: false, hidden_by_them: false };
const MY_BLOCK = { hidden_by_me: true, hidden_by_them: false };
const THEIR_BLOCK = { hidden_by_me: false, hidden_by_them: true };
const BOTH_BLOCKS = { hidden_by_me: true, hidden_by_them: true };

const PIN_ROW = {
  id: 11, message_id: 5, pinned_by: 2, created_at: '2026-09-05T20:00:00Z',
  message_text: 'Venmo @maya', message_type: 'text', sender_id: 2, sender_name: 'Maya',
};


test('a pin stores the row and answers with the whole list', async () => {
  scriptPin({ pins: [PIN_ROW] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  assert.strictEqual(res.status, 201, res.text);
  // The sender's id rides so a client can take a blocked person's pins down with them,
  // including a pin of a message it never loaded.
  assert.deepStrictEqual(res.body.pins, [{
    id: 5, messageId: 5, text: 'Venmo @maya', messageType: 'text', senderId: 2, senderName: 'Maya', pinnedBy: 2,
  }]);
});

test('pinning something already pinned is a no-op, not a 500', async () => {
  // Two people tapping Pin on the same message within a second of each other
  // is the ordinary case, and the unique index in 068 is what makes it safe.
  scriptPin({ count: 1, pins: [PIN_ROW] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 201, res.text);
  const insert = log.find((q) => /INSERT INTO pinned_messages/.test(q.sql));
  assert.match(insert.sql, /ON CONFLICT \(flock_id, message_id\) DO NOTHING/);
});

// Pinning a message that is already pinned is a no-op, so its own pin is not a seat it
// competes for.
test('the ceiling leaves out the pin of the message being pinned', async () => {
  scriptPin({ count: 2, pins: [PIN_ROW] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 201, res.text);
  const count = log.find((q) => /COUNT\(\*\)::int AS n FROM pinned_messages/.test(q.sql));
  assert.match(count.sql, /pinned_messages\.message_id <> \$2/);
  assert.deepStrictEqual(count.params.map(Number), [7, 5]);
});

test('the count and the insert run under the flock row lock', async () => {
  /* The comment that used to stand here was wrong, and this test exists because of it. */
  scriptPin({ pins: [PIN_ROW] });
  await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  const at = (re) => log.findIndex((q) => re.test(q.sql));
  const began = at(/^BEGIN/i);
  const locked = at(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const counted = at(/COUNT\(\*\)::int AS n FROM pinned_messages/);
  const inserted = at(/INSERT INTO pinned_messages/);
  const committed = at(/^COMMIT/i);

  assert.ok(began > -1 && locked > -1 && counted > -1 && inserted > -1 && committed > -1,
    `missing a step: ${log.map((q) => q.sql.slice(0, 40)).join(' | ')}`);
  assert.ok(began < locked, 'the lock must be inside the transaction');
  assert.ok(locked < counted, 'a lock taken after the count is not a lock');
  assert.ok(counted < inserted, 'the ceiling is checked before the write');
  assert.ok(inserted < committed, 'the write commits with the check');
});

test('a refused fourth pin rolls back rather than leaving the transaction open', async () => {
  scriptPin({ count: 3 });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  assert.strictEqual(res.status, 409, res.text);
  assert.ok(log.some((q) => /^ROLLBACK/i.test(q.sql)), 'the refusal must close its transaction');
  assert.strictEqual(log.filter((q) => /^COMMIT/i.test(q.sql)).length, 0);
});

test('a fourth pin is REFUSED, and the refusal says what to do', async () => {
  /* Evicting the oldest would let one person silently remove something another person put
     there, on a surface whose whole point is that it is shared. */
  scriptPin({ count: 3 });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error, 'Only 3 messages can be pinned. Unpin one first.');
  assert.strictEqual(log.filter((q) => /INSERT INTO pinned_messages/.test(q.sql)).length, 0);
});

test('a full bar with a pin this reader blocked says so, instead of "Unpin one first"', async () => {
  /* The seats are the flock's and the bar is the reader's. */
  scriptPin({ count: 3, seats: [SEEN, SEEN, MY_BLOCK] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error,
    "Only 3 messages can be pinned, including one you can't see. Unpin one first, or ask someone else in the plan to.");
  const read = log.find((q) => /AS hidden_by_me/.test(q.sql));
  assert.deepStrictEqual(read.params, [7, 1], 'asked for this flock, about this reader');
  assert.strictEqual(log.filter((q) => /INSERT INTO pinned_messages/.test(q.sql)).length, 0);
});

test('when every pin is hidden by the reader\'s own blocks, the refusal asks someone else', async () => {
  scriptPin({ count: 3, seats: [MY_BLOCK, MY_BLOCK, MY_BLOCK] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error,
    "Only 3 messages can be pinned, including 3 you can't see. Ask someone else in the plan to unpin one.");
});

test('a pin hidden because its author blocked the reader is never named', async () => {
  /* Banned authors hold no seat, so a counted pin the reader cannot see is a block one
     way or the other. */
  scriptPin({ count: 3, seats: [SEEN, SEEN, THEIR_BLOCK] });
  let res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error, 'Only 3 messages can be pinned. Unpin one first.');

  handlers = [];
  scriptPin({ count: 3, seats: [THEIR_BLOCK, THEIR_BLOCK, THEIR_BLOCK] });
  res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error, 'Only 3 messages can be pinned. Unpin one first.');
});

test('only the reader\'s own blocks are counted in the words, and a two-way block is one of them', async () => {
  // One pin hidden by the reader's block, two by blocks of the reader.
  scriptPin({ count: 3, seats: [MY_BLOCK, THEIR_BLOCK, THEIR_BLOCK] });
  let res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error,
    "Only 3 messages can be pinned, including one you can't see. Ask someone else in the plan to unpin one.");

  // Blocked both ways: the reader's own block explains it as far as they can
  // tell, so it is theirs to be told about.
  handlers = [];
  scriptPin({ count: 3, seats: [SEEN, BOTH_BLOCKS, BOTH_BLOCKS] });
  res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error,
    "Only 3 messages can be pinned, including 2 you can't see. Unpin one first, or ask someone else in the plan to.");
});

test('the wording read counts the seats the way the ceiling does and asks both block directions', async () => {
  scriptPin({ count: 3 });
  await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  const read = log.find((q) => /AS hidden_by_me/.test(q.sql));
  assert.ok(read, 'the refusal was worded from its own read');
  // The ceiling's live-pin filters, so the words describe the same seats.
  assert.match(read.sql, /m\.id = pinned_messages\.message_id/);
  assert.match(read.sql, /pinned_messages\.flock_id = \$1/);
  assert.match(read.sql, /m\.is_hidden IS NOT TRUE/);
  assert.match(read.sql, /m\.sender_deleted_at IS NULL/);
  assert.match(read.sql, /su\.id = m\.sender_id AND su\.is_banned IS TRUE/);
  // Which side of a block hides each pin.
  assert.match(read.sql, /b\.blocker_id = \$2 AND b\.blocked_id = m\.sender_id\) AS hidden_by_me/);
  assert.match(read.sql, /b\.blocker_id = m\.sender_id AND b\.blocked_id = \$2\) AS hidden_by_them/);
});

test('the refusal is worded after the transaction client is released', async () => {
  scriptPin({ count: 3, seats: [SEEN, SEEN, MY_BLOCK] });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);

  const at = (re) => log.findIndex((q) => re.test(q.sql));
  const rolledBack = at(/^ROLLBACK/i);
  const released = at(/^RELEASE$/);
  const worded = at(/AS hidden_by_me/);
  assert.ok(rolledBack > -1 && released > -1 && worded > -1,
    `missing a step: ${log.map((q) => q.sql.slice(0, 40)).join(' | ')}`);
  assert.ok(rolledBack < released, 'the transaction closes before the client goes back');
  assert.ok(released < worded, 'no pool read while the transaction client is held');
  assert.strictEqual(log.filter((q) => q.sql === 'RELEASE').length, 1, 'released exactly once');
});

test('a read that fails while wording the refusal still refuses, in plain words', async () => {
  scriptPin({ count: 3 });
  handlers = handlers.filter(([re]) => !re.test('AS hidden_by_me'));
  on(/AS hidden_by_me/, () => { throw new Error('pinned_messages unreadable'); });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.error, 'Only 3 messages can be pinned. Unpin one first.');
});


test('a non-member cannot pin', async () => {
  scriptPin({ member: false });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 5 });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(log.filter((q) => /INSERT INTO pinned_messages/.test(q.sql)).length, 0);
});

test('a message from ANOTHER flock cannot be pinned', async () => {
  /* Without the flock_id predicate any member could pin an arbitrary message
     id and have its text drawn at the top of a thread it was never in. */
  scriptPin({ target: false });
  const res = await call('POST', '/api/flocks/7/pins', { message_id: 99999 });

  assert.strictEqual(res.status, 404, res.text);
  const lookup = log.find((q) => /SELECT id FROM messages WHERE id = \$1/.test(q.sql));
  assert.match(lookup.sql, /flock_id = \$2/);
  assert.match(lookup.sql, /is_hidden IS NOT TRUE/, 'a moderated message is not pinnable');
  assert.match(lookup.sql, /sender_deleted_at IS NULL/, 'an unsent message is not pinnable');
});

test('ANYONE in the flock can unpin, not only whoever pinned it', async () => {
  /* A shared surface that only its author can clear is a surface one person
     can fill and walk away from, and the three slots are the whole group's. */
  CURRENT_USER = { id: 9, name: 'Someone else', email_verified: true, role: 'user' };
  scriptPin({ pins: [] });
  const res = await call('DELETE', '/api/flocks/7/pins/5');

  assert.strictEqual(res.status, 200, res.text);
  const del = log.find((q) => /DELETE FROM pinned_messages/.test(q.sql));
  assert.match(del.sql, /WHERE flock_id = \$1 AND message_id = \$2/);
  assert.ok(!/pinned_by/.test(del.sql), 'the delete must not be scoped to the pinner');
});

test('a non-member cannot unpin either', async () => {
  scriptPin({ member: false });
  const res = await call('DELETE', '/api/flocks/7/pins/5');
  assert.strictEqual(res.status, 403);
  assert.strictEqual(log.filter((q) => /DELETE FROM pinned_messages/.test(q.sql)).length, 0);
});


test('the pin read carries the same three filters the reply quote does', async () => {
  scriptPin({ pins: [PIN_ROW] });
  await call('POST', '/api/flocks/7/pins', { message_id: 5 });

  const read = log.find((q) => /FROM pinned_messages p/.test(q.sql));
  assert.ok(read, 'the list is read back');
  assert.match(read.sql, /p\.flock_id = \$1/);
  assert.match(read.sql, /m\.is_hidden IS NOT TRUE/);
  assert.match(read.sql, /m\.sender_deleted_at IS NULL/);
  assert.match(read.sql, /NOT \(m\.sender_id = ANY\(\$2::int\[\]\)\)/);
  // A message whose author was deleted is still pinnable: sender_id is ON
  // DELETE SET NULL, and `NOT (NULL = ANY(...))` is NULL, which WHERE discards.
  assert.match(read.sql, /m\.sender_id IS NULL OR/);
});


const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'migrations', '068_pinned_messages.sql'), 'utf8'
).replace(/\r\n/g, '\n');

test('a pin cannot outlive the message it points at', () => {
  // Anything else leaves a bar at the top of the chat quoting a line the
  // author withdrew.
  assert.match(MIGRATION, /message_id INTEGER NOT NULL REFERENCES messages\(id\) ON DELETE CASCADE/);
});

test('a member leaving does not un-pin the group\'s Venmo handle', () => {
  // The pin belongs to the thread, so pinned_by is SET NULL rather than CASCADE.
  assert.match(MIGRATION, /pinned_by INTEGER REFERENCES users\(id\) ON DELETE SET NULL/);
});

test('one pin per message, enforced by the database', () => {
  assert.match(MIGRATION, /CREATE UNIQUE INDEX IF NOT EXISTS idx_pinned_messages_unique\s*\n\s*ON pinned_messages \(flock_id, message_id\)/);
});

test('the THREE is not a check constraint', () => {
  /* A CHECK cannot count rows in a sibling group and a trigger would put the rule where
     nobody reading the route would find it. */
  // This file explains at length why there is no CHECK here, so a whole-file grep matches
  // the prose arguing against the very thing it is looking for.
  const sqlOnly = MIGRATION.replace(/^\s*--.*$/gm, '');
  assert.ok(!/CHECK/i.test(sqlOnly), 'the ceiling belongs in the route, which counts and refuses');
});

test('the migration is Latin-1 clean, which the boot-safety test requires', () => {
  const offending = [...MIGRATION].filter((ch) => ch.charCodeAt(0) > 255);
  assert.deepStrictEqual(offending, [], `non-Latin-1 characters: ${offending.join(' ')}`);
});
