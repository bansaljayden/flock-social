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
  // Bob's own is stored with the answer, so it is there if his app closes now,
  // and the send his app makes on 'accepted' is a repeat of it.
  assert.strictEqual(await dmCount(ann, bob), 2);
  assert.strictEqual(heard(ann.id, 'new_dm').filter((m) => m.message_text === 'hi ann').length, 1);
  assert.strictEqual(back.body.status, 'accepted');
  assert.strictEqual(back.body.first_message, undefined);
  assert.strictEqual((await call(bob, 'POST', `/api/dm/${ann.id}`, { message_text: 'hi ann', client_id: 'c13' })).body.repeat, true);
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

// --- What a review of the first version found (2026-12-16) -----------------

const listOf = async (who) => (await call(who, 'GET', '/api/dm')).body;
const until = async (check) => { for (let i = 0; i < 250 && !(await check()); i += 1) await new Promise((r) => setTimeout(r, 20)); };
const sentOf = async (who) => (await call(who, 'GET', '/api/friends/outgoing')).body.requests;
const age = (from, to, hours) => pool.query(
  "UPDATE friendships SET created_at = created_at - make_interval(hours => $3), asked_at = asked_at - make_interval(hours => $3) WHERE requester_id = $1 AND addressee_id = $2", [from.id, to.id, hours]);
// Run `step` the first time a statement matching `when` has been answered.
async function after(when, step, run) {
  const real = pool.query;
  let done = false;
  pool.query = async function patched(...args) {
    const r = await real.apply(pool, args);
    if (!done && when.test(typeof args[0] === 'string' ? args[0] : '')) { done = true; await step(); }
    return r;
  };
  try { return await run(); } finally { pool.query = real; assert.ok(done, 'the step ran'); }
}

test('an accept cut short before the message moved is finished by the next look', async () => {
  for (const finish of [(ann, bob) => accept(bob, ann), (ann) => listOf(ann), (ann, bob) => listOf(bob)]) {
    const [ann, bob] = [await user('Ann'), await user('Bob')];
    await ask(ann, bob, 'still here', 'd1');
    await pool.query("UPDATE friendships SET status = 'accepted' WHERE requester_id = $1", [ann.id]);
    await finish(ann, bob);
    await until(async () => await dmCount(ann, bob) === 1);
    assert.deepStrictEqual((await thread(bob, ann)).map((m) => m.message_text), ['still here']);
    assert.strictEqual((await rowOf(ann, bob)).first_message, null);
  }
});

test('the list read that finishes one has it', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'still here', 'd2');
  await pool.query("UPDATE friendships SET status = 'accepted' WHERE requester_id = $1", [ann.id]);
  // Bob opens the app cold, with no socket yet: his first list has it, unread.
  const list = await listOf(bob);
  assert.deepStrictEqual(list.conversations.map((c) => [c.userId, c.lastMessage, c.unread]), [[ann.id, 'still here', 1]]);
  assert.deepStrictEqual((await listOf(ann)).waiting, []);
});

test('a request is never there without its words', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  let seen;
  await after(/INSERT INTO friendships/, async () => { seen = await rowOf(ann, bob); }, () => ask(ann, bob, 'hello', 'd3'));
  assert.strictEqual(seen.first_message, 'hello');
  // Nor one sent again after a decline.
  await decline(bob, ann);
  await call(ann, 'DELETE', `/api/friends/request/${bob.id}`);
  await age(ann, bob, 25);
  await after(/UPDATE friendships SET status = 'pending'/, async () => { seen = await rowOf(ann, bob); }, () => ask(ann, bob, 'hello again', 'd4'));
  assert.deepStrictEqual([seen.status, seen.first_message], ['pending', 'hello again']);
  assert.deepStrictEqual(heard(bob.id, 'friend_request_received').map((p) => p.firstMessage), ['hello', 'hello again']);
});

test('accepted in the same instant: delivered once, and the app sending it again is a repeat', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  const answer = await after(/INSERT INTO friendships/, () => accept(bob, ann), () => ask(ann, bob, 'quick', 'd5'));
  assert.strictEqual(answer.body.status, 'accepted');
  assert.strictEqual((await call(ann, 'POST', `/api/dm/${bob.id}`, { message_text: 'quick', client_id: 'd5' })).body.repeat, true);
  assert.strictEqual(await dmCount(ann, bob), 1);
});

test('two requests that crossed deliver both messages and leave one friendship', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'from ann', 'd6');
  await pool.query("INSERT INTO friendships (requester_id, addressee_id, status, first_message, first_message_client_id, first_message_at) VALUES ($1, $2, 'pending', 'from bob', 'd7', NOW())", [bob.id, ann.id]);
  assert.strictEqual((await accept(ann, bob)).status, 200);
  assert.deepStrictEqual((await thread(ann, bob)).map((m) => m.message_text).sort(), ['from ann', 'from bob']);
  assert.strictEqual(heard(ann.id, 'new_dm').length, 2);
  const { rows } = await pool.query('SELECT status FROM friendships WHERE requester_id = ANY($1) AND addressee_id = ANY($1)', [[ann.id, bob.id]]);
  assert.deepStrictEqual(rows.map((r) => r.status), ['accepted']);
});

test('with the request budget spent, a declined request still answers as a pending one', async () => {
  const [ann, bob, cat] = [await user('Ann'), await user('Bob'), await user('Cat')];
  for (const other of [bob, cat]) { await ask(ann, other); await age(ann, other, 30); }
  await decline(bob, ann);
  let last;
  for (let id = 2146000000; id < 2146000200; id += 1) {
    last = await ask(ann, { id });
    if (id > 2146000150) break;
  }
  assert.strictEqual(last.status, 404);
  const fresh = await user('Dee');
  assert.strictEqual((await ask(ann, fresh)).status, 404, 'the budget is spent');
  const before = (await sentOf(ann)).map((r) => [r.id, r.created_at]);
  assert.deepStrictEqual(await ask(ann, bob, 'hi', 'e1'), await ask(ann, cat, 'hi', 'e2'));
  assert.deepStrictEqual((await sentOf(ann)).map((r) => [r.id, r.created_at]), before);
});

test('asking again a day later, and cancelling and asking again, look the same either way', async () => {
  const [ann, bob, cat] = [await user('Ann'), await user('Sam'), await user('Sam')];
  const same = async (step) => {
    const [x, y] = [await step(bob), await step(cat)];
    assert.deepStrictEqual(x, y);
    const times = (await sentOf(ann)).map((r) => new Date(r.created_at).getTime());
    assert.strictEqual(times.length, 2);
    assert.ok(Math.abs(times[0] - times[1]) < 60_000, 'both moved, or neither');
  };
  for (const other of [bob, cat]) { await ask(ann, other); await age(ann, other, 30); }
  await decline(bob, ann);
  await same((other) => ask(ann, other, 'hi', `f${other.id}`));
  await decline(bob, ann);
  for (const other of [bob, cat]) await age(ann, other, 3);
  await same(async (other) => {
    await call(ann, 'DELETE', `/api/friends/request/${other.id}`);
    return ask(ann, other);
  });
});

test('blocking and unblocking does not bring a declined request back', async () => {
  const [ann, bob, cat] = [await user('Ann'), await user('Bob'), await user('Cat')];
  for (const other of [bob, cat]) await ask(ann, other, 'hi', `g${other.id}`);
  await decline(bob, ann);
  for (const other of [bob, cat]) {
    await call(ann, 'POST', `/api/blocks/${other.id}`);
    await call(ann, 'DELETE', `/api/blocks/${other.id}`);
  }
  assert.deepStrictEqual(await sentOf(ann), []);
  assert.deepStrictEqual(await waitingOf(ann), []);
  // The cooldown is kept: asked again at once, it does not reach Bob.
  await ask(ann, bob);
  assert.deepStrictEqual(await requestsOf(bob), []);
});

test('a ban that lands during the accept keeps the message back, and lifting it lets it go', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'hi', 'h1');
  await after(/SET status = 'accepted'/, () => pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [ann.id]), () => accept(bob, ann));
  assert.strictEqual(await dmCount(ann, bob), 0);
  assert.deepStrictEqual(heard(bob.id, 'new_dm'), []);
  await pool.query('UPDATE users SET is_banned = FALSE WHERE id = $1', [ann.id]);
  await listOf(bob);
  await until(async () => await dmCount(ann, bob) === 1);
  assert.strictEqual(await dmCount(ann, bob), 1);
});

test('a request answered while its message was going on is not announced again', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob);
  await after(/first_message_hidden = \(status/, () => accept(bob, ann), () => ask(ann, bob, 'hi', 'i1'));
  assert.strictEqual(heard(bob.id, 'friend_request_received').length, 1);
  assert.strictEqual(await dmCount(ann, bob), 1);
});

test('a report does not show the reporter words written after they declined', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob);
  await decline(bob, ann);
  await ask(ann, bob, 'why not', 'j1');
  await call(bob, 'POST', '/api/reports', { content_type: 'profile', reported_user_id: ann.id, reason: 'harassment' });
  const { rows: [filed] } = await pool.query('SELECT details FROM content_reports WHERE reporter_id = $1', [bob.id]);
  assert.strictEqual(filed.details, null);
});

test('one that reached their open app says Delivered', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'hi', 'k1');
  io.sockets.adapter.rooms.set(`user:${bob.id}`, new Set(['phone']));
  await accept(bob, ann);
  io.sockets.adapter.rooms.delete(`user:${bob.id}`);
  assert.deepStrictEqual(heard(ann.id, 'dm_delivered').map((p) => p.withUserId), [bob.id]);
  assert.ok((await pool.query('SELECT delivered_at FROM direct_messages WHERE sender_id = $1', [ann.id])).rows[0].delivered_at);
});

test('Sent and the message carry one time between them, whatever is under the request', async () => {
  const gaps = async (ann) => {
    const sent = new Map((await sentOf(ann)).map((x) => [x.id, x.created_at]));
    return (await waitingOf(ann)).map((x) => x.sentAt === sent.get(x.userId));
  };
  const [ann, bob, cat] = [await user('Ann'), await user('Bob'), await user('Cat')];
  for (const other of [bob, cat]) { await ask(ann, other); await age(ann, other, 30); }
  await decline(bob, ann);
  for (const other of [bob, cat]) await ask(ann, other, 'hi', `l${other.id}`);
  assert.deepStrictEqual(await gaps(ann), [true, true]);
  // The pending one was already on their list, and is told it has words now.
  assert.deepStrictEqual(heard(cat.id, 'friend_request_received').map((x) => x.firstMessage), [undefined, 'hi']);
  await decline(bob, ann);
  for (const other of [bob, cat]) {
    await call(ann, 'DELETE', `/api/friends/request/${other.id}`);
    await ask(ann, other, 'again', `m${other.id}`);
  }
  assert.deepStrictEqual(await gaps(ann), [true, true]);
});

test('cancelled, a declined person comes back to Quick Add and costs a look, like anybody', async () => {
  const [ann, mid, bob, cat] = [await user('Ann'), await user('Mid'), await user('Bob'), await user('Cat')];
  for (const other of [ann, bob, cat]) await pool.query("INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')", [mid.id, other.id]);
  for (const other of [bob, cat]) await ask(ann, other);
  await decline(bob, ann);
  for (const other of [bob, cat]) await call(ann, 'DELETE', `/api/friends/request/${other.id}`);
  const quick = (await call(ann, 'GET', '/api/friends/suggestions')).body.suggestions.map((x) => x.id).sort();
  assert.deepStrictEqual(quick, [bob.id, cat.id].sort());

  for (let id = 2145000000; id < 2145000100; id += 1) await ask(ann, { id });
  const look = async (other) => call(ann, 'GET', `/api/friends/by-code/${(await call(other, 'GET', '/api/friends/my-code')).body.code}`);
  assert.deepStrictEqual(await look(bob), await look(cat));
});

test('words taken back do not land on the next request', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await after(/INSERT INTO friendships/, async () => {
    await call(ann, 'DELETE', `/api/friends/request/${bob.id}`);
    await ask(ann, bob);
  }, () => ask(ann, bob, 'taken back', 'n1'));
  assert.deepStrictEqual((await requestsOf(bob)).map((x) => x.first_message), [null]);
  // Nor come back off a row an older server withdrew without clearing it.
  const cat = await user('Cat');
  await ask(ann, cat, 'old words', 'n2');
  await decline(cat, ann);
  await pool.query("UPDATE friendships SET status = 'withdrawn' WHERE addressee_id = $1", [cat.id]);
  assert.strictEqual((await ask(ann, cat, 'new words', 'n3')).body.first_message, 'held');
  assert.deepStrictEqual((await waitingOf(ann)).map((w) => w.message), ['new words']);
});

test('a ban that lands while a request is going out is not followed by it', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await after(/INSERT INTO friendships/, () => pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [ann.id]), () => ask(ann, bob, 'hi', 'o1'));
  assert.deepStrictEqual(heard(bob.id, 'friend_request_received'), []);
});

test('asked again a day later by code, the words it has are in the live request', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob, 'the words', 'p1');
  await decline(bob, ann);
  await age(ann, bob, 30);
  const { code } = (await call(bob, 'GET', '/api/friends/my-code')).body;
  assert.strictEqual((await call(ann, 'POST', '/api/friends/add-by-code', { code })).status, 200);
  assert.deepStrictEqual(heard(bob.id, 'friend_request_received').map((x) => x.firstMessage), ['the words', 'the words']);
});

test('a second report adds a message written since the first, once', async () => {
  const [ann, bob] = [await user('Ann'), await user('Bob')];
  await ask(ann, bob);
  const file = () => call(bob, 'POST', '/api/reports', { content_type: 'profile', reported_user_id: ann.id, reason: 'harassment', details: 'odd' });
  await file();
  await ask(ann, bob, 'something worse', 'q1');
  await file();
  await file();
  const { rows } = await pool.query('SELECT details FROM content_reports WHERE reporter_id = $1', [bob.id]);
  assert.deepStrictEqual(rows.map((x) => x.details), ['odd\n\nMessage on their friend request: something worse']);
});

test('writing back to somebody who asked rings their phone with the words, once', async () => {
  const helper = require('../services/pushHelper');
  const real = helper.pushIfOfflineDebounced;
  const rang = [];
  helper.pushIfOfflineDebounced = async (_io, to, title, text, data) => { rang.push([to, title, text, data.type, data.senderId]); };
  try {
    const [ann, bob] = [await user('Ann'), await user('Bob')];
    await ask(ann, bob);
    await ask(bob, ann, 'yes, 8pm?', 'r1');
    await ask(bob, ann, 'yes, 8pm?', 'r1');
    assert.deepStrictEqual(rang, [[ann.id, 'Bob', 'yes, 8pm?', 'dm_message', String(bob.id)]]);
  } finally { helper.pushIfOfflineDebounced = real; }
});
