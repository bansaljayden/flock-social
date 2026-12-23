'use strict';
// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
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

// Everything that touches the database is required lazily inside test.before() so it
// binds to this.
const PG_PORT = pickEmbeddedPgPort('planFlowRaces');
const DB_NAME = 'flock_plan_flow_races';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
process.env.PGSSLMODE = 'disable';
process.env.JWT_SECRET = 'test-secret-for-plan-flow-races';
process.env.NODE_ENV = 'test';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

let pg;
let pool;
let dataDir;
let server;
let base;
let runFlockCompletionSweep;
let carryGuestVote;
let signUserToken;
let seq = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function call(method, url, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + url, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function mkUser(name, { banned = false } = {}) {
  seq += 1;
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, is_banned)
     VALUES ($1, 'x', $2, true, $3) RETURNING *`,
    [`u${seq}-${Date.now()}@planflow.test`, name, banned]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}

// event_time is a naive TIMESTAMP holding the UTC wall clock.
async function mkFlock(creator, { status = 'planning', hoursFromNow = null } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO flocks (name, creator_id, event_time, status)
     VALUES ('Plan', $1,
             CASE WHEN $2::int IS NULL THEN NULL
                  ELSE (NOW() AT TIME ZONE 'UTC') + make_interval(hours => $2::int) END,
             $3)
     RETURNING id`,
    [creator.id, hoursFromNow, status]
  );
  await addMember(rows[0].id, creator, 'accepted');
  return rows[0].id;
}

async function addMember(flockId, user, status) {
  await pool.query(
    'INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, $3)',
    [flockId, user.id, status]
  );
}

// A member vote cast `minutesAgo` minutes ago (venue_votes.created_at is naive).
async function memberVote(flockId, user, venue, minutesAgo = 0) {
  await pool.query(
    `INSERT INTO venue_votes (flock_id, user_id, venue_name, created_at)
     VALUES ($1, $2, $3, (NOW() AT TIME ZONE 'UTC') - make_interval(mins => $4::int))`,
    [flockId, user.id, venue, minutesAgo]
  );
}

async function guestRow(flockId, name, status = 'in') {
  const { rows } = await pool.query(
    'INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, $2, $3) RETURNING id, guest_token',
    [flockId, name, status]
  );
  return rows[0];
}

// A guest vote cast `minutesAgo` minutes ago (guest_votes.created_at is zoned).
async function guestVote(flockId, guest, venue, minutesAgo = 0) {
  await pool.query(
    `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name, created_at)
     VALUES ($1, $2, $3, NOW() - make_interval(mins => $4::int))`,
    [flockId, guest.id, venue, minutesAgo]
  );
}

const votesOf = async (flockId, user) => (await pool.query(
  'SELECT venue_name FROM venue_votes WHERE flock_id = $1 AND user_id = $2 ORDER BY venue_name',
  [flockId, user.id]
)).rows.map((r) => r.venue_name);

const statusOf = async (flockId) => (await pool.query('SELECT status FROM flocks WHERE id = $1', [flockId])).rows[0].status;

async function carry(flockId, user, guestIds) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await carryGuestVote((q, p) => client.query(q, p), flockId, user.id, guestIds);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

test.before(async () => {
  dataDir = path.join(os.tmpdir(), 'flock-plan-flow-races-pg-' + Date.now());
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'planFlowRaces', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);

  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);

  ({ signUserToken } = require('../middleware/auth'));
  ({ runFlockCompletionSweep } = require('../services/flockSweep'));
  ({ carryGuestVote } = require('../utils/guestRsvp'));

  const app = express();
  app.use(express.json());
  app.use('/api/flocks', require('../routes/flocks'));
  app.use('/api/guest', require('../routes/guest').router);
  app.use('/api/flocks', require('../routes/venues'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => (server ? server.close(r) : r()));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'planFlowRaces');
});


test('a second sweep pass cannot rewrite a plan the first pass completed as cancelled', async () => {
  const host = await mkUser('Host One');
  const flockId = await mkFlock(host, { status: 'confirmed', hoursFromNow: -20 });

  // The first pass, mid-flight on its own connection: it has claimed the row
  // and completed it, and has not committed yet.
  const first = await pool.connect();
  let second;
  try {
    await first.query('BEGIN');
    await first.query("UPDATE flocks SET status = 'completed', updated_at = NOW() WHERE id = $1", [flockId]);
    second = runFlockCompletionSweep();
    await sleep(400);
    await first.query('COMMIT');
    await second;
  } finally {
    first.release();
  }
  assert.strictEqual(await statusOf(flockId), 'completed',
    'the night happened; a stale second claim must not CASE it into cancelled');
});

test('a host moving the time out while a sweep runs keeps the plan open', async () => {
  const host = await mkUser('Host Two');
  const flockId = await mkFlock(host, { status: 'confirmed', hoursFromNow: -20 });

  const edit = await pool.connect();
  try {
    await edit.query('BEGIN');
    await edit.query(
      "UPDATE flocks SET event_time = (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', updated_at = NOW() WHERE id = $1",
      [flockId]
    );
    const sweep = runFlockCompletionSweep();
    await sleep(400);
    await edit.query('COMMIT');
    await sweep;
  } finally {
    edit.release();
  }
  assert.strictEqual(await statusOf(flockId), 'confirmed',
    'the plan is now two days out; a pass that picked it from an older snapshot must leave it');
});

test('a plan nobody is touching still completes, and a planning one is still cancelled', async () => {
  const host = await mkUser('Host Three');
  const confirmed = await mkFlock(host, { status: 'confirmed', hoursFromNow: -20 });
  const planning = await mkFlock(host, { status: 'planning', hoursFromNow: -20 });
  await runFlockCompletionSweep();
  assert.strictEqual(await statusOf(confirmed), 'completed');
  assert.strictEqual(await statusOf(planning), 'cancelled');
});


test('a newer guest pick replaces the member\'s older vote for another venue', async () => {
  const host = await mkUser('Host Four');
  const sam = await mkUser('Sam Four');
  const flockId = await mkFlock(host);
  await addMember(flockId, sam, 'accepted');
  await memberVote(flockId, sam, 'Old Place', 60);
  const g = await guestRow(flockId, 'Sam');
  await guestVote(flockId, g, 'New Place', 1);

  const out = await carry(flockId, sam, [g.id]);
  assert.deepStrictEqual(out, { venueName: 'New Place', moved: true });
  assert.deepStrictEqual(await votesOf(flockId, sam), ['New Place'], 'one vote, the newer one');
});

test('an older guest pick does not overwrite a vote the member cast since', async () => {
  const host = await mkUser('Host Five');
  const sam = await mkUser('Sam Five');
  const flockId = await mkFlock(host);
  await addMember(flockId, sam, 'accepted');
  const g = await guestRow(flockId, 'Sam');
  await guestVote(flockId, g, 'Link Pick', 90);
  await memberVote(flockId, sam, 'App Pick', 5);

  const out = await carry(flockId, sam, [g.id]);
  assert.deepStrictEqual(out, { venueName: 'Link Pick', moved: false });
  assert.deepStrictEqual(await votesOf(flockId, sam), ['App Pick']);
});

test('a guest pick fills an empty ballot, and the same venue is not doubled', async () => {
  const host = await mkUser('Host Six');
  const sam = await mkUser('Sam Six');
  const ada = await mkUser('Ada Six');
  const flockId = await mkFlock(host);
  await addMember(flockId, sam, 'accepted');
  await addMember(flockId, ada, 'accepted');
  const g1 = await guestRow(flockId, 'Sam');
  await guestVote(flockId, g1, 'Kome', 1);
  assert.deepStrictEqual(await carry(flockId, sam, [g1.id]), { venueName: 'Kome', moved: true });
  assert.deepStrictEqual(await votesOf(flockId, sam), ['Kome']);

  await memberVote(flockId, ada, 'Kome', 30);
  const g2 = await guestRow(flockId, 'Ada');
  await guestVote(flockId, g2, 'Kome', 1);
  assert.deepStrictEqual(await carry(flockId, ada, [g2.id]), { venueName: 'Kome', moved: true });
  assert.deepStrictEqual(await votesOf(flockId, ada), ['Kome'], 'already held: still one row');
});

test('a plan that is over takes no carried vote and keeps the one it had', async () => {
  const host = await mkUser('Host Seven');
  const sam = await mkUser('Sam Seven');
  const flockId = await mkFlock(host, { status: 'cancelled' });
  await addMember(flockId, sam, 'accepted');
  await memberVote(flockId, sam, 'Old Place', 60);
  const g = await guestRow(flockId, 'Sam');
  await guestVote(flockId, g, 'New Place', 1);

  const out = await carry(flockId, sam, [g.id]);
  // `closed` is what tells a join to take its hide back with it: a row hidden
  // while its vote could not be copied would drop that vote from the record.
  assert.deepStrictEqual(out, { venueName: 'New Place', moved: false, closed: true });
  assert.deepStrictEqual(await votesOf(flockId, sam), ['Old Place']);
});


test('the link, the app and momentum count the same voters and name the same leader', async () => {
  const ava = await mkUser('Ava Eight');
  const bo = await mkUser('Bo Eight');
  const cy = await mkUser('Cy Eight');
  const di = await mkUser('Di Eight', { banned: true });
  const flockId = await mkFlock(ava);
  await addMember(flockId, bo, 'accepted');
  await addMember(flockId, di, 'accepted');
  await memberVote(flockId, ava, 'Kome');
  await memberVote(flockId, bo, 'Kome');
  // Cy voted and then left (the leave route deletes the membership row and
  // nothing else); Di voted and was banned.
  await memberVote(flockId, cy, 'Ramen');
  await memberVote(flockId, di, 'Ramen');
  // Two guests who said they cannot come, and one who is coming.
  const out1 = await guestRow(flockId, 'Out One', 'out');
  const out2 = await guestRow(flockId, 'Out Two', 'out');
  const going = await guestRow(flockId, 'Going', 'in');
  await guestVote(flockId, out1, 'Ramen');
  await guestVote(flockId, out2, 'Ramen');
  await guestVote(flockId, going, 'Ramen');
  const token = `PlanFlowLink${flockId}abcdefgh`;
  await pool.query('INSERT INTO flock_invite_links (token, flock_id, created_by) VALUES ($1, $2, $3)', [token, flockId, ava.id]);

  const link = await call('GET', `/api/guest/${token}`);
  assert.strictEqual(link.status, 200, JSON.stringify(link.body));
  assert.deepStrictEqual(link.body.venues, [{ venue_name: 'Kome', votes: 2 }, { venue_name: 'Ramen', votes: 1 }],
    'two members for Kome; for Ramen only the guest who is going (the departed, the banned and the two who are out are not voters)');

  const app = await call('GET', `/api/flocks/${flockId}/votes`, { token: ava.token });
  assert.strictEqual(app.status, 200, JSON.stringify(app.body));
  assert.deepStrictEqual(app.body.votes.map((v) => [v.venue_name, v.vote_count, v.guest_count]),
    [['Kome', 2, 0], ['Ramen', 1, 1]], 'the app names the same leader, by the same counts');

  const detail = await call('GET', `/api/flocks/${flockId}`, { token: ava.token });
  assert.strictEqual(detail.status, 200, JSON.stringify(detail.body));
  assert.strictEqual(detail.body.momentum.uniqueVoters, 3, 'Ava, Bo and the one guest who is going');

  // And a guest who said out is refused rather than stored as a vote that
  // counts for nothing.
  const refused = await call('POST', `/api/guest/${token}/vote`, { body: { guestToken: out1.guest_token, venueName: 'Kome' } });
  assert.strictEqual(refused.status, 409, JSON.stringify(refused.body));
  assert.strictEqual(refused.body.code, 'NOT_IN');

  const flipped = await call('POST', `/api/guest/${token}/rsvp`, { body: { guestToken: going.guest_token, name: 'Going', status: 'out' } });
  assert.strictEqual(flipped.status, 200, JSON.stringify(flipped.body));
  const after = await call('GET', `/api/guest/${token}`);
  assert.deepStrictEqual(after.body.venues, [{ venue_name: 'Kome', votes: 2 }]);
  const appAfter = await call('GET', `/api/flocks/${flockId}/votes`, { token: ava.token });
  assert.deepStrictEqual(appAfter.body.votes.map((v) => [v.venue_name, v.vote_count]), [['Kome', 2]]);
});


test('accepting the in-app invite retires this plan\'s guest row, carries its vote, and nothing else', async () => {
  const host = await mkUser('Host Nine');
  const uma = await mkUser('Uma Nine');
  const flockId = await mkFlock(host);
  const otherFlock = await mkFlock(host);
  await addMember(flockId, uma, 'invited');
  // Answered under the account's whole name: the only answer this door may
  // take as hers (utils/guestRsvp.js; planFlowLocks.test.js runs the rest).
  const here = await guestRow(flockId, 'Uma Nine');
  await guestVote(flockId, here, 'Kome', 1);
  const elsewhere = await guestRow(otherFlock, 'Uma Nine');

  const res = await call('POST', `/api/flocks/${flockId}/join`, {
    token: uma.token,
    body: { guestTokens: [here.guest_token.toUpperCase(), elsewhere.guest_token] },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.member.status, 'accepted');

  const hidden = async (id) => (await pool.query('SELECT is_hidden FROM guest_rsvps WHERE id = $1', [id])).rows[0].is_hidden;
  assert.strictEqual(await hidden(here.id), true, 'this plan\'s row is retired');
  assert.strictEqual(await hidden(elsewhere.id), false, 'another plan\'s row is not this accept\'s to touch');
  assert.deepStrictEqual(await votesOf(flockId, uma), ['Kome'], 'and the vote came with them');

  const detail = await call('GET', `/api/flocks/${flockId}`, { token: host.token });
  assert.strictEqual(detail.body.flock.going_count, 2, 'the host and Uma, not Uma twice');
  assert.strictEqual(detail.body.momentum.uniqueVoters, 1);
});

test('an accept the server refuses retires nothing', async () => {
  const host = await mkUser('Host Ten');
  const vic = await mkUser('Vic Ten');
  const flockId = await mkFlock(host, { status: 'cancelled' });
  await addMember(flockId, vic, 'invited');
  // Under the account's whole name, so the only thing refusing it is the
  // closed plan.
  const g = await guestRow(flockId, 'Vic Ten');

  const res = await call('POST', `/api/flocks/${flockId}/join`, { token: vic.token, body: { guestTokens: [g.guest_token] } });
  assert.strictEqual(res.status, 409, JSON.stringify(res.body));
  const row = (await pool.query('SELECT is_hidden FROM guest_rsvps WHERE id = $1', [g.id])).rows[0];
  assert.strictEqual(row.is_hidden, false);
});

// Run on the real invite route and the real accept, so the roster the refusal reads is
// the one the accept would have written into.

async function block(blocker, blocked) {
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [blocker.id, blocked.id]);
}

const memberStatus = async (flockId, user) => (await pool.query(
  'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2', [flockId, user.id]
)).rows[0]?.status;

test('somebody the host blocked cannot accept a plan another member invited them to', async () => {
  const alice = await mkUser('Alice Eleven');
  const carol = await mkUser('Carol Eleven');
  const bob = await mkUser('Bob Eleven');
  const flockId = await mkFlock(alice, { hoursFromNow: 24 });
  await addMember(flockId, carol, 'accepted');
  await block(alice, bob);

  const invite = await call('POST', `/api/flocks/${flockId}/invite`, { token: carol.token, body: { user_ids: [bob.id] } });
  assert.ok(invite.status < 300, JSON.stringify(invite.body));
  assert.strictEqual(await memberStatus(flockId, bob), 'invited', 'the invite itself is Carol\'s and lands');

  const res = await call('POST', `/api/flocks/${flockId}/join`, { token: bob.token });
  assert.strictEqual(res.status, 403, JSON.stringify(res.body));
  assert.strictEqual(res.body.error, 'You cannot join this plan.', 'the link door\'s sentence, naming nobody');
  assert.doesNotMatch(JSON.stringify(res.body), /Alice/);
  assert.strictEqual(await memberStatus(flockId, bob), 'invited', 'nothing was written');
});

test('the refusal holds the other way round, and against any member, not only the host', async () => {
  const host = await mkUser('Host Twelve');
  const dana = await mkUser('Dana Twelve');
  const eli = await mkUser('Eli Twelve');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  await addMember(flockId, dana, 'accepted');
  await addMember(flockId, eli, 'invited');
  // The joiner is the one who pressed block, on a member who is not the host.
  await block(eli, dana);

  const res = await call('POST', `/api/flocks/${flockId}/join`, { token: eli.token });
  assert.strictEqual(res.status, 403, JSON.stringify(res.body));
  assert.strictEqual(await memberStatus(flockId, eli), 'invited');
});

test('a member already in is not turned out by a block made since, and a plan with no block still seats', async () => {
  const host = await mkUser('Host Thirteen');
  const fay = await mkUser('Fay Thirteen');
  const gus = await mkUser('Gus Thirteen');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  await addMember(flockId, fay, 'accepted');
  await addMember(flockId, gus, 'invited');

  const seated = await call('POST', `/api/flocks/${flockId}/join`, { token: gus.token });
  assert.strictEqual(seated.status, 200, JSON.stringify(seated.body));
  assert.strictEqual(await memberStatus(flockId, gus), 'accepted');

  // Two people already in who then block each other stay where they were, as
  // on the link: a re-tap of the plan is not a new membership.
  await block(fay, gus);
  const again = await call('POST', `/api/flocks/${flockId}/join`, { token: gus.token });
  assert.strictEqual(again.status, 200, JSON.stringify(again.body));
  assert.strictEqual(await memberStatus(flockId, gus), 'accepted');
});

// How many requests are queued behind a lock right now.
async function waitForLockWaiters(n) {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`
    );
    if (rows[0].n >= n) return;
    await sleep(25);
  }
  throw new Error(`fewer than ${n} requests ever waited on the plan's row`);
}

test('a blocked pair joining through the two doors at once cannot both be seated', async () => {
  // Alice holds an in-app invite and Bob holds the share link, and Alice has blocked him.
  const host = await mkUser('Host TwentyFour');
  const alice = await mkUser('Alice TwentyFour');
  const bob = await mkUser('Bob TwentyFour');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  await addMember(flockId, alice, 'invited');
  await block(alice, bob);
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });

  const holder = await pool.connect();
  let accept;
  let walkIn;
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
    accept = call('POST', `/api/flocks/${flockId}/join`, { token: alice.token });
    await waitForLockWaiters(1);
    walkIn = call('POST', `/api/guest/${link}/join`, { token: bob.token });
    await waitForLockWaiters(2);
    await holder.query('COMMIT');
  } finally {
    holder.release();
  }
  const [a, b] = await Promise.all([accept, walkIn]);

  assert.strictEqual(a.status, 200, JSON.stringify(a.body));
  assert.strictEqual(await memberStatus(flockId, alice), 'accepted', 'Alice took the row first and is in');
  assert.strictEqual(b.status, 403, JSON.stringify(b.body));
  assert.deepStrictEqual(b.body, { error: 'You cannot join this plan.', code: 'CANNOT_JOIN' },
    'the link door reads her under the lock, and says it the way the accept does');
  assert.strictEqual(await memberStatus(flockId, bob), undefined, 'and nothing was written for Bob');
});

test('the accept is refused the same way when the walk-in commits first', async () => {
  const host = await mkUser('Host TwentyFive');
  const alice = await mkUser('Alice TwentyFive');
  const bob = await mkUser('Bob TwentyFive');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  await addMember(flockId, alice, 'invited');
  await block(bob, alice);
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });

  const holder = await pool.connect();
  let walkIn;
  let accept;
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
    walkIn = call('POST', `/api/guest/${link}/join`, { token: bob.token });
    await waitForLockWaiters(1);
    accept = call('POST', `/api/flocks/${flockId}/join`, { token: alice.token });
    await waitForLockWaiters(2);
    await holder.query('COMMIT');
  } finally {
    holder.release();
  }
  const [b, a] = await Promise.all([walkIn, accept]);

  assert.strictEqual(b.status, 200, JSON.stringify(b.body));
  assert.strictEqual(b.body.joined, true);
  assert.strictEqual(a.status, 403, JSON.stringify(a.body));
  assert.deepStrictEqual(a.body, { error: 'You cannot join this plan.', code: 'CANNOT_JOIN' });
  assert.strictEqual(await memberStatus(flockId, alice), 'invited');
});

// PUT refuses an event_time earlier than the row, and POST / takes any.

test('three plans created for three different past slots earn one plan, not three', async () => {
  const ada = await mkUser('Ada Fourteen');
  const bea = await mkUser('Bea Fourteen');
  const weeksAgo = Date.now() - 30 * 86400e3;
  for (let i = 0; i < 3; i += 1) {
    const created = await call('POST', '/api/flocks', {
      token: ada.token,
      body: { name: `Loop ${i}`, event_time: new Date(weeksAgo + i * 4 * 3600e3).toISOString() },
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    const flockId = created.body.flock.id;
    await addMember(flockId, bea, 'accepted');
    const done = await call('PUT', `/api/flocks/${flockId}`, { token: ada.token, body: { status: 'completed' } });
    assert.strictEqual(done.status, 200, JSON.stringify(done.body));
    const marked = await call('POST', `/api/flocks/${flockId}/attendance`, {
      token: ada.token,
      body: { attendance: [{ userId: ada.id, attended: true }, { userId: bea.id, attended: true }] },
    });
    assert.strictEqual(marked.status, 200, JSON.stringify(marked.body));
  }
  const { rows } = await pool.query('SELECT total_plans_joined, total_plans_attended FROM users WHERE id = $1', [ada.id]);
  assert.deepStrictEqual(rows[0], { total_plans_joined: 1, total_plans_attended: 1 },
    'one burst of creates is one evening, whatever times they were given');
});

test('a plan made before its evening still counts at the evening it was for', async () => {
  const cal = await mkUser('Cal Fifteen');
  const dee = await mkUser('Dee Fifteen');
  // Two real plans, made days ahead and eight hours apart: two evenings.
  for (const hoursAgo of [9, 1]) {
    const { rows } = await pool.query(
      `INSERT INTO flocks (name, creator_id, status, event_time, created_at)
       VALUES ('Real', $1, 'completed', (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $2::int),
               (NOW() AT TIME ZONE 'UTC') - INTERVAL '3 days')
       RETURNING id`,
      [cal.id, hoursAgo]
    );
    await addMember(rows[0].id, cal, 'accepted');
    await addMember(rows[0].id, dee, 'accepted');
    const marked = await call('POST', `/api/flocks/${rows[0].id}/attendance`, {
      token: cal.token,
      body: { attendance: [{ userId: cal.id, attended: true }, { userId: dee.id, attended: true }] },
    });
    assert.strictEqual(marked.status, 200, JSON.stringify(marked.body));
  }
  const { rows } = await pool.query('SELECT total_plans_joined FROM users WHERE id = $1', [cal.id]);
  assert.strictEqual(rows[0].total_plans_joined, 2);
});


const KOME_PHOTO = '/api/venues/photo?ref=kome0001';

async function venueOf(flockId) {
  const { rows } = await pool.query(
    `SELECT venue_name, venue_address, venue_id, venue_latitude, venue_longitude,
            venue_rating::float AS venue_rating, venue_photo_url
       FROM flocks WHERE id = $1`,
    [flockId]
  );
  return rows[0];
}

async function atKome(host) {
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  await pool.query(
    `UPDATE flocks SET venue_name = 'Kome', venue_address = '1 Kome St', venue_id = 'ChIJkome000001',
                       venue_latitude = 40.7, venue_longitude = -74.0, venue_rating = 4.5,
                       venue_photo_url = $2
      WHERE id = $1`,
    [flockId, KOME_PHOTO]
  );
  return flockId;
}

test('confirming a different venue with no coordinates leaves nothing of the old venue behind', async () => {
  const host = await mkUser('Host Sixteen');
  const flockId = await atKome(host);

  // What the vote panel sends for a venue voted from a shared card that carried no
  // coordinates, photo or rating: a name, an empty address and the vote row's place id.
  const res = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: "Joe's Bar", venue_address: '', venue_id: 'ChIJjoes00001', status: 'confirmed' },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const want = {
    venue_name: "Joe's Bar", venue_address: '', venue_id: 'ChIJjoes00001',
    venue_latitude: null, venue_longitude: null, venue_rating: null, venue_photo_url: null,
  };
  assert.deepStrictEqual(await venueOf(flockId), want, 'no coordinate, photo or rating of Kome survives');
  assert.strictEqual(res.body.flock.venue_latitude, null, 'and the members are told the same thing');
});

test('a different venue with no place id does not keep the old place id', async () => {
  const host = await mkUser('Host Seventeen');
  const flockId = await atKome(host);
  const res = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: "Joe's Bar", venue_latitude: 40.8, venue_longitude: -73.9 },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const v = await venueOf(flockId);
  assert.strictEqual(v.venue_id, null, 'Directions and check-in no longer lead to Kome');
  assert.deepStrictEqual([v.venue_latitude, v.venue_longitude], [40.8, -73.9]);
  assert.strictEqual(v.venue_address, null);
});

test('the same venue sent again with less than the plan has keeps what the plan has', async () => {
  const host = await mkUser('Host Eighteen');
  const flockId = await atKome(host);
  // Lock it in on the venue the plan is already at, from a card with none of
  // the detail: by place id, and by name when the body carries no id.
  const byId = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_id: 'ChIJkome000001', status: 'confirmed' },
  });
  assert.strictEqual(byId.status, 200, JSON.stringify(byId.body));
  const byName = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_rating: 4.8 },
  });
  assert.strictEqual(byName.status, 200, JSON.stringify(byName.body));
  assert.deepStrictEqual(await venueOf(flockId), {
    venue_name: 'Kome', venue_address: '1 Kome St', venue_id: 'ChIJkome000001',
    venue_latitude: 40.7, venue_longitude: -74.0, venue_rating: 4.8, venue_photo_url: KOME_PHOTO,
  }, 'kept, and filled in where the body added something');

  // A PUT that names no venue at all touches none of it.
  const rename = await call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { name: 'Friday' } });
  assert.strictEqual(rename.status, 200, JSON.stringify(rename.body));
  assert.strictEqual((await venueOf(flockId)).venue_latitude, 40.7);
});

test('locking in the venue the plan is at with an empty address keeps the address it has', async () => {
  const host = await mkUser('Host TwentyEight');
  const flockId = await atKome(host);
  // What the vote sheet sends for the plan's own place when no card or pin gave it an address.
  const byId = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_address: '', venue_id: 'ChIJkome000001', status: 'confirmed' },
  });
  assert.strictEqual(byId.status, 200, JSON.stringify(byId.body));
  assert.strictEqual(byId.body.flock.venue_address, '1 Kome St', 'the host is answered with it');
  const byName = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_address: '' },
  });
  assert.strictEqual(byName.status, 200, JSON.stringify(byName.body));
  assert.deepStrictEqual(await venueOf(flockId), {
    venue_name: 'Kome', venue_address: '1 Kome St', venue_id: 'ChIJkome000001',
    venue_latitude: 40.7, venue_longitude: -74.0, venue_rating: 4.5, venue_photo_url: KOME_PHOTO,
  });

  // A new address for the same place is still taken.
  const moved = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_address: '2 Kome St', venue_id: 'ChIJkome000001' },
  });
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  assert.strictEqual((await venueOf(flockId)).venue_address, '2 Kome St');
});

// A vote holds a place's name and id and nothing else, so the rest is asked of Google.
async function withGoogle(answer, run) {
  const realFetch = global.fetch;
  const asked = [];
  process.env.GOOGLE_PLACES_API_KEY = 'test-key';
  global.fetch = async (url) => { asked.push(String(url)); return answer(); };
  try {
    return await run(asked);
  } finally {
    global.fetch = realFetch;
    delete process.env.GOOGLE_PLACES_API_KEY;
  }
}
const googleSays = (id) => ({
  status: 200,
  json: async () => ({
    id, formattedAddress: '9 Elm St', location: { latitude: 39.74, longitude: -104.98 }, rating: 4.4,
    photos: [{ name: `places/${id}/photos/p1` }],
  }),
});
const onElm = (id) => ({
  venue_name: 'Oakwood', venue_address: '9 Elm St', venue_id: id, venue_latitude: 39.74, venue_longitude: -104.98,
  venue_rating: 4.4, venue_photo_url: `/api/venues/photo?ref=places%2F${id}%2Fphotos%2Fp1&maxwidth=400`,
});

test('a plan given only a name and a place id gets the rest: locked in from votes, or just started', async () => {
  const host = await mkUser('Host Elm');
  const voted = await mkFlock(host, { hoursFromNow: 24 });
  await withGoogle(() => googleSays('ChIJoakwood001'), async (asked) => {
    const locked = await call('PUT', `/api/flocks/${voted}`, {
      token: host.token,
      body: { venue_name: 'Oakwood', venue_address: '', venue_id: 'ChIJoakwood001', status: 'confirmed' },
    });
    assert.strictEqual(locked.status, 200, JSON.stringify(locked.body));
    assert.deepStrictEqual(await venueOf(voted), onElm('ChIJoakwood001'));
    assert.strictEqual(locked.body.flock.venue_latitude, 39.74, 'and the host is answered with it');
    assert.strictEqual(locked.body.flock.status, 'confirmed');

    // The plan has it all now, so locking in again asks nobody.
    await call('PUT', `/api/flocks/${voted}`, { token: host.token, body: { venue_name: 'Oakwood', venue_id: 'ChIJoakwood001', status: 'confirmed' } });
    assert.strictEqual(asked.length, 1);
  });
  await withGoogle(() => googleSays('ChIJoakwood002'), async () => {
    const made = await call('POST', '/api/flocks', { token: host.token, body: { name: 'Tacos', venue_name: 'Oakwood', venue_id: 'ChIJoakwood002' } });
    assert.strictEqual(made.status, 201, JSON.stringify(made.body));
    assert.deepStrictEqual(await venueOf(made.body.flock.id), onElm('ChIJoakwood002'));
  });
});

test('a slow answer about a place never lands over a later pick, and never holds the plan up', async () => {
  const host = await mkUser('Host Slow');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  let answerNow;
  const later = new Promise((resolve) => { answerNow = resolve; });
  await withGoogle(async () => { await later; return googleSays('ChIJslowplace1'); }, async () => {
    const first = call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { venue_name: 'Slow', venue_id: 'ChIJslowplace1' } });
    while ((await venueOf(flockId)).venue_id !== 'ChIJslowplace1') await sleep(5);
    await call('PUT', `/api/flocks/${flockId}`, {
      token: host.token, body: { venue_name: 'Next', venue_id: 'ChIJnextplace1', venue_latitude: 40.8, venue_longitude: -73.9 },
    });
    answerNow();
    assert.strictEqual((await first).body.flock.venue_name, 'Next', 'the host is answered with the later pick');
    const held = await venueOf(flockId);
    assert.deepStrictEqual([held.venue_name, held.venue_latitude, held.venue_address], ['Next', 40.8, null]);
  });
  await withGoogle(() => new Promise(() => {}), async () => {
    const saved = await call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { venue_name: 'Silent', venue_id: 'ChIJsilentone1' } });
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
    assert.deepStrictEqual([saved.body.flock.venue_name, saved.body.flock.venue_latitude], ['Silent', null]);
  });
  const query = pool.query;
  pool.query = (sql, ...rest) => (/NULLIF\(venue_address/.test(sql)
    ? Promise.reject(new Error('database away')) : query.call(pool, sql, ...rest));
  try {
    await withGoogle(() => googleSays('ChIJunsaved001'), async () => {
      const saved = await call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { venue_name: 'Kept', venue_id: 'ChIJunsaved001' } });
      assert.strictEqual(saved.status, 200, 'the pick was saved, so the host is not told it failed');
      assert.strictEqual(saved.body.flock.venue_name, 'Kept');
    });
  } finally {
    pool.query = query;
  }
});

test('an answer about a place that comes after the wait still reaches the plan', async () => {
  const host = await mkUser('Host Late');
  const picked = await mkFlock(host, { hoursFromNow: 24 });
  for (const [id, save] of [
    ['ChIJlateplace01', () => call('PUT', `/api/flocks/${picked}`, { token: host.token, body: { venue_name: 'Oakwood', venue_id: 'ChIJlateplace01' } })],
    ['ChIJlateplace02', () => call('POST', '/api/flocks', { token: host.token, body: { name: 'Tacos', venue_name: 'Oakwood', venue_id: 'ChIJlateplace02' } })],
  ]) {
    let answerNow;
    const later = new Promise((resolve) => { answerNow = resolve; });
    await withGoogle(async () => { await later; return googleSays(id); }, async () => {
      const saved = await save();
      assert.strictEqual(saved.body.flock.venue_latitude, null, 'the plan did not wait for it');
      answerNow();
      const until = Date.now() + 3000;
      while ((await venueOf(saved.body.flock.id)).venue_latitude === null && Date.now() < until) await sleep(10);
      assert.deepStrictEqual(await venueOf(saved.body.flock.id), onElm(id));
    });
  }
});

test('whatever comes of the lookup, the answer is the pick the plan holds by then', async () => {
  const host = await mkUser('Host Twice');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const mistapThenRight = async (id, google, release = () => {}) => {
    await withGoogle(google, async () => {
      const first = call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { venue_name: 'Mistap', venue_id: id, status: 'confirmed' } });
      while ((await venueOf(flockId)).venue_id !== id) await sleep(5);
      await call('PUT', `/api/flocks/${flockId}`, {
        token: host.token, body: { venue_name: 'Right', venue_id: `${id}right`, venue_latitude: 40.8, venue_longitude: -73.9 },
      });
      release();
      assert.strictEqual((await first).body.flock.venue_name, 'Right');
    });
  };
  const gated = (result) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    return [async () => { await gate; return result; }, release];
  };
  await mistapThenRight('ChIJrefused001', ...gated({ status: 500, json: async () => ({}) }));
  await mistapThenRight('ChIJsilence001', () => new Promise(() => {}));
  const { query } = pool;
  pool.query = (sql, ...rest) => (/NULLIF\(venue_address/.test(sql)
    ? Promise.reject(new Error('database away')) : query.call(pool, sql, ...rest));
  try {
    await mistapThenRight('ChIJunfilled01', ...gated(googleSays('ChIJunfilled01')));
  } finally {
    pool.query = query;
  }
});

test('the same name at a different place id is a different venue', async () => {
  const host = await mkUser('Host Nineteen');
  const flockId = await atKome(host);
  const res = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token,
    body: { venue_name: 'Kome', venue_id: 'ChIJkome000002' },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const v = await venueOf(flockId);
  assert.deepStrictEqual([v.venue_id, v.venue_latitude, v.venue_photo_url], ['ChIJkome000002', null, null]);
});

// The socket's confirm, select_venue, is the second writer of the same row.
function socketAs(user) {
  const handlers = new Map();
  const io = {
    emitted: [],
    sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
    to(room) {
      return {
        except() { return this; },
        emit(event, payload) { io.emitted.push({ room, event, payload }); },
      };
    },
  };
  const socket = {
    id: `plan-flow-${user.id}`,
    user: { id: user.id, name: user.name },
    rooms: new Set(),
    handshake: null,
    on(event, fn) { handlers.set(event, fn); },
    join(room) { socket.rooms.add(room); },
    leave(room) { socket.rooms.delete(room); },
    emit(event, payload) { io.emitted.push({ room: 'self', event, payload }); },
    disconnect() {},
  };
  require('../sockets/handlers').registerHandlers(io, socket);
  return { io, fire: (event, payload) => handlers.get(event)(payload) };
}

test('the socket confirm of a different venue leaves nothing of the old one, and tells the room so', async () => {
  const host = await mkUser('Host TwentySix');
  const flockId = await atKome(host);
  const { io, fire } = socketAs(host);

  await fire('select_venue', { flockId, venue_name: "Joe's Bar", venue_id: 'ChIJjoes00001' });
  assert.deepStrictEqual(await venueOf(flockId), {
    venue_name: "Joe's Bar", venue_address: null, venue_id: 'ChIJjoes00001',
    venue_latitude: null, venue_longitude: null, venue_rating: null, venue_photo_url: null,
  }, 'no address, coordinate, rating or photo of Kome survives');
  assert.strictEqual(await statusOf(flockId), 'confirmed');

  const selected = io.emitted.find((e) => e.event === 'venue_selected');
  assert.ok(selected, JSON.stringify(io.emitted));
  assert.deepStrictEqual(
    [selected.payload.venue_latitude, selected.payload.venue_longitude, selected.payload.venue_photo_url],
    [null, null, null],
    'every open app is told the old pin is gone'
  );
});

test('the socket confirm of the venue the plan is already at keeps what the plan has', async () => {
  const host = await mkUser('Host TwentySeven');
  const flockId = await atKome(host);
  const { io, fire } = socketAs(host);

  // By name alone, the way a client that holds no place id sends it.
  await fire('select_venue', { flockId, venue_name: 'Kome' });
  assert.deepStrictEqual(await venueOf(flockId), {
    venue_name: 'Kome', venue_address: '1 Kome St', venue_id: 'ChIJkome000001',
    venue_latitude: 40.7, venue_longitude: -74.0, venue_rating: 4.5, venue_photo_url: KOME_PHOTO,
  });
  const selected = io.emitted.find((e) => e.event === 'venue_selected');
  assert.strictEqual(selected.payload.venue_id, 'ChIJkome000001', 'the room hears the place id the row kept');
  assert.strictEqual(selected.payload.venue_latitude, 40.7);

  // The same name at a different place id is a different venue here too.
  await fire('select_venue', { flockId, venue_name: 'Kome', venue_id: 'ChIJkome000002' });
  const moved = await venueOf(flockId);
  assert.deepStrictEqual([moved.venue_id, moved.venue_latitude, moved.venue_photo_url], ['ChIJkome000002', null, null]);
});

// The deadline crosses a naive event_time and a zoned expires_at, so it is run.

const DAY_MS = 86400e3;
const linkExpiry = async (token) => new Date((await pool.query(
  'SELECT expires_at FROM flock_invite_links WHERE token = $1', [token]
)).rows[0].expires_at).getTime();

test('moving a plan weeks out moves the shared link\'s deadline with it', async () => {
  const host = await mkUser('Host Twenty');
  const flockId = await mkFlock(host, { hoursFromNow: 48 });
  const minted = await call('POST', `/api/flocks/${flockId}/invite-link`, { token: host.token });
  assert.strictEqual(minted.status, 200, JSON.stringify(minted.body));
  const before = await linkExpiry(minted.body.token);
  assert.ok(before < Date.now() + 15 * DAY_MS, 'minted for a plan two days out: the fourteen-day floor');

  const newTime = new Date(Date.now() + 30 * DAY_MS);
  const moved = await call('PUT', `/api/flocks/${flockId}`, { token: host.token, body: { event_time: newTime.toISOString() } });
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  const after = await linkExpiry(minted.body.token);
  assert.ok(Math.abs(after - (newTime.getTime() + 7 * DAY_MS)) < 5000,
    `the link now lasts to a week after the new time (off by ${after - (newTime.getTime() + 7 * DAY_MS)}ms)`);

  // And it is the same link: Share hands back the token already in the chat.
  const again = await call('POST', `/api/flocks/${flockId}/invite-link`, { token: host.token });
  assert.strictEqual(again.body.token, minted.body.token);

  // Moving it back earlier shortens nothing already promised.
  const earlier = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token, body: { event_time: new Date(Date.now() + 3 * DAY_MS).toISOString() },
  });
  assert.strictEqual(earlier.status, 200, JSON.stringify(earlier.body));
  assert.strictEqual(await linkExpiry(minted.body.token), after);
});

test('a reschedule never revives a revoked or a lapsed link', async () => {
  const host = await mkUser('Host TwentyOne');
  const flockId = await mkFlock(host, { hoursFromNow: 48 });
  const revoked = await mkLinkRow(flockId, host, { revoked: true, expiresInDays: 10 });
  const lapsed = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: -1 });
  const before = [await linkExpiry(revoked), await linkExpiry(lapsed)];

  const moved = await call('PUT', `/api/flocks/${flockId}`, {
    token: host.token, body: { event_time: new Date(Date.now() + 30 * DAY_MS).toISOString() },
  });
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  assert.deepStrictEqual([await linkExpiry(revoked), await linkExpiry(lapsed)], before);
});

async function mkLinkRow(flockId, creator, { revoked, expiresInDays }) {
  seq += 1;
  const token = `RaceLink${seq}x${flockId}abcdefgh`;
  await pool.query(
    `INSERT INTO flock_invite_links (token, flock_id, created_by, revoked, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + make_interval(days => $5::int))`,
    [token, flockId, creator.id, revoked, expiresInDays]
  );
  return token;
}


async function sayAs(linkToken, body) {
  return call('POST', `/api/guest/${linkToken}/rsvp`, { body });
}

test('a first name retired on a join stays free for the next person, and its own page says they joined', async () => {
  const host = await mkUser('Host TwentyTwo');
  const sam = await mkUser('Sam Rivera');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });

  // Sam answers the link by first name, then makes the account and joins.
  const answered = await sayAs(link, { name: 'Sam', status: 'in' });
  assert.strictEqual(answered.status, 201, JSON.stringify(answered.body));
  const joined = await call('POST', `/api/guest/${link}/join`, { token: sam.token, body: { guestToken: answered.body.guestToken } });
  assert.strictEqual(joined.status, 200, JSON.stringify(joined.body));

  // A different Sam on the same link is an ordinary new answer.
  const other = await sayAs(link, { name: 'Sam', status: 'in' });
  assert.strictEqual(other.status, 201, JSON.stringify(other.body));

  const row = (await pool.query(
    'SELECT is_hidden, retired_at FROM guest_rsvps WHERE guest_token = $1', [answered.body.guestToken]
  )).rows[0];
  assert.strictEqual(row.is_hidden, true, 'retired, so counted once');
  assert.ok(row.retired_at, 'and stamped as retired, not taken down');

  // The first Sam's browser is told they joined, not that the answer is gone.
  const me = await call('POST', `/api/guest/${link}/me`, { body: { guestToken: answered.body.guestToken } });
  assert.strictEqual(me.status, 403, JSON.stringify(me.body));
  assert.strictEqual(me.body.code, 'JOINED_IN_APP');
  assert.doesNotMatch(me.body.error, /removed|cannot be used/);
  const edit = await sayAs(link, { name: 'Sam', status: 'out', guestToken: answered.body.guestToken });
  assert.strictEqual(edit.status, 403, JSON.stringify(edit.body));
  assert.strictEqual(edit.body.code, 'JOINED_IN_APP');
});

const retiredBy = async (guestToken) => (await pool.query(
  'SELECT is_hidden, retired_user_id FROM guest_rsvps WHERE guest_token = $1', [guestToken]
)).rows[0];

// Dana answers the link by name, then joins the plan with an account.
async function danaJoined(tag) {
  const host = await mkUser(`Host ${tag}`);
  const dana = await mkUser('Dana Reed');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });
  const answered = await sayAs(link, { name: 'Dana', status: 'in' });
  assert.strictEqual(answered.status, 201, JSON.stringify(answered.body));
  const { guestToken } = answered.body;
  const joined = await call('POST', `/api/guest/${link}/join`, { token: dana.token, body: { guestToken } });
  assert.strictEqual(joined.status, 200, JSON.stringify(joined.body));
  return { dana, flockId, link, guestToken };
}
const askMe = (link, guestToken) => call('POST', `/api/guest/${link}/me`, { body: { guestToken } });

test('every way in records the account that joined on the answer it retires', async () => {
  const fresh = await danaJoined('Records');
  assert.deepStrictEqual(await retiredBy(fresh.guestToken), { is_hidden: true, retired_user_id: fresh.dana.id });

  // Already a member, answering again by name and then signing in from the link.
  const again = await sayAs(fresh.link, { name: 'Dana', status: 'in' });
  assert.strictEqual(again.status, 201, JSON.stringify(again.body));
  const resigned = await call('POST', `/api/guest/${fresh.link}/join`, { token: fresh.dana.token, body: { guestToken: again.body.guestToken } });
  assert.strictEqual(resigned.body.joined, false);
  assert.deepStrictEqual(await retiredBy(again.body.guestToken), { is_hidden: true, retired_user_id: fresh.dana.id });

  // Accepting the invite inside the app.
  const invited = await mkUser('Ivy Stone');
  await addMember(fresh.flockId, invited, 'invited');
  const g = await guestRow(fresh.flockId, 'Ivy Stone');
  const accepted = await call('POST', `/api/flocks/${fresh.flockId}/join`, { token: invited.token, body: { guestTokens: [g.guest_token] } });
  assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepStrictEqual(await retiredBy(g.guest_token), { is_hidden: true, retired_user_id: invited.id });
});

test('a vote, a budget answer and a still-coming tap under a joined answer say where that person stands', async () => {
  const { dana, flockId, link, guestToken } = await danaJoined('OldTab');
  const taps = [['vote', { venueName: 'Anywhere' }], ['budget', { amount: 20 }], ['reconfirm', {}]];
  const each = async (code) => {
    for (const [route, body] of taps) {
      const res = await call('POST', `/api/guest/${link}/${route}`, { body: { ...body, guestToken } });
      assert.strictEqual(res.status, 403, `${route} ${JSON.stringify(res.body)}`);
      assert.strictEqual(res.body.code, code, route);
    }
  };
  await each('JOINED_IN_APP');
  const left = await call('POST', `/api/flocks/${flockId}/leave`, { token: dana.token });
  assert.strictEqual(left.status, 200, JSON.stringify(left.body));
  await each('LEFT_IN_APP');

  // A token this plan never held keeps the plain refusal.
  const stranger = await call('POST', `/api/guest/${link}/vote`, { body: { venueName: 'Anywhere', guestToken: require('crypto').randomUUID() } });
  assert.strictEqual(stranger.status, 403);
  assert.deepStrictEqual(stranger.body, { error: 'RSVP first, then vote' });
});

test('the answer says joined only while that account is on the plan, and never which account', async () => {
  const { dana, flockId, link, guestToken } = await danaJoined('Leaves');
  assert.strictEqual((await askMe(link, guestToken)).body.code, 'JOINED_IN_APP');

  const left = await call('POST', `/api/flocks/${flockId}/leave`, { token: dana.token });
  assert.strictEqual(left.status, 200, JSON.stringify(left.body));

  const edit = () => sayAs(link, { name: 'Dana', status: 'in', guestToken });
  for (const res of [await askMe(link, guestToken), await edit()]) {
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'LEFT_IN_APP');
    assert.deepStrictEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.doesNotMatch(res.body.error, /Dana|Reed|joined|removed/i);
  }

  // Starting over under the same name is an ordinary first answer, and the old row stays hidden.
  const anew = await sayAs(link, { name: 'Dana', status: 'in' });
  assert.strictEqual(anew.status, 201, JSON.stringify(anew.body));
  assert.notStrictEqual(anew.body.guestToken, guestToken);
  assert.strictEqual((await askMe(link, anew.body.guestToken)).status, 200);
  assert.strictEqual((await retiredBy(guestToken)).is_hidden, true);
  const page = await call('GET', `/api/guest/${link}`);
  assert.deepStrictEqual(page.body.people.map((p) => p.name).sort(), ['Dana', 'Host']);
  assert.strictEqual(page.body.going, 2);

  // An account still listed but no longer accepted is not on the plan either.
  for (const status of ['declined', 'invited']) {
    await pool.query('DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2', [flockId, dana.id]);
    await addMember(flockId, dana, status);
    assert.strictEqual((await askMe(link, guestToken)).body.code, 'LEFT_IN_APP', status);
  }
  await pool.query("UPDATE flock_members SET status = 'accepted' WHERE flock_id = $1 AND user_id = $2", [flockId, dana.id]);
  assert.strictEqual((await askMe(link, guestToken)).body.code, 'JOINED_IN_APP');
});

test('an answer retired before the account was recorded still says joined', async () => {
  const { dana, flockId, link, guestToken } = await danaJoined('Legacy');
  await pool.query('UPDATE guest_rsvps SET retired_user_id = NULL WHERE guest_token = $1', [guestToken]);
  await pool.query('DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2', [flockId, dana.id]);
  assert.strictEqual((await askMe(link, guestToken)).body.code, 'JOINED_IN_APP');
  assert.strictEqual((await sayAs(link, { name: 'Dana', status: 'in', guestToken })).body.code, 'JOINED_IN_APP');
});

test('a name a moderator took down is still refused, and a stranger\'s token is still just unknown', async () => {
  const host = await mkUser('Host TwentyThree');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });
  const abusive = await sayAs(link, { name: 'Rude Name', status: 'in' });
  assert.strictEqual(abusive.status, 201, JSON.stringify(abusive.body));
  // What the moderator's hide writes for a guest row (routes/admin.js
  // TAKEDOWN_TARGETS: is_hidden, and the retired stamp cleared).
  await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE, retired_at = NULL WHERE guest_token = $1', [abusive.body.guestToken]);

  const again = await sayAs(link, { name: 'rude  name', status: 'in' });
  assert.strictEqual(again.status, 403, JSON.stringify(again.body));
  assert.match(again.body.error, /cannot be used on this flock/);
  const me = await call('POST', `/api/guest/${link}/me`, { body: { guestToken: abusive.body.guestToken } });
  assert.strictEqual(me.status, 403);
  assert.strictEqual(me.body.code, undefined, 'a takedown is not told it joined anything');
});

// The vote route answers first and pushes after, so each check waits for the send.

async function withPush(fn) {
  const firebaseService = require('../services/firebaseService');
  const realEnabled = firebaseService.isEnabled;
  const realSend = firebaseService.sendPushToUser;
  const sends = [];
  firebaseService.isEnabled = () => true;
  firebaseService.sendPushToUser = async (userId, title, body, data) => {
    sends.push({ userId: Number(userId), title, body, data });
    return { sent: 1, failed: 0 };
  };
  try {
    return await fn(sends);
  } finally {
    firebaseService.isEnabled = realEnabled;
    firebaseService.sendPushToUser = realSend;
  }
}

const votesIn = (sends) => sends.filter((s) => s.data && s.data.type === 'flock_votes_in');
const pushedAt = async (flockId) => (await pool.query(
  'SELECT votes_in_pushed_at FROM flocks WHERE id = $1', [flockId]
)).rows[0].votes_in_pushed_at;

async function vote(user, flockId, venue) {
  const res = await call('POST', `/api/flocks/${flockId}/vote`, { token: user.token, body: { venue_name: venue } });
  assert.ok(res.status === 201 || res.status === 200, JSON.stringify(res.body));
  return res;
}

// Waits long enough for a push the route would send after answering, so
// "nothing was sent" is a finding rather than a race.
async function settle() { await sleep(150); }

test('the host hears once, when the last member other than the host votes, with the leader', async () => {
  await withPush(async (sends) => {
    const host = await mkUser('Host Eleven');
    const bo = await mkUser('Bo Eleven');
    const cy = await mkUser('Cy Eleven');
    const dee = await mkUser('Dee Eleven');
    const flockId = await mkFlock(host);
    await addMember(flockId, bo, 'accepted');
    await addMember(flockId, cy, 'accepted');
    // An invite nobody answered is not a voter the host is waiting on.
    await addMember(flockId, dee, 'invited');

    await vote(bo, flockId, 'Kome');
    await vote(host, flockId, 'Ramen');
    await settle();
    assert.deepStrictEqual(votesIn(sends), [], 'Cy has not voted yet');
    assert.strictEqual(await pushedAt(flockId), null);

    await vote(cy, flockId, 'Kome');
    const until = Date.now() + 3000;
    while (votesIn(sends).length === 0 && Date.now() < until) await sleep(20);
    assert.deepStrictEqual(votesIn(sends).map((s) => [s.userId, s.title, s.body]),
      [[host.id, 'The votes are in', 'Kome is ahead for Plan. Lock it in?']]);
    assert.strictEqual(votesIn(sends)[0].data.flockId, String(flockId));
    assert.ok(await pushedAt(flockId), 'the claim is recorded on the plan');

    // A member changing their mind afterwards is not a second "votes are in".
    await vote(bo, flockId, 'Ramen');
    await settle();
    assert.strictEqual(votesIn(sends).length, 1);
  });
});

test('two last votes landing together send the host one push', async () => {
  await withPush(async (sends) => {
    const host = await mkUser('Host Twelve');
    const ed = await mkUser('Ed Twelve');
    const flo = await mkUser('Flo Twelve');
    const flockId = await mkFlock(host);
    await addMember(flockId, ed, 'accepted');
    await addMember(flockId, flo, 'accepted');

    await Promise.all([vote(ed, flockId, 'Kome'), vote(flo, flockId, 'Kome')]);
    const until = Date.now() + 3000;
    while (votesIn(sends).length === 0 && Date.now() < until) await sleep(20);
    await settle();
    assert.strictEqual(votesIn(sends).length, 1, 'both votes found everyone voted; only one may claim the push');
    assert.strictEqual(votesIn(sends)[0].userId, host.id);
  });
});

test('a plan already locked in, or voted on only by its host, sends nothing', async () => {
  await withPush(async (sends) => {
    const host = await mkUser('Host Thirteen');
    const gus = await mkUser('Gus Thirteen');
    const locked = await mkFlock(host, { status: 'confirmed' });
    await addMember(locked, gus, 'accepted');
    const refused = await call('POST', `/api/flocks/${locked}/vote`, { token: gus.token, body: { venue_name: 'Kome' } });
    assert.strictEqual(refused.status, 409, 'a plan locked in takes no vote');

    // The host voting on a plan whose only other member has not.
    const hal = await mkUser('Hal Thirteen');
    const open = await mkFlock(host);
    await addMember(open, hal, 'accepted');
    await vote(host, open, 'Kome');

    await settle();
    assert.deepStrictEqual(votesIn(sends), []);
    assert.strictEqual(await pushedAt(locked), null, 'a confirmed plan has nothing left to lock in');
    assert.strictEqual(await pushedAt(open), null);
  });
});

test('the host is not kept waiting on a banned member, and a plan with only a banned member besides the host sends nothing', async () => {
  await withPush(async (sends) => {
    const host = await mkUser('Host Eighteen');
    const mo = await mkUser('Mo Eighteen');
    const zed = await mkUser('Zed Eighteen', { banned: true });
    const flockId = await mkFlock(host);
    await addMember(flockId, mo, 'accepted');
    await addMember(flockId, zed, 'accepted');

    await vote(mo, flockId, 'Kome');
    const until = Date.now() + 3000;
    while (votesIn(sends).length === 0 && Date.now() < until) await sleep(20);
    assert.deepStrictEqual(votesIn(sends).map((s) => [s.userId, s.data.flockId]), [[host.id, String(flockId)]],
      'the votes-in push waited on a banned member who never voted');

    // Nobody but a banned account to wait on is nobody to wait on.
    const alone = await mkFlock(host);
    await addMember(alone, zed, 'accepted');
    await vote(host, alone, 'Kome');
    await settle();
    assert.strictEqual(await pushedAt(alone), null);
  });
});

test('with push not configured the vote claims nothing, so a later vote can still tell the host', async () => {
  const host = await mkUser('Host Fourteen');
  const ivy = await mkUser('Ivy Fourteen');
  const flockId = await mkFlock(host);
  await addMember(flockId, ivy, 'accepted');
  await vote(ivy, flockId, 'Kome');
  await settle();
  assert.strictEqual(await pushedAt(flockId), null);
});

// about a plan already locked in is a nudge whose reason has passed.
test('a votes-in push that waited is not sent once the plan is locked in, and only ever to the host', async () => {
  const pushHelper = require('../services/pushHelper');
  const firebaseService = require('../services/firebaseService');
  const host = await mkUser('Host Fifteen');
  const jo = await mkUser('Jo Fifteen');
  const lockedLater = await mkFlock(host);
  await addMember(lockedLater, jo, 'accepted');
  // A second plan, still being planned, so the sweep below proves it sends.
  const otherHost = await mkUser('Host Sixteen');
  const kit = await mkUser('Kit Sixteen');
  const stillOpen = await mkFlock(otherHost);
  await addMember(stillOpen, kit, 'accepted');
  const data = (flockId) => ({ type: 'flock_votes_in', flockId: String(flockId) });

  assert.strictEqual(await pushHelper.canNotify(host.id, data(lockedLater)), true, 'a plan still being planned, to its host');
  assert.strictEqual(await pushHelper.canNotify(jo.id, data(lockedLater)), false, 'a member cannot lock it in, so is never asked to');
  assert.strictEqual(await pushHelper.canNotify(host.id, { type: 'flock_votes_in' }), false, 'a payload naming no plan cannot be asked');

  // One device each, with no time zone on record, so nothing waits for morning.
  for (const u of [host, otherHost]) {
    await pool.query('INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)', [u.id, `fcm-pfr-${u.id}-${'x'.repeat(40)}`]);
  }
  const queue = async (userId, flockId) => Number((await pool.query(
    `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at)
     VALUES ($1, 'retry', 'The votes are in', 'Kome is ahead for Plan. Lock it in?', $2::jsonb,
             NOW() - INTERVAL '1 second', NOW() + INTERVAL '1 hour')
     RETURNING id`,
    [userId, JSON.stringify(data(flockId))]
  )).rows[0].id);
  const staleRow = await queue(host.id, lockedLater);
  const liveRow = await queue(otherHost.id, stillOpen);
  // The host locks it in while the push waits.
  await pool.query("UPDATE flocks SET status = 'confirmed' WHERE id = $1", [lockedLater]);

  const sent = [];
  pushHelper._resetDebounce();
  firebaseService.__setSenderForTests((message) => { sent.push(message); return 'ok'; });
  try {
    await pushHelper.sweepPushOutbox();
  } finally {
    firebaseService.__setSenderForTests(null);
    pushHelper._resetDebounce();
  }
  const told = sent.filter((m) => JSON.stringify(m).includes('flock_votes_in')).map((m) => m.data && m.data.flockId);
  assert.deepStrictEqual(told, [String(stillOpen)], 'only the plan still being planned was pushed');
  const left = await pool.query('SELECT id FROM push_outbox WHERE id = ANY($1::bigint[])', [[staleRow, liveRow]]);
  assert.deepStrictEqual(left.rows, [], 'the refused row is dropped, not kept to be tried again');

  for (const status of ['confirmed', 'cancelled', 'completed']) {
    await pool.query('UPDATE flocks SET status = $2 WHERE id = $1', [lockedLater, status]);
    assert.strictEqual(await pushHelper.canNotify(host.id, data(lockedLater)), false, status);
  }
});

test('a "Still in?" push that waited is not sent once the plan has begun, been called off or been answered', async () => {
  const pushHelper = require('../services/pushHelper');
  const firebaseService = require('../services/firebaseService');
  const opened = async (host, hoursFromNow) => {
    const id = await mkFlock(host, { status: 'confirmed', hoursFromNow });
    await pool.query('UPDATE flocks SET reconfirm_opened_at = NOW() WHERE id = $1', [id]);
    return id;
  };
  const data = (flockId) => ({ type: 'flock_reconfirm', flockId: String(flockId) });
  const host = await mkUser('Host Seventeen');
  const lu = await mkUser('Lu Seventeen');
  const live = await opened(host, 2);
  await addMember(live, lu, 'accepted');

  assert.strictEqual(await pushHelper.canNotify(lu.id, data(live)), true, 'an open window on a plan still ahead');
  assert.strictEqual(await pushHelper.canNotify(lu.id, { type: 'flock_reconfirm' }), false, 'a payload naming no plan cannot be asked');

  const begun = await opened(host, -1);
  await addMember(begun, lu, 'accepted');
  assert.strictEqual(await pushHelper.canNotify(lu.id, data(begun)), false, 'the plan has begun');

  const moved = await opened(host, 2);
  await addMember(moved, lu, 'accepted');
  // A time change closes the window (routes/flocks.js PUT /:id).
  await pool.query('UPDATE flocks SET reconfirm_opened_at = NULL WHERE id = $1', [moved]);
  assert.strictEqual(await pushHelper.canNotify(lu.id, data(moved)), false, 'no window is open');

  const answered = await opened(host, 2);
  await addMember(answered, lu, 'accepted');
  await pool.query('UPDATE flock_members SET reconfirmed_at = NOW() WHERE flock_id = $1 AND user_id = $2', [answered, lu.id]);
  assert.strictEqual(await pushHelper.canNotify(lu.id, data(answered)), false, 'already answered in the app');

  const calledOff = await opened(host, 2);
  await addMember(calledOff, lu, 'accepted');

  // One device, with no time zone on record, so nothing waits for morning.
  await pool.query('INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)', [lu.id, `fcm-pfr-${lu.id}-${'x'.repeat(40)}`]);
  const queue = async (flockId) => Number((await pool.query(
    `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at)
     VALUES ($1, 'quiet', 'Still in?', 'Plan starts at 9 PM. Tap to say you''re still coming.', $2::jsonb,
             NOW() - INTERVAL '1 second', NOW() + INTERVAL '1 hour')
     RETURNING id`,
    [lu.id, JSON.stringify(data(flockId))]
  )).rows[0].id);
  const rows = [await queue(calledOff), await queue(live)];
  // Called off overnight, while the push waits.
  await pool.query("UPDATE flocks SET status = 'cancelled' WHERE id = $1", [calledOff]);

  const sent = [];
  pushHelper._resetDebounce();
  firebaseService.__setSenderForTests((message) => { sent.push(message); return 'ok'; });
  try {
    await pushHelper.sweepPushOutbox();
  } finally {
    firebaseService.__setSenderForTests(null);
    pushHelper._resetDebounce();
  }
  const told = sent.filter((m) => JSON.stringify(m).includes('flock_reconfirm')).map((m) => m.data && m.data.flockId);
  assert.deepStrictEqual(told, [String(live)], 'only the plan still ahead and still on was asked about');
  const left = await pool.query('SELECT id FROM push_outbox WHERE id = ANY($1::bigint[])', [rows]);
  assert.deepStrictEqual(left.rows, [], 'the refused row is dropped, not kept to be tried again');
});


const guestRowsNamed = async (flockId) => (await pool.query(
  'SELECT guest_token, name, status FROM guest_rsvps WHERE flock_id = $1 ORDER BY id', [flockId]
)).rows;

test('an answer sent again after its reply was lost lands on the row it made, not on "name taken"', async () => {
  const host = await mkUser('Host TwentyFive');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });
  const minted = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';

  // The first answer commits; its reply is what the connection dropped.
  const first = await sayAs(link, { name: 'Sam', status: 'in', guestToken: minted });
  assert.strictEqual(first.status, 201, JSON.stringify(first.body));
  assert.strictEqual(first.body.guestToken, minted, 'the row is keyed on the identity the page already holds');

  // The tap again: the same identity, so the same row.
  const again = await sayAs(link, { name: 'Sam', status: 'in', guestToken: minted });
  assert.strictEqual(again.status, 200, JSON.stringify(again.body));
  assert.strictEqual(again.body.guestToken, minted);
  // And a second try with a last initial renames it rather than adding a Sam.
  const initial = await sayAs(link, { name: 'Sam R', status: 'in', guestToken: minted });
  assert.strictEqual(initial.status, 200, JSON.stringify(initial.body));
  assert.deepStrictEqual(await guestRowsNamed(flockId), [{ guest_token: minted, name: 'Sam R', status: 'in' }],
    'one person, counted once');
});

test('a retry that waited behind the first answer is answered with the row the first one made', async () => {
  const host = await mkUser('Host TwentySix');
  const flockId = await mkFlock(host, { hoursFromNow: 24 });
  const link = await mkLinkRow(flockId, host, { revoked: false, expiresInDays: 10 });
  const minted = '1a2b3c4d-5e6f-4a0b-9c1d-2e3f4a5b6c7d';

  const holder = await pool.connect();
  let slow;
  let retry;
  try {
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtext('guest_rsvp:' || $1::text))", [String(flockId)]);
    slow = sayAs(link, { name: 'Sam', status: 'in', guestToken: minted });
    await waitForLockWaiters(1);
    retry = sayAs(link, { name: 'Sam', status: 'in', guestToken: minted });
    await waitForLockWaiters(2);
    await holder.query('COMMIT');
  } finally {
    holder.release();
  }
  const answers = await Promise.all([slow, retry]);
  assert.deepStrictEqual(answers.map((a) => a.status).sort(), [200, 201], JSON.stringify(answers.map((a) => a.body)));
  for (const a of answers) assert.strictEqual(a.body.guestToken, minted);
  assert.deepStrictEqual(await guestRowsNamed(flockId), [{ guest_token: minted, name: 'Sam', status: 'in' }]);
});

test('an identity another plan\'s row already holds is not borrowed: the new row gets its own', async () => {
  const host = await mkUser('Host TwentySeven');
  const elsewhere = await mkFlock(host, { hoursFromNow: 24 });
  const here = await mkFlock(host, { hoursFromNow: 24 });
  const theirs = await guestRow(elsewhere, 'Jo');
  const link = await mkLinkRow(here, host, { revoked: false, expiresInDays: 10 });

  const r = await sayAs(link, { name: 'Kit', status: 'in', guestToken: theirs.guest_token });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.notStrictEqual(r.body.guestToken, theirs.guest_token);
  assert.deepStrictEqual((await guestRowsNamed(elsewhere)).map((g) => g.name), ['Jo'], 'the other plan\'s row is untouched');
});
