// Run: node --test  (from backend/)
//
// A RETRY OF A MESSAGE THAT WAS ALREADY STORED, ON A REAL DATABASE.
//
// The app waits a few seconds for its own message to come back and, hearing
// nothing, shows "Didn't send. Tap to retry". On a connection that dropped
// between the insert and the answer the row is there, and the retry used to
// store it again: everybody else in the chat read the same line twice, and a
// photo was screened and paid for twice.
//
// Migration 141 keeps the id the app gave the send on its row, under a unique
// index per sender. The four send paths (two sockets, two routes) ask before
// they store anything, and a send whose id already names a row of the same
// conversation is answered with that row and nothing else happens.
//
// Walked here through the real messages router and the real socket handlers
// on an embedded Postgres, so the index, the ON CONFLICT clause that names it
// and both history reads are the real ones.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('sendOnceRealDb');
const DB_NAME = 'flock_send_once_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-send-once';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;

let pg;
let pool;
let dataDir;
let server;
let base;
let signUserToken;
let handlers;
let seq = 0;

// What the routes and the sockets deliver through: every emit, by room.
let emitted = [];
const io = {
  sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
  to(room) {
    const op = {
      except() { return op; },
      emit(event, payload) { emitted.push({ room, event, payload }); },
    };
    return op;
  },
};

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-send-once-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'sendOnceRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);
  ({ signUserToken } = require('../middleware/auth'));
  handlers = require('../sockets/handlers');
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api', require('../routes/messages'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'sendOnceRealDb');
});

test.beforeEach(() => { emitted = []; });

async function user(name) {
  seq += 1;
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified) VALUES ($1, 'x', $2, true) RETURNING *`,
    [`once${seq}.${Date.now()}@example.com`, name]
  );
  return { ...u, token: signUserToken(u) };
}

async function plan(creator, ...others) {
  const { rows: [f] } = await pool.query(
    `INSERT INTO flocks (name, creator_id, status, event_time)
     VALUES ('Friday', $1, 'planning', (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days') RETURNING id`,
    [creator.id]
  );
  for (const u of [creator, ...others]) {
    // eslint-disable-next-line no-await-in-loop
    await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [f.id, u.id]);
  }
  return f.id;
}

async function befriend(a, b) {
  await pool.query("INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')", [a.id, b.id]);
}

async function call(method, p, who, body) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${who.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

// One connected device of `who`: what it was sent, and its handlers.
function device(who) {
  handlers.__resetRateLimiters();
  const got = [];
  const on = new Map();
  const socket = {
    id: `sock-${who.id}-${got.length}-${Math.random()}`,
    user: { id: who.id, name: who.name },
    rooms: new Set(),
    handshake: null,
    on(event, handler) { on.set(event, handler); },
    join(room) { socket.rooms.add(room); },
    leave(room) { socket.rooms.delete(room); },
    emit(event, payload) { got.push({ event, payload }); },
    to(room) {
      const op = {
        except() { return op; },
        emit(event, payload) { emitted.push({ room, event, payload }); },
      };
      return op;
    },
    disconnect() {},
  };
  handlers.registerHandlers(io, socket);
  return { got, fire: (event, data) => on.get(event)(data) };
}

// The route answers before it delivers; one turn lets the delivery finish.
const settle = () => new Promise((r) => setTimeout(r, 60));
const flockRows = async (flockId) => (await pool.query(
  'SELECT id, sender_id, message_text, client_id FROM messages WHERE flock_id = $1 ORDER BY id', [flockId]
)).rows;
const dmRows = async (a, b) => (await pool.query(
  'SELECT id, sender_id, message_text, client_id FROM direct_messages WHERE sender_id = $1 AND receiver_id = $2 ORDER BY id', [a.id, b.id]
)).rows;
const sentTo = (who, event) => emitted.filter((e) => e.room === `user:${who.id}` && e.event === event);
// The route answers before it delivers, so the first delivery is waited for and
// not given a fixed moment: under a loaded suite 60ms was not always enough.
const delivered = async (who, event) => {
  for (let i = 0; i < 500 && sentTo(who, event).length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
};

test('a flock message sent twice over the route under one id is one row, delivered once', async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const flockId = await plan(ava, ben);

  const first = await call('POST', `/api/flocks/${flockId}/messages`, ava, { message_text: 'on my way', client_id: 'c-route-1' });
  assert.strictEqual(first.status, 201, first.text);
  await delivered(ben, 'new_message');
  const again = await call('POST', `/api/flocks/${flockId}/messages`, ava, { message_text: 'on my way', client_id: 'c-route-1' });
  assert.strictEqual(again.status, 200, again.text);
  assert.strictEqual(again.body.repeat, true);
  assert.strictEqual(again.body.message.id, first.body.message.id, 'the retry is answered with the row the first send stored');
  assert.strictEqual(again.body.message.client_id, 'c-route-1');
  assert.strictEqual(again.body.message.message_text, 'on my way');
  await settle();

  const rows = await flockRows(flockId);
  assert.strictEqual(rows.length, 1, 'one row');
  assert.strictEqual(rows[0].client_id, 'c-route-1');
  assert.strictEqual(sentTo(ben, 'new_message').length, 1, 'the other member reads it once');
  assert.ok(sentTo(ben, 'new_message').every((e) => !('client_id' in e.payload)), "and is never handed the sender's id");
});

test('the same over the socket, and a retry that falls back to the route after the socket send landed', async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const flockId = await plan(ava, ben);
  const phone = device(ava);

  await phone.fire('send_message', { flockId, message_text: 'here', client_id: 'c-sock-1' });
  await phone.fire('send_message', { flockId, message_text: 'here', client_id: 'c-sock-1' });
  const viaRoute = await call('POST', `/api/flocks/${flockId}/messages`, ava, { message_text: 'here', client_id: 'c-sock-1' });
  await settle();

  const rows = await flockRows(flockId);
  assert.strictEqual(rows.length, 1, 'three sends, one row');
  assert.strictEqual(viaRoute.status, 200);
  assert.strictEqual(viaRoute.body.message.id, rows[0].id);
  assert.strictEqual(sentTo(ben, 'new_message').length, 1);
  // The first send went to the whole account; the repeat went to the socket
  // that asked and nowhere else.
  assert.strictEqual(sentTo(ava, 'new_message').length, 1);
  const repeat = phone.got.filter((e) => e.event === 'new_message');
  assert.strictEqual(repeat.length, 1);
  assert.strictEqual(repeat[0].payload.id, rows[0].id);
  assert.strictEqual(repeat[0].payload.client_id, 'c-sock-1');
  assert.strictEqual(repeat[0].payload.sender_name, 'Ava');
  assert.ok(!phone.got.some((e) => e.event === 'error'), JSON.stringify(phone.got));
});

test('two copies of one send arriving together store one row and both are answered with it', async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const flockId = await plan(ava, ben);

  const both = await Promise.all([1, 2, 3, 4].map(() => (
    call('POST', `/api/flocks/${flockId}/messages`, ava, { message_text: 'same', client_id: 'c-race-1' })
  )));
  await settle();

  const rows = await flockRows(flockId);
  assert.strictEqual(rows.length, 1, 'the unique index lets one in');
  for (const res of both) {
    assert.ok(res.status === 201 || res.status === 200, res.text);
    assert.strictEqual(res.body.message.id, rows[0].id);
  }
  assert.strictEqual(both.filter((r) => r.status === 201).length, 1, 'one of them created it');
  assert.strictEqual(sentTo(ben, 'new_message').length, 1);
});

test('an id is one send of one sender in one conversation, and anything else is a new message', async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const first = await plan(ava, ben);
  const second = await plan(ava, ben);

  const a = await call('POST', `/api/flocks/${first}/messages`, ava, { message_text: 'ok', client_id: 'c-shared' });
  // Another sender who happens to mint the same id: their own row, id kept.
  const b = await call('POST', `/api/flocks/${first}/messages`, ben, { message_text: 'ok', client_id: 'c-shared' });
  // The same sender, the same id, a different plan: stored, with no id.
  const c = await call('POST', `/api/flocks/${second}/messages`, ava, { message_text: 'ok', client_id: 'c-shared' });
  assert.deepStrictEqual([a.status, b.status, c.status], [201, 201, 201], a.text + b.text + c.text);
  assert.strictEqual(c.body.message.client_id, 'c-shared', 'the sender still gets their id back on the answer');
  assert.deepStrictEqual((await flockRows(first)).map((r) => [r.sender_id, r.client_id]), [[ava.id, 'c-shared'], [ben.id, 'c-shared']]);
  assert.deepStrictEqual((await flockRows(second)).map((r) => r.client_id), [null]);

  // A message its sender unsent is gone; sending under its id again is a new
  // message, not an answer that hands the unsent one back.
  await pool.query('UPDATE messages SET sender_deleted_at = NOW() WHERE id = $1', [a.body.message.id]);
  const d = await call('POST', `/api/flocks/${first}/messages`, ava, { message_text: 'ok', client_id: 'c-shared' });
  assert.strictEqual(d.status, 201, d.text);
  assert.notStrictEqual(d.body.message.id, a.body.message.id);

  // The same for a message a moderator took down: a retry under its id is
  // never answered with the hidden row.
  const g = await call('POST', `/api/flocks/${first}/messages`, ben, { message_text: 'see you there', client_id: 'c-hidden' });
  await pool.query('UPDATE messages SET is_hidden = TRUE WHERE id = $1', [g.body.message.id]);
  const h = await call('POST', `/api/flocks/${first}/messages`, ben, { message_text: 'see you there', client_id: 'c-hidden' });
  assert.strictEqual(h.status, 201, h.text);
  assert.notStrictEqual(h.body.message.id, g.body.message.id);
  assert.notStrictEqual(h.body.repeat, true);

  // A send with no id is never held back by anything.
  const e = await call('POST', `/api/flocks/${first}/messages`, ava, { message_text: 'ok' });
  const f = await call('POST', `/api/flocks/${first}/messages`, ava, { message_text: 'ok' });
  assert.deepStrictEqual([e.status, f.status], [201, 201]);
  assert.notStrictEqual(e.body.message.id, f.body.message.id);
});

test("the flock history returns the id on the reader's own rows and on nobody else's", async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const flockId = await plan(ava, ben);
  await call('POST', `/api/flocks/${flockId}/messages`, ava, { message_text: 'mine', client_id: 'c-ava-1' });
  await call('POST', `/api/flocks/${flockId}/messages`, ben, { message_text: 'his', client_id: 'c-ben-1' });

  const asAva = await call('GET', `/api/flocks/${flockId}/messages`, ava);
  assert.strictEqual(asAva.status, 200, asAva.text);
  const seen = Object.fromEntries(asAva.body.messages.map((m) => [m.message_text, m.client_id]));
  assert.strictEqual(seen.mine, 'c-ava-1', 'how a bubble still waiting for its echo is tied to its row');
  assert.strictEqual(seen.his, null);

  const asBen = await call('GET', `/api/flocks/${flockId}/messages`, ben);
  const seenByBen = Object.fromEntries(asBen.body.messages.map((m) => [m.message_text, m.client_id]));
  assert.strictEqual(seenByBen.mine, null);
  assert.strictEqual(seenByBen.his, 'c-ben-1');
});

test('a DM sent twice under one id, by the route and by the socket, is one row and reaches the other person once', async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  const cy = await user('Cy');
  await befriend(ava, ben);
  await befriend(ava, cy);

  const first = await call('POST', `/api/dm/${ben.id}`, ava, { message_text: 'outside', client_id: 'c-dm-1' });
  assert.strictEqual(first.status, 201, first.text);
  await settle();
  const again = await call('POST', `/api/dm/${ben.id}`, ava, { message_text: 'outside', client_id: 'c-dm-1' });
  assert.strictEqual(again.status, 200, again.text);
  assert.strictEqual(again.body.message.id, first.body.message.id);
  const phone = device(ava);
  await phone.fire('send_dm', { receiverId: ben.id, message_text: 'outside', client_id: 'c-dm-1' });
  await settle();

  assert.strictEqual((await dmRows(ava, ben)).length, 1, 'three sends, one row');
  assert.strictEqual(sentTo(ben, 'new_dm').length, 1);
  const repeat = phone.got.filter((e) => e.event === 'new_dm');
  assert.strictEqual(repeat.length, 1);
  assert.strictEqual(repeat[0].payload.id, first.body.message.id);
  assert.strictEqual(repeat[0].payload.client_id, 'c-dm-1');
  assert.ok(!phone.got.some((e) => e.event === 'error'), JSON.stringify(phone.got));

  // The same id toward somebody else is a new message, stored with no id.
  const other = await call('POST', `/api/dm/${cy.id}`, ava, { message_text: 'outside', client_id: 'c-dm-1' });
  assert.strictEqual(other.status, 201, other.text);
  assert.deepStrictEqual((await dmRows(ava, cy)).map((r) => r.client_id), [null]);

  // And a socket send, twice, in a thread of its own.
  await phone.fire('send_dm', { receiverId: cy.id, message_text: 'two', client_id: 'c-dm-2' });
  await phone.fire('send_dm', { receiverId: cy.id, message_text: 'two', client_id: 'c-dm-2' });
  assert.deepStrictEqual((await dmRows(ava, cy)).map((r) => r.client_id), [null, 'c-dm-2']);
});

test("the DM history returns the id on the reader's own rows only", async () => {
  const ava = await user('Ava');
  const ben = await user('Ben');
  await befriend(ava, ben);
  await call('POST', `/api/dm/${ben.id}`, ava, { message_text: 'mine', client_id: 'c-dm-ava' });
  await call('POST', `/api/dm/${ava.id}`, ben, { message_text: 'his', client_id: 'c-dm-ben' });

  const asAva = await call('GET', `/api/dm/${ben.id}`, ava);
  assert.strictEqual(asAva.status, 200, asAva.text);
  const seen = Object.fromEntries(asAva.body.messages.map((m) => [m.message_text, m.client_id]));
  assert.strictEqual(seen.mine, 'c-dm-ava');
  assert.strictEqual(seen.his, null);
});
