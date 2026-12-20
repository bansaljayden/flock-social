// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'unsend-test-secret';

const pool = require('../config/database');
const { signUserToken } = require('../middleware/auth');

const ME = { id: 5, email: 'me@example.com', name: 'Me', role: 'user', email_verified: true, is_banned: false, token_version: 0 };
const TOKEN = signUserToken(ME);

let updates = [];
let updateResult = { rows: [], rowCount: 0 };
// The DM unsend's audience question, answered per test: isBlockedBetween on
// the pair, then counterpartyIsBanned on the receiver alone.
let blockedPair = false;
let bannedIds = [];
let audienceUnreadable = false;
let audienceAsks = [];
pool.query = async (text, params = []) => {
  const sql = String(text).replace(/\s+/g, ' ').trim();
  if (sql.includes('FROM users WHERE id = $1') && sql.includes('token_version')) {
    return { rows: [ME], rowCount: 1 };
  }
  if (sql.startsWith('UPDATE messages SET sender_deleted_at') || sql.startsWith('UPDATE direct_messages SET sender_deleted_at')) {
    updates.push({ sql, params });
    return updateResult;
  }
  if (sql.startsWith('SELECT 1 FROM user_blocks WHERE (blocker_id = $1 AND blocked_id = $2)')) {
    audienceAsks.push(['block', ...params]);
    if (audienceUnreadable) throw new Error('user_blocks unreadable');
    return blockedPair ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
  }
  if (sql === 'SELECT 1 FROM users WHERE id = $1 AND is_banned IS TRUE') {
    audienceAsks.push(['ban', ...params]);
    return bannedIds.includes(Number(params[0])) ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
  }
  return { rows: [], rowCount: 0 };
};
pool.connect = async () => { throw new Error('pool.connect reached unexpectedly'); };

const emits = [];
const fakeIo = { to: (room) => ({ emit: (event, payload) => emits.push({ room, event, payload }) }) };

const app = express();
app.use(express.json());
app.set('io', fakeIo);
app.use('/api', require('../routes/messages'));
const server = http.createServer(app);

function del(urlPath) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request({ agent: false,
      host: '127.0.0.1', port: addr.port, path: urlPath, method: 'DELETE',
      headers: { Authorization: `Bearer ${TOKEN}` },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)));
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(() => {
  blockedPair = false;
  bannedIds = [];
  audienceUnreadable = false;
  audienceAsks = [];
});

test('the sender unsends, and the predicate is the authorization', async () => {
  updates = []; emits.length = 0;
  updateResult = { rows: [{ id: 34 }], rowCount: 1 };
  const res = await del('/api/flocks/12/messages/34');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(updates.length, 1);
  assert.match(updates[0].sql, /sender_id = \$3/);
  assert.match(updates[0].sql, /sender_deleted_at IS NULL/);
  assert.deepStrictEqual(updates[0].params, ['34', 12, 5]);
});

test('a non-sender, or an already-unsent row, learns only 404', async () => {
  updates = []; emits.length = 0;
  updateResult = { rows: [], rowCount: 0 };
  const res = await del('/api/flocks/12/messages/34');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(emits.length, 0, 'no fan-out for nothing');
});

test('the flock fan-out reaches the room path and the sender, ids only', async () => {
  updates = []; emits.length = 0;
  updateResult = { rows: [{ id: 34 }], rowCount: 1 };
  await del('/api/flocks/12/messages/34');
  const own = emits.find((e) => e.room === 'user:5');
  assert.ok(own, 'the sender hears their own unsend');
  assert.strictEqual(own.event, 'flock_message_unsent');
  assert.deepStrictEqual(own.payload, { flockId: 12, messageId: 34 });
});

test('the DM unsend goes to exactly the two participants', async () => {
  updates = []; emits.length = 0;
  updateResult = { rows: [{ id: 77, receiver_id: 8 }], rowCount: 1 };
  const res = await del('/api/dm/messages/77');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(emits.map((e) => e.room).sort(), ['user:5', 'user:8']);
  for (const e of emits) {
    assert.strictEqual(e.event, 'dm_message_unsent');
    assert.deepStrictEqual(e.payload, { messageId: 77, senderId: 5 });
  }
  // The audience is asked about THIS pair, the receiver taken from the row the
  // UPDATE returned rather than from anything the caller sent.
  assert.deepStrictEqual(audienceAsks, [['block', 5, 8], ['ban', 8]]);
});

// A block does not stop a sender retracting their own words, so the tombstone is written
// regardless.
test('a blocked pair: the tombstone lands and only the sender\'s own devices hear it', async () => {
  updates = []; emits.length = 0;
  blockedPair = true;
  updateResult = { rows: [{ id: 77, receiver_id: 8 }], rowCount: 1 };
  const res = await del('/api/dm/messages/77');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(updates.length, 1, 'the unsend itself is never refused');
  assert.deepStrictEqual(emits.map((e) => e.room), ['user:5'],
    'nothing reaches the other side of a block, in either direction');
  assert.deepStrictEqual(emits[0].payload, { messageId: 77, senderId: 5 });
});

test('a banned counterpart is not told either, the same audience as the flock twin', async () => {
  updates = []; emits.length = 0;
  bannedIds = [8];
  updateResult = { rows: [{ id: 77, receiver_id: 8 }], rowCount: 1 };
  const res = await del('/api/dm/messages/77');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(updates.length, 1);
  assert.deepStrictEqual(emits.map((e) => e.room), ['user:5']);
});

test('an audience that cannot be read fails closed and never costs the unsend', async () => {
  // The tombstone is already written when this is asked.
  updates = []; emits.length = 0;
  audienceUnreadable = true;
  updateResult = { rows: [{ id: 77, receiver_id: 8 }], rowCount: 1 };
  const res = await del('/api/dm/messages/77');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { success: true });
  assert.deepStrictEqual(emits.map((e) => e.room), ['user:5'], 'when in doubt the counterpart hears nothing');
});

const SRC = fs.readFileSync(path.join(__dirname, '..', 'routes', 'messages.js'), 'utf8');

test('unsend is an UPDATE; nothing in messages.js deletes a CONTENT row', () => {
  // Reactions and DM venue votes are legitimately deleted when taken back; a removed
  // reaction is not evidence of anything.
  const DELETE_MESSAGES = /DELETE FROM\s+messages\b/i;
  assert.ok(DELETE_MESSAGES.test('DELETE FROM messages WHERE id = 1'), 'the pattern itself must catch a delete');
  assert.ok(!DELETE_MESSAGES.test(SRC), 'flock messages retire, never delete');
  const DELETE_DMS = /DELETE FROM\s+direct_messages\b/i;
  assert.ok(DELETE_DMS.test('DELETE FROM direct_messages WHERE id = 1'), 'the pattern itself must catch a delete');
  assert.ok(!DELETE_DMS.test(SRC), 'DMs retire, never delete');
});

test('every hidden-row filter pairs with the tombstone filter', () => {
  // The two filter spellings this file uses.
  const hiddenCount = (SRC.match(/is_hidden IS NOT TRUE|COALESCE\((?:\w+\.)?is_hidden, false\) = false/g) || []).length;
  const pairCount = (SRC.match(/sender_deleted_at IS NULL/g) || []).length;
  // The two unsend UPDATEs also carry the predicate (idempotence), so the
  // pair count is the filter count plus exactly those two statements.
  assert.strictEqual(pairCount, hiddenCount + 2,
    `every is_hidden filter must carry the tombstone twin: ${hiddenCount} filters, ${pairCount} tombstone predicates`);
});

test('the tombstone filter rides beyond routes/messages.js', () => {
  // pushHelper.unreadBadge counts unread DMs for the app icon badge.
  const PUSH = fs.readFileSync(path.join(__dirname, '..', 'services', 'pushHelper.js'), 'utf8');
  const badgeFn = PUSH.slice(PUSH.indexOf('async function unreadBadge'), PUSH.indexOf('async function deliver'));
  assert.match(badgeFn, /sender_deleted_at IS NULL/,
    'the badge count must exclude tombstoned rows the app can never clear');

  const SOCK = fs.readFileSync(path.join(__dirname, '..', 'sockets', 'handlers.js'), 'utf8');
  const sockPairs = (SOCK.match(/sender_deleted_at IS NULL/g) || []).length;
  assert.ok(sockPairs >= 2,
    `the socket transport must carry the tombstone twin on the reply lookup and dm_react (found ${sockPairs})`);
});

test('the migration carries both columns', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '055_message_unsend.sql'), 'utf8');
  assert.match(mig, /ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_deleted_at TIMESTAMPTZ;/);
  assert.match(mig, /ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS sender_deleted_at TIMESTAMPTZ;/);
});
