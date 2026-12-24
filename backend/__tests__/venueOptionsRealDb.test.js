'use strict';
// Run: node --test __tests__/venueOptionsRealDb.test.js (from backend/)
// Several places up for one plan's vote (utils/venueOptions.js), against a real database.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('venueOptionsRealDb');
const DB_NAME = 'flock_venue_options_db';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-venue-options';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;
delete process.env.GUEST_VOTES_FULL;

let pg;
let pool;
let dataDir;
let server;
let base;
let migrate;
let signUserToken;
let registerHandlers;
let venues;
let options;
let seq = 0;

const emits = [];
const io = {
  sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
  to(room) {
    const op = { except() { return op; }, emit(event, payload) { emits.push({ room, event, payload }); } };
    return op;
  },
  in() { return { socketsLeave() {}, disconnectSockets() {} }; },
  socketsLeave() {},
};

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-venue-options-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'venueOptionsRealDb', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);

  pool = require('../config/database');
  ({ migrate } = require('../db/migrate'));
  await migrate(pool);

  ({ signUserToken } = require('../middleware/auth'));
  ({ registerHandlers } = require('../sockets/handlers'));
  venues = require('../routes/venues');
  options = require('../utils/venueOptions');

  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/flocks', require('../routes/flocks'));
  app.use('/api/guest', require('../routes/guest').router);
  app.use('/api/flocks', venues);
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'venueOptionsRealDb');
});

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

async function mkUser(name) {
  seq += 1;
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified) VALUES ($1, 'x', $2, true) RETURNING *`,
    [`u${seq}-${Date.now()}@venueoptions.test`, name]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}

const join = (flockId, user) => pool.query(
  `INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')`, [flockId, user.id]
);

// A plan with its host and `others` in it, and its invite link.
async function mkPlan(host, others = [], { venue = null } = {}) {
  const flockId = (await pool.query(
    `INSERT INTO flocks (name, creator_id, event_time, venue_name)
     VALUES ('Friday', $1, (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', $2) RETURNING id`,
    [host.id, venue]
  )).rows[0].id;
  for (const u of [host, ...others]) await join(flockId, u);
  seq += 1;
  const link = `VenueOptions${seq}x${flockId}abcdefgh`;
  await pool.query('INSERT INTO flock_invite_links (token, flock_id, created_by) VALUES ($1, $2, $3)', [link, flockId, host.id]);
  return { flockId, link };
}

async function mkGuest(flockId, name = 'Gia') {
  return (await pool.query(
    `INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, $2, 'in') RETURNING id, guest_token`, [flockId, name]
  )).rows[0];
}

const idOf = (place) => `ChIJ${place.replace(/[^A-Za-z]/g, '')}000000000000000000`.slice(0, 27);

async function vote(flockId, user, place) {
  const r = await call('POST', `/api/flocks/${flockId}/vote`, {
    token: user.token, body: { venue_name: place, venue_id: idOf(place) },
  });
  assert.ok([200, 201].includes(r.status), r.text);
  return r.body.votes;
}
const unvote = async (flockId, user) => {
  const r = await call('DELETE', `/api/flocks/${flockId}/vote`, { token: user.token });
  assert.equal(r.status, 200, r.text);
  return r.body.votes;
};
const guestVote = (link, guest, place) => call('POST', `/api/guest/${link}/vote`, {
  body: { guestToken: guest.guest_token, venueName: place },
});
const memberList = async (flockId, user) => {
  const r = await call('GET', `/api/flocks/${flockId}/votes`, { token: user.token });
  assert.equal(r.status, 200, r.text);
  return r.body.votes;
};
const guestList = async (link) => {
  const r = await call('GET', `/api/guest/${link}`);
  assert.equal(r.status, 200, r.text);
  return r.body.venues.map((v) => [v.venue_name, v.votes]);
};
const counts = (votes) => votes.map((v) => [v.venue_name, v.vote_count]);
const recorded = async (flockId) => (await pool.query(
  'SELECT venue_name FROM flock_venue_options WHERE flock_id = $1 ORDER BY created_at, id', [flockId]
)).rows.map((r) => r.venue_name);

function socketFor(user) {
  seq += 1;
  const handlers = new Map();
  const sent = [];
  registerHandlers(io, {
    id: `venue-options-${seq}`,
    user: { id: user.id, name: user.name, role: 'user' },
    rooms: new Set(),
    data: {},
    handshake: { auth: {}, headers: {} },
    on(event, fn) { handlers.set(event, fn); },
    join() {},
    leave() {},
    emit(event, payload) { sent.push({ event, payload }); },
    to() { const op = { except() { return op; }, emit() {} }; return op; },
  });
  return { fire: (event, data) => handlers.get(event)(data), sent };
}

test('a host puts three places up one after another and all three are on every list', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId, link } = await mkPlan(host, [friend]);
  emits.length = 0;
  await vote(flockId, host, 'Kome');
  await vote(flockId, host, 'Bolete');
  const answer = await vote(flockId, host, 'Corvid');

  const all = [['Corvid', 1], ['Kome', 0], ['Bolete', 0]];
  assert.deepEqual(counts(answer), all, 'the voter\'s own answer');
  const list = await memberList(flockId, friend);
  assert.deepEqual(counts(list), all, 'the list a friend opens');
  assert.deepEqual(list[1], {
    venue_name: 'Kome', venue_id: idOf('Kome'), vote_count: 0, guest_count: 0, voters: [],
  });
  const heard = emits.filter((e) => e.room === `user:${friend.id}` && e.event === 'new_vote');
  assert.deepEqual(counts(heard[heard.length - 1].payload.votes), all, 'the event a friend hears');
  assert.equal(heard[heard.length - 1].payload.votes[1].mine, false);
  assert.deepEqual(await guestList(link), all, 'the page behind the link');

  const held = await pool.query('SELECT venue_name FROM venue_votes WHERE flock_id = $1', [flockId]);
  assert.deepEqual(held.rows, [{ venue_name: 'Corvid' }], 'one vote a person');
});

test('places put up over the socket stay too, and a refused name is never recorded', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId, link } = await mkPlan(host, [friend]);
  const socket = socketFor(host);
  emits.length = 0;
  for (const place of ['Kome', 'Bolete', 'Corvid']) {
    await socket.fire('vote_venue', { flockId, venue_name: place, venue_id: idOf(place) });
  }
  const all = [['Corvid', 1], ['Kome', 0], ['Bolete', 0]];
  const own = socket.sent.filter((e) => e.event === 'new_vote');
  assert.deepEqual(counts(own[own.length - 1].payload.votes), all);
  const heard = emits.filter((e) => e.room === `user:${friend.id}` && e.event === 'new_vote');
  assert.deepEqual(counts(heard[heard.length - 1].payload.votes), all);
  assert.deepEqual(await guestList(link), all);

  await socket.fire('vote_venue', { flockId, venue_name: 'Fuck This Bar' });
  assert.equal(socket.sent[socket.sent.length - 1].event, 'error');
  const r = await call('POST', `/api/flocks/${flockId}/vote`, { token: host.token, body: { venue_name: 'Fuck This Bar' } });
  assert.equal(r.status, 400);
  assert.deepEqual(await recorded(flockId), ['Kome', 'Bolete', 'Corvid']);
});

test('a guest on the link picks a place nobody votes for, and a vote alone never adds one', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  await vote(flockId, host, 'Kome');
  await vote(flockId, host, 'Bolete');
  const guest = await mkGuest(flockId);

  const picked = await guestVote(link, guest, 'Kome');
  assert.equal(picked.status, 201, picked.text);
  const list = await memberList(flockId, host);
  assert.deepEqual(Object.fromEntries(counts(list)), { Kome: 1, Bolete: 1 });
  assert.equal(list.find((v) => v.venue_name === 'Kome').venue_id, idOf('Kome'), 'a guest\'s place keeps its place id');

  const unknown = await guestVote(link, guest, 'Somewhere Else');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'That venue is not in this flock');

  assert.equal((await guestVote(link, guest, 'Bolete')).status, 201);
  assert.deepEqual(await guestList(link), [['Bolete', 2], ['Kome', 0]], 'and back at 0 when the guest moves on');
});

const suggest = (link, guest, place) => call('POST', `/api/guest/${link}/vote`, {
  body: { guestToken: guest.guest_token, place },
});

test('a guest puts a place up in their own words: it is on both lists with their vote, and stays when they move on', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const guest = await mkGuest(flockId);

  emits.length = 0;
  const up = await suggest(link, guest, '  Taco <b>Spot</b> ');
  assert.equal(up.status, 201, up.text);
  assert.equal(up.body.venueName, 'Taco Spot');
  assert.deepEqual(up.body.venues, [{ venue_name: 'Taco Spot', votes: 1 }]);
  assert.deepEqual(counts(await memberList(flockId, host)), [['Taco Spot', 1]]);
  const heard = emits.filter((e) => e.event === 'new_vote' && e.room === `user:${host.id}`);
  assert.equal(heard.length, 1);
  assert.equal(heard[0].payload.venue_name, 'Taco Spot');
  assert.deepEqual(counts(heard[0].payload.votes), [['Taco Spot', 1]]);

  assert.equal((await suggest(link, guest, 'Pizza Barn')).status, 201);
  assert.deepEqual(await guestList(link), [['Pizza Barn', 1], ['Taco Spot', 0]]);
  await vote(flockId, host, 'Taco Spot');
  assert.deepEqual(await guestList(link), [['Taco Spot', 1], ['Pizza Barn', 1]]);
});

test('a place the plan has already is voted for under the plan\'s own name, whoever put it there', async (t) => {
  process.env.GUEST_VOTES_FULL = 'on';
  t.after(() => { delete process.env.GUEST_VOTES_FULL; });
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host, [], { venue: 'Good Dog Bar' });
  const [gia, sam] = [await mkGuest(flockId), await mkGuest(flockId, 'Sam')];
  await vote(flockId, host, 'Kome');
  assert.equal((await suggest(link, gia, 'KOME')).body.venueName, 'Kome');
  assert.equal((await suggest(link, sam, 'good dog  bar')).body.venueName, 'Good Dog Bar');
  assert.deepEqual(await recorded(flockId), ['Kome'], 'nothing new was put up');
  assert.equal((await suggest(link, sam, 'Taco Spot')).body.venueName, 'Taco Spot');
  assert.equal((await suggest(link, gia, 'taco spot')).body.venueName, 'Taco Spot');
  assert.deepEqual(await recorded(flockId), ['Kome', 'Taco Spot']);
  assert.deepEqual(Object.fromEntries(await guestList(link)), { Kome: 1, 'Taco Spot': 2 });
});

test('a place with a link, a phone number, a slur, no words or too many is turned away, and nothing is written', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const guest = await mkGuest(flockId);
  for (const bad of ['tacos at www.tacos.com', 'call 610-555-0142', 'Fuck This Bar', '   ', '<b></b>', 'x'.repeat(81), ['Kome'], { name: 'Kome' }]) {
    const r = await suggest(link, guest, bad);
    assert.equal(r.status, 400, `${JSON.stringify(bad)}: ${r.text}`);
    assert.ok(r.body.error, 'with a sentence');
  }
  const address = await suggest(link, guest, 'Taco Spot, 12 Main St, Bethlehem, PA 18015-1234');
  assert.equal(address.status, 201, address.text);
  assert.deepEqual(await recorded(flockId), ['Taco Spot, 12 Main St, Bethlehem, PA 18015-1234']);
});

test('nobody who is out, unknown or late puts one up', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const guest = await mkGuest(flockId);
  await pool.query("UPDATE guest_rsvps SET status = 'out' WHERE id = $1", [guest.id]);
  assert.equal((await suggest(link, guest, 'Taco Spot')).body.code, 'NOT_IN');
  assert.equal((await suggest(link, { guest_token: '11111111-2222-4333-8444-555555555555' }, 'Taco Spot')).status, 403);
  await pool.query("UPDATE guest_rsvps SET status = 'in' WHERE id = $1", [guest.id]);
  await pool.query("UPDATE flocks SET status = 'confirmed' WHERE id = $1", [flockId]);
  assert.equal((await suggest(link, guest, 'Taco Spot')).body.code, 'LOCKED');
  assert.deepEqual(await recorded(flockId), []);
});

test('one guest has four places and a plan has twelve, and a place turned away leaves the vote where it was', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const guests = [];
  const TREES = ['Alder', 'Birch', 'Cedar'];
  for (const name of ['Gia', 'Sam', 'Ana', 'Lee']) guests.push(await mkGuest(flockId, name));
  for (const [g, guest] of guests.slice(0, 3).entries()) {
    for (let i = 1; i <= 4; i += 1) assert.equal((await suggest(link, guest, `${TREES[g]} ${i}`)).status, 201);
    if (g > 0) continue;
    const fifth = await suggest(link, guest, 'One Too Many');
    assert.equal(fifth.status, 409, fifth.text);
    assert.match(fifth.body.error, /no room for another place/);
    const kept = await pool.query('SELECT venue_name FROM guest_votes WHERE guest_rsvp_id = $1', [guest.id]);
    assert.deepEqual(kept.rows, [{ venue_name: 'Alder 4' }]);
  }
  assert.equal((await suggest(link, guests[3], 'The Thirteenth')).status, 409);
  assert.equal((await recorded(flockId)).length, 12);
  assert.equal((await suggest(link, guests[3], 'alder 1')).status, 201, 'a place that is up is still theirs to vote for');
});

test('two guests putting the same new place up at once make one place', async (t) => {
  process.env.GUEST_VOTES_FULL = 'on';
  t.after(() => { delete process.env.GUEST_VOTES_FULL; });
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const [gia, sam] = [await mkGuest(flockId), await mkGuest(flockId, 'Sam')];
  const both = await Promise.all([suggest(link, gia, 'Taco Spot'), suggest(link, sam, 'taco spot')]);
  assert.deepEqual(both.map((r) => r.status), [201, 201]);
  assert.equal(both[0].body.venueName, both[1].body.venueName);
  assert.equal((await recorded(flockId)).length, 1);
  assert.deepEqual((await guestList(link)).map(([, n]) => n), [2]);
});

test('a guest\'s place goes when they are taken off the plan, and becomes their account\'s when they join', async () => {
  const host = await mkUser('Hana');
  const { flockId, link } = await mkPlan(host);
  const [gia, sam] = [await mkGuest(flockId, 'Gia'), await mkGuest(flockId, 'Sam')];
  await suggest(link, gia, 'Taco Spot');
  await suggest(link, gia, 'Pizza Barn');
  await suggest(link, sam, 'Kome');

  const account = await mkUser('Gia');
  const joined = await call('POST', `/api/guest/${link}/join`, { token: account.token, body: { guestToken: gia.guest_token } });
  assert.equal(joined.status, 200, joined.text);
  const owners = await pool.query(
    'SELECT venue_name, added_by, added_by_guest FROM flock_venue_options WHERE flock_id = $1 ORDER BY id', [flockId]
  );
  assert.deepEqual(owners.rows, [
    { venue_name: 'Taco Spot', added_by: account.id, added_by_guest: null },
    { venue_name: 'Pizza Barn', added_by: account.id, added_by_guest: null },
    { venue_name: 'Kome', added_by: null, added_by_guest: sam.id },
  ]);
  assert.deepEqual((await guestList(link)).map(([name]) => name).sort(), ['Kome', 'Pizza Barn', 'Taco Spot']);

  await pool.query('UPDATE guest_rsvps SET is_hidden = true WHERE id = $1', [sam.id]);
  assert.deepEqual((await guestList(link)).map(([name]) => name).sort(), ['Pizza Barn', 'Taco Spot']);
});

test('taking a vote back takes your own place off the list, unless somebody else votes for it', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId, link } = await mkPlan(host, [friend]);
  await vote(flockId, host, 'Kome');
  await vote(flockId, host, 'Bolete');
  assert.deepEqual(counts(await unvote(flockId, host)), [['Kome', 0]], 'only the place the vote was on');

  await vote(flockId, friend, 'Kome');
  assert.deepEqual(counts(await unvote(flockId, friend)), [['Kome', 0]], 'a friend\'s vote does not take the host\'s place with it');

  await vote(flockId, friend, 'Kome');
  await vote(flockId, host, 'Kome');
  assert.deepEqual(counts(await unvote(flockId, host)), [['Kome', 1]]);
  await unvote(flockId, friend);

  const guest = await mkGuest(flockId);
  await vote(flockId, host, 'Kome');
  assert.equal((await guestVote(link, guest, 'Kome')).status, 201);
  assert.deepEqual(counts(await unvote(flockId, host)), [['Kome', 1]], 'a guest\'s vote keeps it');
  await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE WHERE id = $1', [guest.id]);
  await vote(flockId, host, 'Kome');
  assert.deepEqual(counts(await unvote(flockId, host)), [], 'a vote the tally leaves out does not');
});

test('at the cap every vote still lands, and a new place is listed only while it is voted for', async () => {
  const [host, friend, late] = [await mkUser('Hana'), await mkUser('Fox'), await mkUser('Lou')];
  const { flockId, link } = await mkPlan(host, [friend, late]);
  const name = (n) => `Place ${String.fromCharCode(65 + n)}`;
  for (let i = 0; i < options.OPTIONS_PER_MEMBER; i += 1) await vote(flockId, host, name(i));

  const over = await vote(flockId, host, 'Host Extra');
  assert.deepEqual(counts(over)[0], ['Host Extra', 1]);
  assert.equal((await recorded(flockId)).length, options.OPTIONS_PER_MEMBER, 'one member\'s share');
  assert.ok(!(await vote(flockId, host, name(0))).some((v) => v.venue_name === 'Host Extra'));

  for (let i = options.OPTIONS_PER_MEMBER; i < options.OPTIONS_PER_PLAN; i += 1) await vote(flockId, friend, name(i));
  assert.equal((await recorded(flockId)).length, options.OPTIONS_PER_PLAN, 'the host\'s places leave room for a friend\'s');

  const full = await vote(flockId, late, 'Late Place');
  assert.equal(full.find((v) => v.venue_name === 'Late Place').vote_count, 1);
  assert.equal((await guestList(link)).length, options.OPTIONS_PER_PLAN);
  assert.ok((await guestList(link)).some(([n]) => n === 'Late Place'), 'voted places come before the rest');
  const moved = await vote(flockId, late, name(3));
  assert.equal(moved.find((v) => v.venue_name === name(3)).vote_count, 1, 'a place already up takes votes at the cap');
  assert.ok(!moved.some((v) => v.venue_name === 'Late Place'));
  assert.equal((await recorded(flockId)).length, options.OPTIONS_PER_PLAN);
});

test('two people putting places up at once: both stay, one name is one place, and the last space goes once', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId } = await mkPlan(host, [friend]);
  await Promise.all([vote(flockId, host, 'Kome'), vote(flockId, friend, 'Bolete')]);
  await Promise.all([vote(flockId, host, 'Corvid'), vote(flockId, friend, 'Corvid')]);
  const list = counts(await memberList(flockId, host));
  assert.deepEqual(list[0], ['Corvid', 2]);
  assert.deepEqual(list.slice(1).sort(), [['Bolete', 0], ['Kome', 0]]);

  for (let i = 0; i < 4; i += 1) {
    await vote(flockId, host, `Host ${String.fromCharCode(65 + i)}`);
    await vote(flockId, friend, `Fox ${String.fromCharCode(65 + i)}`);
  }
  assert.equal((await recorded(flockId)).length, options.OPTIONS_PER_PLAN - 1);
  await Promise.all([vote(flockId, host, 'Last One'), vote(flockId, friend, 'Last Two')]);
  assert.equal((await recorded(flockId)).length, options.OPTIONS_PER_PLAN);
});

test('a place taken off while a friend\'s vote for it is being written stays', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId } = await mkPlan(host, [friend]);
  await vote(flockId, host, 'Kome');
  const client = await pool.connect();
  let taking;
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO venue_votes (flock_id, user_id, venue_name) VALUES ($1, $2, 'Kome')`, [flockId, friend.id]
    );
    await options.recordVenueOption((q, p) => client.query(q, p), flockId, friend.id, 'Kome', null);
    taking = unvote(flockId, host);
    const deadline = Date.now() + 10000;
    for (;;) {
      const waiting = await pool.query(
        `SELECT 1 FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%flock_venue_options%' AND pid <> pg_backend_pid()`
      );
      if (waiting.rowCount > 0) break;
      assert.ok(Date.now() < deadline, 'the withdrawal never waited for the vote');
      await new Promise((r) => setTimeout(r, 20));
    }
    await client.query('COMMIT');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  assert.deepEqual(counts(await taking), [['Kome', 1]]);
  assert.deepEqual(await recorded(flockId), ['Kome']);
});

test('a place with no votes never leads, ties, names a push, reaches Birdie or counts for a venue', async () => {
  const [host, friend] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId } = await mkPlan(host, [friend]);
  await vote(flockId, host, 'Kome');
  await vote(flockId, host, 'Bolete');
  const { loadFlockPlan } = require('../services/birdiePlan');
  const { listIncomingFlocks } = require('../services/incomingFlocks');
  const claimable = async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return (await client.query(venues.VOTES_IN_CLAIM_SQL, [flockId])).rowCount === 1;
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  };

  assert.equal(venues.votesInPush(await venues.collectVoteRows(flockId), 'Friday').body, 'Bolete is ahead for Friday. Lock it in?');
  assert.equal(await claimable(), false, 'the friend has not voted');
  assert.deepEqual((await loadFlockPlan(flockId, host.id)).picks.map((p) => p.name), ['Bolete']);
  const incomingTo = async (place) => (await listIncomingFlocks(idOf(place))).some((f) => f.id === flockId);
  assert.equal(await incomingTo('Bolete'), true);
  assert.equal(await incomingTo('Kome'), false);

  await vote(flockId, friend, 'Kome');
  assert.equal(await claimable(), true);
  await unvote(flockId, friend);
  await unvote(flockId, host);
  const rows = await venues.collectVoteRows(flockId);
  assert.deepEqual(rows.map((r) => r.venue_name), ['Kome']);
  assert.equal(venues.votesInPush(rows, 'Friday'), null);
  assert.deepEqual((await loadFlockPlan(flockId, host.id)).picks, []);
});

test('a place goes with whoever put it up unless it has a vote, and the next voter can put it up again', async () => {
  const [host, fox, lou] = [await mkUser('Hana'), await mkUser('Fox'), await mkUser('Lou')];
  const { flockId, link } = await mkPlan(host, [fox, lou]);
  await vote(flockId, fox, 'Kome');
  await vote(flockId, fox, 'Bolete');
  await vote(flockId, fox, 'Corvid');
  await vote(flockId, host, 'Bolete');

  await pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [fox.id]);
  assert.deepEqual(counts(await memberList(flockId, host)), [['Bolete', 1]], 'banned');
  assert.deepEqual(await guestList(link), [['Bolete', 1]]);
  assert.equal((await guestVote(link, await mkGuest(flockId), 'Kome')).status, 400, 'nor can a guest bring one back');
  await pool.query('UPDATE users SET is_banned = FALSE WHERE id = $1', [fox.id]);

  const left = await call('POST', `/api/flocks/${flockId}/leave`, { token: fox.token });
  assert.equal(left.status, 200, left.text);
  assert.deepEqual(counts(await memberList(flockId, host)), [['Bolete', 1]], 'left');

  await vote(flockId, lou, 'Kome');
  await vote(flockId, lou, 'Bolete');
  assert.deepEqual(counts(await memberList(flockId, host)), [['Bolete', 2], ['Kome', 0]], 'Lou put Kome up again');

  await pool.query('DELETE FROM users WHERE id = $1', [lou.id]);
  assert.deepEqual(counts(await memberList(flockId, host)), [['Bolete', 1]], 'account deleted');
  assert.ok(!(await recorded(flockId)).includes('Kome'));
});

test('migration 146 puts up what an open plan already votes for, and a replay changes nothing', async () => {
  const [host, fox] = [await mkUser('Hana'), await mkUser('Fox')];
  const { flockId } = await mkPlan(host, [fox]);
  const { flockId: over } = await mkPlan(host);
  await pool.query("UPDATE flocks SET status = 'completed' WHERE id = $1", [over]);
  await pool.query(
    `INSERT INTO venue_votes (flock_id, user_id, venue_name, created_at) VALUES
       ($1, $3, 'Kome', (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 hours'),
       ($1, $4, 'Kome', (NOW() AT TIME ZONE 'UTC') - INTERVAL '3 hours'),
       ($2, $3, 'Kome', NOW() AT TIME ZONE 'UTC')`,
    [flockId, over, host.id, fox.id]
  );
  const replay = async () => {
    await pool.query("DELETE FROM schema_migrations WHERE name = '146_flock_venue_options.sql'");
    await migrate(pool);
    return (await pool.query(
      'SELECT flock_id, venue_name, added_by FROM flock_venue_options WHERE flock_id = ANY($1)', [[flockId, over]]
    )).rows;
  };
  const once = await replay();
  assert.deepEqual(once, [{ flock_id: flockId, venue_name: 'Kome', added_by: fox.id }]);
  assert.deepEqual(await replay(), once);
});
