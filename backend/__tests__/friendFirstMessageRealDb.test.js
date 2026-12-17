// Run: node --test  (from backend/)
//
// THE FIRST MESSAGE TO SOMEBODY WHO IS NOT A FRIEND GOES WITH THE FRIEND
// REQUEST, ON A REAL DATABASE (migration 142).
//
// A direct message needs an accepted friendship or an earlier message, so the
// first thing typed to a new person was refused. It now travels on the
// request: the person asked reads it beside Accept and Decline, and an accept
// puts it in the conversation. What has to stay true is checked here against
// the real routers and the real constraints: nothing opens a thread before a
// yes, one message and no more, a decline is never visible to the person
// declined, and no message is stored twice or lost on an accept.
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

const PG_PORT = pickEmbeddedPgPort('friendFirstMessageRealDb');
const DB_NAME = 'flock_friend_first_message_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-friend-first-message';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;

let pg;
let pool;
let dataDir;
let server;
let base;
let signUserToken;
let hasDmRelationship;
let seq = 0;

// Every live event, as [room, event, payload].
const emitted = [];
const io = {
  to: (room) => ({ emit: (event, payload) => emitted.push([room, event, payload]) }),
  in: () => ({ fetchSockets: async () => [] }),
  sockets: { adapter: { rooms: new Map() } },
};
const heard = (userId, event) => emitted.filter(([room, e]) => room === `user:${userId}` && e === event).map(([, , p]) => p);

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-friend-first-message-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'friendFirstMessageRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);
  ({ signUserToken } = require('../middleware/auth'));
  ({ hasDmRelationship } = require('../utils/relationships'));
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/friends', require('../routes/friends'));
  app.use('/api', require('../routes/messages'));
  app.use('/api', require('../routes/moderation'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'friendFirstMessageRealDb');
});

async function user(name) {
  seq += 1;
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified) VALUES ($1, 'x', $2, true) RETURNING *`,
    [`first${seq}.${Date.now()}@example.com`, name]
  );
  return { ...u, token: signUserToken(u) };
}
async function call(who, method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json() };
}
const ask = (from, to, message, client_id) => call(from, 'POST', '/api/friends/request', { user_id: to.id, ...(message ? { message } : {}), ...(client_id ? { client_id } : {}) });
const accept = (who, from) => call(who, 'POST', '/api/friends/accept', { user_id: from.id });
const decline = (who, from) => call(who, 'POST', '/api/friends/decline', { user_id: from.id });
const requestsOf = async (who) => (await call(who, 'GET', '/api/friends/pending')).body.requests;
const waitingOf = async (who) => (await call(who, 'GET', '/api/dm')).body.waiting;
const thread = async (who, other) => (await call(who, 'GET', `/api/dm/${other.id}`)).body.messages;
const dmCount = async (a, b) => (await pool.query(
  'SELECT COUNT(*)::int AS n FROM direct_messages WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)', [a.id, b.id])).rows[0].n;
const rowOf = async (from, to) => (await pool.query('SELECT * FROM friendships WHERE requester_id = $1 AND addressee_id = $2', [from.id, to.id])).rows[0];

test('the message goes with the request, and opens nothing until the answer is yes', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  const sent = await ask(ann, bob, 'hey, it is Ann from chem', 'c1');
  assert.strictEqual(sent.status, 200);
  assert.strictEqual(sent.body.status, 'pending');
  assert.strictEqual(sent.body.first_message, 'held');

  // Bob reads it on the request, live and on a reload.
  assert.deepStrictEqual(heard(bob.id, 'friend_request_received').map((p) => p.firstMessage), ['hey, it is Ann from chem']);
  assert.deepStrictEqual((await requestsOf(bob)).map((r) => r.first_message), ['hey, it is Ann from chem']);

  // No relationship, no thread, and Ann cannot write again by the other door.
  assert.strictEqual(await dmCount(ann, bob), 0);
  assert.strictEqual(await hasDmRelationship(ann.id, bob.id), false);
  assert.strictEqual((await call(ann, 'POST', `/api/dm/${bob.id}`, { message_text: 'hello?' })).status, 403);
  assert.strictEqual((await call(bob, 'POST', `/api/dm/${ann.id}`, { message_text: 'who is this' })).status, 403);

  // Ann keeps her own message across a relaunch, and Bob's list says nothing.
  assert.deepStrictEqual((await waitingOf(ann)).map((w) => [w.userId, w.name, w.message, w.clientId]), [[bob.id, 'Bob', 'hey, it is Ann from chem', 'c1']]);
  assert.deepStrictEqual(await waitingOf(bob), []);
});

test('accepting puts it in the conversation once, at the time it was written', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'free tonight?', 'c2');
  await pool.query("UPDATE friendships SET first_message_at = first_message_at - INTERVAL '1 day' WHERE requester_id = $1", [ann.id]);
  const written = (await rowOf(ann, bob)).first_message_at;

  // Two taps on Accept at once.
  const answers = await Promise.all([accept(bob, ann), accept(bob, ann)]);
  assert.deepStrictEqual(answers.map((a) => a.status), [200, 200]);

  const forBob = await thread(bob, ann);
  assert.deepStrictEqual(forBob.map((m) => [m.sender_id, m.message_text]), [[ann.id, 'free tonight?']]);
  assert.strictEqual(new Date(forBob[0].created_at).getTime(), new Date(written).getTime());
  assert.strictEqual((await rowOf(ann, bob)).first_message, null);
  assert.deepStrictEqual(await waitingOf(ann), []);

  // Live, to both: the id that settles Ann's bubble goes to Ann alone.
  const [toBob] = heard(bob.id, 'new_dm');
  const [toAnn] = heard(ann.id, 'new_dm');
  assert.strictEqual(toBob.message_text, 'free tonight?');
  assert.strictEqual(toBob.sender_name, 'Ann');
  assert.ok(!('client_id' in toBob));
  assert.strictEqual(toAnn.client_id, 'c2');
  assert.strictEqual(heard(bob.id, 'new_dm').length, 1);

  // The same send again, by an app that never heard: the row that is there.
  const again = await call(ann, 'POST', `/api/dm/${bob.id}`, { message_text: 'free tonight?', client_id: 'c2' });
  assert.strictEqual(again.body.repeat, true);
  assert.strictEqual(await dmCount(ann, bob), 1);
});

test('one message per request, and a repeat of the same send is not a second one', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'one', 'c3');
  assert.strictEqual((await ask(ann, bob, 'one', 'c3')).body.first_message, 'held');
  assert.strictEqual((await ask(ann, bob, 'two', 'c4')).body.first_message, 'already');
  assert.deepStrictEqual((await requestsOf(bob)).map((r) => r.first_message), ['one']);
  assert.strictEqual(heard(bob.id, 'friend_request_received').length, 1);
});

test('a request already waiting takes the message', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  assert.strictEqual((await ask(ann, bob)).body.first_message, undefined);
  assert.strictEqual((await ask(ann, bob, 'forgot to say hi', 'c5')).body.first_message, 'held');
  assert.deepStrictEqual((await requestsOf(bob)).map((r) => r.first_message), ['forgot to say hi']);
});

test('a decline cannot be told from a request still waiting', async () => {
  const [ann, bob, cat] = [await user('Ann'), await user('Bob'), await user('Cat')];
  for (const other of [bob, cat]) await ask(ann, other);
  await decline(bob, ann);
  const declined = await ask(ann, bob, 'hi there', 'c6');
  const waiting = await ask(ann, cat, 'hi there', 'c7');
  assert.deepStrictEqual(declined, waiting);
  assert.deepStrictEqual(await ask(ann, bob, 'more', 'c8'), await ask(ann, cat, 'more', 'c9'));
  assert.deepStrictEqual((await waitingOf(ann)).map((w) => w.userId).sort(), [bob.id, cat.id].sort());
  // And the person who said no is not written to.
  assert.deepStrictEqual(await requestsOf(bob), []);
  assert.strictEqual(heard(bob.id, 'friend_request_received').length, 1);
  assert.strictEqual(await dmCount(ann, bob), 0);
});

test('cancelling takes the message back, declined or not', async () => {
  const [ann, bob, cat] = [await user('Ann'), await user('Bob'), await user('Cat')];
  await ask(ann, bob, 'hi', 'c10');
  await ask(ann, cat, 'hi', 'c11');
  await decline(cat, ann);
  for (const other of [bob, cat]) {
    assert.strictEqual((await call(ann, 'DELETE', `/api/friends/request/${other.id}`)).status, 200);
  }
  assert.deepStrictEqual(await waitingOf(ann), []);
  assert.strictEqual(await rowOf(ann, bob), undefined);
  assert.strictEqual((await rowOf(ann, cat)).first_message, null);
});

test('writing to somebody who already asked is a yes, and theirs is delivered', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'hi bob', 'c12');
  const back = await ask(bob, ann, 'hi ann', 'c13');
  // 'accepted' means the caller's own message was not taken: the app sends it.
  assert.strictEqual(back.body.status, 'accepted');
  assert.strictEqual(back.body.first_message, undefined);
  assert.strictEqual((await call(bob, 'POST', `/api/dm/${ann.id}`, { message_text: 'hi ann', client_id: 'c13' })).status, 201);
  assert.deepStrictEqual((await thread(ann, bob)).map((m) => m.message_text), ['hi bob', 'hi ann']);
});

test('a request that turns round does not carry the other person\'s words', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'from ann', 'c14');
  await decline(bob, ann);
  // Their cancel leaves 'withdrawn'; put words back on it to prove the revive drops them.
  await call(ann, 'DELETE', `/api/friends/request/${bob.id}`);
  await pool.query("UPDATE friendships SET first_message = 'from ann' WHERE requester_id = $1", [ann.id]);
  await ask(bob, ann);
  assert.deepStrictEqual((await requestsOf(ann)).map((r) => r.first_message), [null]);
});

test('the words are screened, capped and stripped, whoever is behind the id', async () => {
  const ann = await user('Ann');
  const nobody = { id: 2147483000 };
  const bob = await user('Bob');
  // Passes between friends (the chat list), and not from a stranger.
  const { moderateChatText } = require('../utils/moderation');
  const rude = 'nice ass';
  assert.strictEqual(moderateChatText(rude).allowed, true);
  const refused = await ask(ann, bob, rude, 'c15');
  assert.strictEqual(refused.status, 400);
  assert.deepStrictEqual(await ask(ann, nobody, rude, 'c15'), refused);
  assert.strictEqual(await rowOf(ann, bob), undefined);
  assert.strictEqual((await ask(ann, bob, 'a'.repeat(1001))).status, 400);
  await ask(ann, bob, '<b>hi</b>', 'not a token!');
  const row = await rowOf(ann, bob);
  assert.strictEqual(row.first_message, 'hi');
  assert.strictEqual(row.first_message_client_id, null);
});

test('a block ends it, and a report on the person carries the message', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'send me your address', 'c16');
  const report = await call(bob, 'POST', '/api/reports', { content_type: 'profile', reported_user_id: ann.id, reason: 'harassment', details: 'do not know them' });
  assert.strictEqual(report.status, 201);
  const { rows: [filed] } = await pool.query('SELECT details FROM content_reports WHERE reporter_id = $1', [bob.id]);
  assert.strictEqual(filed.details, 'do not know them\n\nMessage on their friend request: send me your address');
  await call(bob, 'POST', `/api/blocks/${ann.id}`);
  assert.strictEqual(await rowOf(ann, bob), undefined);
  assert.deepStrictEqual(await waitingOf(ann), []);
  assert.strictEqual(await dmCount(ann, bob), 0);
});
