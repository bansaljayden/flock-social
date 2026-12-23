'use strict';
// Run: node --test __tests__/guestVotesFull.test.js (from backend/)
// GUEST_VOTES_FULL: the two ways a plan counts guest votes, read off every tally the server
// sends. Against a real Postgres, because the tallies and the join are SQL.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('guestVotesFull');
const DB_NAME = 'flock_guest_votes_full';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-guest-votes-full';
process.env.WEB_PLAN_START = 'on';
delete process.env.GUEST_VOTES_FULL;
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;

let pg;
let pool;
let dataDir;
let server;
let base;
let signUserToken;
let guestRsvp;
let venues;
let birdiePlan;
let registerHandlers;
let seq = 0;

// Every socket event the routes send, by room.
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
  dataDir = path.join(os.tmpdir(), `flock-guest-votes-full-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'guestVotesFull', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);

  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);

  ({ signUserToken } = require('../middleware/auth'));
  guestRsvp = require('../utils/guestRsvp');
  venues = require('../routes/venues');
  birdiePlan = require('../services/birdiePlan');
  ({ registerHandlers } = require('../sockets/handlers'));

  const app = express();
  app.set('trust proxy', 1);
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
  removeTempDir(dataDir, 'guestVotesFull');
});

test.afterEach(() => { delete process.env.GUEST_VOTES_FULL; });

// ── Fixtures ─────────────────────────────────────────────────────────────────

const OFF = undefined;
const ON = 'on';

// Runs `fn` with the switch at `value`, and puts back what was there.
async function withSwitch(value, fn) {
  const before = process.env.GUEST_VOTES_FULL;
  if (value === undefined) delete process.env.GUEST_VOTES_FULL;
  else process.env.GUEST_VOTES_FULL = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.GUEST_VOTES_FULL;
    else process.env.GUEST_VOTES_FULL = before;
  }
}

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
    `INSERT INTO users (email, password, name, email_verified)
     VALUES ($1, 'x', $2, true) RETURNING *`,
    [`u${seq}-${Date.now()}@guestvotesfull.test`, name]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}

async function mkFlock(creator, { status = 'planning' } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO flocks (name, creator_id, status, event_time)
     VALUES ('Plan', $1, $2, (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days') RETURNING id`,
    [creator.id, status]
  );
  await addMember(rows[0].id, creator, 'accepted');
  return rows[0].id;
}

async function addMember(flockId, user, status) {
  await pool.query('INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, $3)', [flockId, user.id, status]);
}

async function mkLink(flockId, creator) {
  seq += 1;
  const token = `GuestFull${seq}x${flockId}abcdefgh`;
  await pool.query('INSERT INTO flock_invite_links (token, flock_id, created_by) VALUES ($1, $2, $3)', [token, flockId, creator.id]);
  return token;
}

async function guestRow(flockId, name, status = 'in') {
  const { rows } = await pool.query(
    'INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, $2, $3) RETURNING id, guest_token',
    [flockId, name, status]
  );
  return rows[0];
}

async function guestVote(flockId, guest, venue, minutesAgo = 1) {
  await pool.query(
    `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name, created_at)
     VALUES ($1, $2, $3, NOW() - make_interval(mins => $4::int))`,
    [flockId, guest.id, venue, minutesAgo]
  );
}

async function memberVote(flockId, user, venue) {
  await pool.query('INSERT INTO venue_votes (flock_id, user_id, venue_name) VALUES ($1, $2, $3)', [flockId, user.id, venue]);
}

const hidden = async (guest) => (await pool.query('SELECT is_hidden FROM guest_rsvps WHERE id = $1', [guest.id])).rows[0].is_hidden;
const votesOf = async (flockId, user) => (await pool.query(
  'SELECT venue_name FROM venue_votes WHERE flock_id = $1 AND user_id = $2 ORDER BY venue_name', [flockId, user.id]
)).rows.map((r) => r.venue_name);

const counts = (votes) => votes.map((v) => [v.venue_name, v.vote_count, v.guest_count]);
const appTally = async (flockId, user) => {
  const res = await call('GET', `/api/flocks/${flockId}/votes`, { token: user.token });
  assert.equal(res.status, 200, res.text);
  return counts(res.body.votes);
};
const linkTally = async (link) => {
  const res = await call('GET', `/api/guest/${link}`);
  assert.equal(res.status, 200, res.text);
  return res.body.venues.map((v) => [v.venue_name, v.votes]);
};

// The `new_vote` payloads one plan's members were sent, by room.
const sentVotes = (flockId) => Object.fromEntries(emits
  .filter((e) => e.event === 'new_vote' && Number(e.payload.flockId) === Number(flockId))
  .map((e) => [e.room, counts(e.payload.votes)]));

// A connected socket for `user`, driven through the real handlers.
function socketFor(user) {
  seq += 1;
  const got = [];
  const handlers = new Map();
  const socket = {
    id: `guest-votes-full-socket-${seq}`,
    user: { id: user.id, name: user.name },
    rooms: new Set(),
    handshake: null,
    disconnected: false,
    on(event, handler) { handlers.set(event, handler); },
    join(room) { socket.rooms.add(room); },
    leave(room) { socket.rooms.delete(room); },
    emit(event, payload) { got.push({ event, payload }); },
    to() { const op = { except() { return op; }, emit() {} }; return op; },
  };
  registerHandlers(io, socket);
  return { fire: (event, data) => handlers.get(event)(data), got };
}

// The pitched plan: its host voted Kome, and three guests who are coming voted Ramen. A guest who
// is out and one a moderator hid voted Ramen too, and count in neither mode.
async function pitchedPlan(label, { status = 'planning' } = {}) {
  const host = await mkUser(`Host ${label}`);
  const flockId = await mkFlock(host, { status });
  const link = await mkLink(flockId, host);
  await memberVote(flockId, host, 'Kome');
  const guests = [];
  for (const name of ['Uma', 'Vic', 'Wes']) {
    const g = await guestRow(flockId, name);
    await guestVote(flockId, g, 'Ramen');
    guests.push(g);
  }
  await guestVote(flockId, await guestRow(flockId, 'Out', 'out'), 'Ramen');
  const taken = await guestRow(flockId, 'Taken Down');
  await guestVote(flockId, taken, 'Ramen');
  await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE WHERE id = $1', [taken.id]);
  return { host, flockId, link, guests };
}

// ── The switch ───────────────────────────────────────────────────────────────

test('the switch is on for exactly "on", and off for anything else or nothing', async () => {
  for (const value of [undefined, '', 'off', 'true', '1', 'ON', ' on', 'yes']) {
    await withSwitch(value, () => assert.equal(guestRsvp.guestVotesFull(), false, JSON.stringify(value)));
  }
  await withSwitch('on', () => assert.equal(guestRsvp.guestVotesFull(), true));
  assert.equal(guestRsvp.guestVotesFull(), false, 'and nothing is remembered between calls');
});

// ── One member, three guests ─────────────────────────────────────────────────

test('one member for Kome, three guests for Ramen: off is a tie that goes to Kome, on is Ramen 3 to 1, on every read', async () => {
  const { host, flockId, link } = await pitchedPlan('Pitched');
  const push = async () => venues.votesInPush(await venues.collectVoteRows(flockId), 'Plan').body;
  const birdie = async () => (await birdiePlan.loadFlockPlan(flockId, host.id)).picks.map((p) => [p.name, p.votes]);

  const off = async () => {
    assert.deepEqual(await appTally(flockId, host), [['Kome', 1, 0], ['Ramen', 1, 3]]);
    assert.deepEqual(await linkTally(link), [['Kome', 1], ['Ramen', 1]]);
    assert.equal(await push(), 'Kome and Ramen are tied for Plan. Your call.');
    assert.deepEqual(await birdie(), [['Kome', 1], ['Ramen', 1]]);
  };
  await withSwitch(OFF, off);
  await withSwitch(ON, async () => {
    assert.deepEqual(await appTally(flockId, host), [['Ramen', 3, 3], ['Kome', 1, 0]]);
    assert.deepEqual(await linkTally(link), [['Ramen', 3], ['Kome', 1]]);
    assert.equal(await push(), 'Ramen is ahead for Plan. Lock it in?');
    assert.deepEqual(await birdie(), [['Ramen', 3], ['Kome', 1]]);
  });
  // Nothing was kept from the read with the switch on.
  await withSwitch(OFF, off);
  await withSwitch('true', off);
});

test('on: a level count still goes to the place with more member votes', async () => {
  const host = await mkUser('Host Level');
  const bo = await mkUser('Bo Level');
  const flockId = await mkFlock(host);
  const link = await mkLink(flockId, host);
  await addMember(flockId, bo, 'accepted');
  await memberVote(flockId, host, 'Kome');
  await memberVote(flockId, bo, 'Kome');
  await guestVote(flockId, await guestRow(flockId, 'Uma'), 'Ramen');
  await guestVote(flockId, await guestRow(flockId, 'Vic'), 'Ramen');

  await withSwitch(ON, async () => {
    assert.deepEqual(await appTally(flockId, host), [['Kome', 2, 0], ['Ramen', 2, 2]]);
    assert.deepEqual(await linkTally(link), [['Kome', 2], ['Ramen', 2]]);
    assert.equal(venues.votesInPush(await venues.collectVoteRows(flockId), 'Plan').body,
      'Kome and Ramen are tied for Plan. Your call.');
  });
});

// ── What members are sent ────────────────────────────────────────────────────

for (const [mode, value, want] of [
  ['off', OFF, {
    link: [['Kome', 1], ['Ramen', 1]],
    afterGuest: [['Kome', 1, 0], ['Ramen', 1, 3]],
    afterSocket: [['Ramen', 3, 3], ['Kome', 1, 0]],
    afterRest: [['Kome', 2, 0], ['Ramen', 2, 3]],
  }],
  ['on', ON, {
    link: [['Ramen', 3], ['Kome', 1]],
    afterGuest: [['Ramen', 3, 3], ['Kome', 1, 0]],
    afterSocket: [['Ramen', 4, 3], ['Kome', 1, 0]],
    afterRest: [['Ramen', 3, 3], ['Kome', 2, 0]],
  }],
]) {
  test(`${mode}: a guest's vote, a socket vote and an app vote each answer and tell the members one tally`, async () => {
    await withSwitch(value, async () => {
      const host = await mkUser(`Host Sent ${mode}`);
      const bo = await mkUser(`Bo Sent ${mode}`);
      const flockId = await mkFlock(host);
      const link = await mkLink(flockId, host);
      await addMember(flockId, bo, 'accepted');
      await memberVote(flockId, host, 'Kome');
      await guestVote(flockId, await guestRow(flockId, 'Uma'), 'Ramen');
      await guestVote(flockId, await guestRow(flockId, 'Vic'), 'Ramen');
      const wes = await guestRow(flockId, 'Wes');

      // The third guest votes on the link.
      emits.length = 0;
      const guestVoted = await call('POST', `/api/guest/${link}/vote`, { body: { guestToken: wes.guest_token, venueName: 'Ramen' } });
      assert.equal(guestVoted.status, 201, guestVoted.text);
      assert.deepEqual(guestVoted.body.venues.map((v) => [v.venue_name, v.votes]), want.link);
      assert.deepEqual(sentVotes(flockId), { [`user:${host.id}`]: want.afterGuest, [`user:${bo.id}`]: want.afterGuest });

      // Bo votes Ramen over the socket.
      emits.length = 0;
      const boSocket = socketFor(bo);
      await boSocket.fire('vote_venue', { flockId, venue_name: 'Ramen' });
      const own = boSocket.got.filter((e) => e.event === 'new_vote');
      assert.equal(own.length, 1, JSON.stringify(boSocket.got));
      assert.deepEqual(counts(own[0].payload.votes), want.afterSocket);
      assert.deepEqual(sentVotes(flockId), { [`user:${host.id}`]: want.afterSocket });

      // Bo moves to Kome in the app.
      emits.length = 0;
      const moved = await call('POST', `/api/flocks/${flockId}/vote`, { token: bo.token, body: { venue_name: 'Kome' } });
      assert.ok(moved.status === 200 || moved.status === 201, moved.text);
      assert.deepEqual(counts(moved.body.votes), want.afterRest);
      assert.deepEqual(sentVotes(flockId), { [`user:${host.id}`]: want.afterRest });

      assert.deepEqual(await appTally(flockId, host), want.afterRest);
      assert.deepEqual(await linkTally(link), want.afterRest.map(([name, n]) => [name, n]));
    });
  });
}

// ── A plan started on the website, with no account ───────────────────────────

test('a plan with no account: the host guest for one place, two guests for another', async () => {
  const hostToken = crypto.randomUUID();
  const started = await call('POST', '/api/guest', {
    body: {
      name: 'Maya',
      title: 'Friday dinner',
      eventTime: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      venue: { placeId: `ChIJ${'x'.repeat(23)}`, name: 'The Copper Finch', address: '12 Main St' },
      guestToken: hostToken,
    },
  });
  assert.equal(started.status, 201, started.text);
  const link = started.body.token;
  const { flock_id: flockId } = (await pool.query('SELECT flock_id FROM flock_invite_links WHERE token = $1', [link])).rows[0];
  const guestVotes = (guestToken, venueName) => call('POST', `/api/guest/${link}/vote`, { body: { guestToken, venueName } });
  const sorted = (rows) => [...rows].sort((a, b) => a[0].localeCompare(b[0]));

  assert.equal((await guestVotes(hostToken, 'The Copper Finch')).status, 201);
  const riley = await call('POST', `/api/guest/${link}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  const sam = await call('POST', `/api/guest/${link}/rsvp`, { body: { name: 'Sam', status: 'in' } });
  assert.equal(riley.status, 201, riley.text);
  assert.equal(sam.status, 201, sam.text);

  // In both modes a guest cannot bring a place the plan does not have.
  for (const value of [OFF, ON]) {
    const refused = await withSwitch(value, () => guestVotes(sam.body.guestToken, 'Night Owl'));
    assert.equal(refused.status, 400, refused.text);
  }
  const rileyRow = (await pool.query('SELECT id FROM guest_rsvps WHERE guest_token = $1', [riley.body.guestToken])).rows[0];
  await guestVote(flockId, rileyRow, 'Night Owl');

  // Off: no member has voted, so each place counts one guest vote.
  const offVote = await withSwitch(OFF, () => guestVotes(sam.body.guestToken, 'Night Owl'));
  assert.equal(offVote.status, 201, offVote.text);
  assert.deepEqual(sorted(offVote.body.venues.map((v) => [v.venue_name, v.votes])), [['Night Owl', 1], ['The Copper Finch', 1]]);
  assert.deepEqual(sorted(await withSwitch(OFF, () => linkTally(link))), [['Night Owl', 1], ['The Copper Finch', 1]]);

  await withSwitch(ON, async () => {
    const again = await guestVotes(sam.body.guestToken, 'Night Owl');
    assert.equal(again.status, 201, again.text);
    assert.deepEqual(again.body.venues.map((v) => [v.venue_name, v.votes]), [['Night Owl', 2], ['The Copper Finch', 1]]);
    assert.deepEqual(await linkTally(link), [['Night Owl', 2], ['The Copper Finch', 1]]);

    // The host keeps the plan with an account: one vote, now a member's.
    const maya = await mkUser('Maya Keeps');
    const kept = await call('POST', `/api/guest/${link}/join`, { token: maya.token, body: { guestToken: hostToken } });
    assert.equal(kept.status, 200, kept.text);
    assert.equal(kept.body.claimed, true);
    assert.deepEqual(await votesOf(flockId, maya), ['The Copper Finch']);
    assert.equal((await pool.query('SELECT is_hidden FROM guest_rsvps WHERE guest_token = $1', [hostToken])).rows[0].is_hidden, true);
    assert.deepEqual(await appTally(flockId, maya), [['Night Owl', 2, 2], ['The Copper Finch', 1, 0]]);
    assert.deepEqual(await linkTally(link), [['Night Owl', 2], ['The Copper Finch', 1]]);
    // And off again, the kept plan reads as it does today: level, to the member's place.
    assert.deepEqual(await withSwitch(OFF, () => appTally(flockId, maya)), [['The Copper Finch', 1, 0], ['Night Owl', 1, 2]]);
  });
});

// ── A guest who makes an account ─────────────────────────────────────────────

for (const [mode, value, status, want] of [
  ['off', OFF, 'planning', { before: [['Kome', 1, 0], ['Ramen', 1, 3]], carried: ['Ramen'], after: [['Ramen', 3, 2], ['Kome', 1, 0]] }],
  ['on', ON, 'planning', { before: [['Ramen', 3, 3], ['Kome', 1, 0]], carried: ['Ramen'], after: [['Ramen', 3, 2], ['Kome', 1, 0]] }],
  // A place locked in keeps its tally: off, the joiner's vote was past the cap and adds nothing.
  ['off', OFF, 'confirmed', { before: [['Kome', 1, 0], ['Ramen', 1, 3]], carried: [], after: [['Kome', 1, 0], ['Ramen', 1, 2]] }],
  ['on', ON, 'confirmed', { before: [['Ramen', 3, 3], ['Kome', 1, 0]], carried: ['Ramen'], after: [['Ramen', 3, 2], ['Kome', 1, 0]] }],
]) {
  test(`${mode}, ${status}: a guest who joins with an account holds one vote, never two`, async () => {
    await withSwitch(value, async () => {
      const { host, flockId, link, guests } = await pitchedPlan(`Join ${mode} ${status}`, { status });
      const uma = await mkUser('Uma Stone');
      assert.deepEqual(await appTally(flockId, host), want.before);

      const joined = await call('POST', `/api/guest/${link}/join`, { token: uma.token, body: { guestToken: guests[0].guest_token } });
      assert.equal(joined.status, 200, joined.text);
      assert.equal(joined.body.joined, true);
      assert.equal(await hidden(guests[0]), true, 'the guest row stops counting');
      assert.deepEqual(await votesOf(flockId, uma), want.carried);
      assert.deepEqual(await appTally(flockId, host), want.after);
      assert.deepEqual(await linkTally(link), want.after.map(([name, n]) => [name, n]));
    });
  });
}

// ── The other guards ─────────────────────────────────────────────────────────

test('on: a guest who is out, a hidden guest and a locked plan are refused as before', async () => {
  await withSwitch(ON, async () => {
    const { host, flockId, link, guests } = await pitchedPlan('Guards');
    const out = await guestRow(flockId, 'Olly', 'out');
    const refusedOut = await call('POST', `/api/guest/${link}/vote`, { body: { guestToken: out.guest_token, venueName: 'Ramen' } });
    assert.equal(refusedOut.status, 409, refusedOut.text);
    assert.equal(refusedOut.body.code, 'NOT_IN');

    await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE WHERE id = $1', [guests[2].id]);
    const refusedHidden = await call('POST', `/api/guest/${link}/vote`, { body: { guestToken: guests[2].guest_token, venueName: 'Kome' } });
    assert.equal(refusedHidden.status, 403, refusedHidden.text);
    assert.deepEqual(await appTally(flockId, host), [['Ramen', 2, 2], ['Kome', 1, 0]], 'and a hidden guest stops counting');

    // One guest, one vote: a second pick replaces the first.
    const switched = await call('POST', `/api/guest/${link}/vote`, { body: { guestToken: guests[0].guest_token, venueName: 'Kome' } });
    assert.equal(switched.status, 201, switched.text);
    assert.deepEqual(await appTally(flockId, host), [['Kome', 2, 1], ['Ramen', 1, 1]]);

    await pool.query("UPDATE flocks SET status = 'confirmed', venue_name = 'Kome' WHERE id = $1", [flockId]);
    const refusedLocked = await call('POST', `/api/guest/${link}/vote`, { body: { guestToken: guests[1].guest_token, venueName: 'Kome' } });
    assert.equal(refusedLocked.status, 409, refusedLocked.text);
    assert.equal(refusedLocked.body.code, 'LOCKED');
  });
});
