'use strict';
// Run: node --test __tests__/webPlanStart.test.js (from backend/)
// A plan started on the website with no account, answered through the guest page, and kept
// later by an account. Against a real Postgres, because the limits and the claim are SQL.

const test = require('node:test');
const assert = require('node:assert');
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

const PG_PORT = pickEmbeddedPgPort('webPlanStart');
const DB_NAME = 'flock_web_plan_start';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
process.env.PGSSLMODE = 'disable';
process.env.JWT_SECRET = 'test-secret-for-web-plan-start';
process.env.NODE_ENV = 'test';
process.env.WEB_PLAN_START = 'on';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

let pg;
let pool;
let dataDir;
let server;
let base;
let guest;
let sweep;
let signUserToken;
let seq = 0;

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
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const inDays = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
const VENUE = { placeId: `ChIJ${'x'.repeat(23)}`, name: 'The Copper Finch', address: '12 Main St' };

// A request the route accepts, with any field replaced. `undefined` drops the field.
function start(over = {}) {
  const body = {
    name: 'Maya',
    title: 'Friday dinner',
    eventTime: inDays(3),
    venue: VENUE,
    guestToken: crypto.randomUUID(),
    ...over,
  };
  return call('POST', '/api/guest', { body });
}

async function started(over = {}) {
  const res = await start(over);
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const link = await pool.query('SELECT flock_id FROM flock_invite_links WHERE token = $1', [res.body.token]);
  return { ...res.body, flockId: link.rows[0].flock_id };
}

async function mkUser(name, { banned = false, verified = true, role = 'user' } = {}) {
  seq += 1;
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, is_banned, role)
     VALUES ($1, 'x', $2, $3, $4, $5) RETURNING *`,
    [`u${seq}-${Date.now()}@webplan.test`, name, verified, banned, role]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}

const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
const planRow = (flockId) => one('SELECT * FROM flocks WHERE id = $1', [flockId]);
const join = (user, linkToken, guestToken) => call('POST', `/api/guest/${linkToken}/join`, {
  token: user.token, body: guestToken ? { guestToken } : {},
});

// Web plans as the limits count them, from an address digest, `minutesAgo` old.
async function seedWebPlans(n, hash, minutesAgo) {
  await pool.query(
    `INSERT INTO flocks (name, event_time, web_ip_hash, created_at)
     SELECT 'Seeded', (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', $2,
            (NOW() AT TIME ZONE 'UTC') - make_interval(mins => $3::int)
       FROM generate_series(1, $1::int)`,
    [n, hash, minutesAgo]
  );
}

const clearWebPlans = () => pool.query('DELETE FROM flocks WHERE web_ip_hash IS NOT NULL');

// The digest this suite's own requests are counted under.
async function ownAddressHash() {
  const plan = await started();
  return (await planRow(plan.flockId)).web_ip_hash;
}

test.before(async () => {
  dataDir = path.join(os.tmpdir(), 'flock-web-plan-start-pg-' + Date.now());
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'webPlanStart', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);

  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);

  ({ signUserToken } = require('../middleware/auth'));
  sweep = require('../services/flockSweep');
  guest = require('../routes/guest');

  const app = express();
  app.use(express.json());
  app.use('/api/flocks', require('../routes/flocks'));
  app.use('/api/guest', guest.router);
  app.use('/api/admin', require('../routes/admin'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => (server ? server.close(r) : r()));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'webPlanStart');
});

test.beforeEach(async () => {
  process.env.WEB_PLAN_START = 'on';
  guest.newGuestLog.clear();
  guest.guestActionLog.clear();
  guest.joinLog.clear();
  await clearWebPlans();
});


test('with the switch off the route answers 404 and makes nothing', async () => {
  for (const value of [undefined, 'off', 'true', 'ON', '1']) {
    if (value === undefined) delete process.env.WEB_PLAN_START;
    else process.env.WEB_PLAN_START = value;
    const res = await start();
    assert.strictEqual(res.status, 404, `WEB_PLAN_START=${value}`);
    assert.deepStrictEqual(res.body, { error: 'Not found' });
    // Before the body is read: a body the validators would refuse gets the same answer.
    const bad = await call('POST', '/api/guest', { body: { title: ['x'] } });
    assert.strictEqual(bad.status, 404);
  }
  const made = await one('SELECT COUNT(*)::int AS n FROM flocks WHERE web_ip_hash IS NOT NULL');
  assert.strictEqual(made.n, 0);
});

test('a good request makes a plan with no creator, one host row and a live link', async () => {
  const guestToken = crypto.randomUUID();
  const res = await start({ guestToken });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.token, /^[A-Za-z0-9]{24}$/);
  // /w/, a path the iPhone app does not claim: the app cannot answer a plan no account has kept.
  assert.ok(res.body.url.endsWith(`/w/${res.body.token}`));
  assert.ok(!res.body.url.includes('/i/'));
  assert.strictEqual(res.body.guestToken, guestToken);
  assert.strictEqual(res.body.host, 'Maya');
  assert.strictEqual(res.body.unclaimed, true);
  assert.strictEqual(res.body.flock.name, 'Friday dinner');
  assert.strictEqual(res.body.flock.chosenVenue, VENUE.name);
  assert.strictEqual(res.body.flock.status, 'planning');
  assert.ok(res.body.flock.when);

  const link = await one(
    'SELECT flock_id, created_by, revoked, expires_at > NOW() + INTERVAL \'13 days\' AS live FROM flock_invite_links WHERE token = $1',
    [res.body.token]
  );
  assert.strictEqual(link.revoked, false);
  assert.strictEqual(link.live, true);
  assert.strictEqual(link.created_by, null);

  const plan = await planRow(link.flock_id);
  assert.strictEqual(plan.creator_id, null);
  assert.strictEqual(plan.venue_id, VENUE.placeId);
  assert.strictEqual(plan.venue_address, VENUE.address);
  assert.match(plan.web_ip_hash, /^[0-9a-f]{64}$/);

  const members = await one('SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1', [link.flock_id]);
  assert.strictEqual(members.n, 0);
  const rows = (await pool.query('SELECT * FROM guest_rsvps WHERE flock_id = $1', [link.flock_id])).rows;
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].is_host, true);
  assert.strictEqual(rows[0].status, 'in');
  assert.strictEqual(rows[0].name, 'Maya');
  assert.strictEqual(rows[0].guest_token, guestToken);
});

test('a plan needs no place, and the same request sent twice makes one plan', async () => {
  const guestToken = crypto.randomUUID();
  const first = await start({ guestToken, venue: undefined });
  assert.strictEqual(first.status, 201);
  assert.strictEqual(first.body.flock.chosenVenue, null);
  const again = await start({ guestToken, venue: undefined });
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.token, first.body.token);
  assert.strictEqual(again.body.url, first.body.url);
  assert.ok(again.body.url.endsWith(`/w/${first.body.token}`));
  const made = await one('SELECT COUNT(*)::int AS n FROM flocks WHERE web_ip_hash IS NOT NULL');
  assert.strictEqual(made.n, 1);
});

test('the guest page reads the host from the host row and says the plan is unclaimed', async () => {
  const plan = await started({ name: 'Maya Lopez' });
  const res = await call('GET', `/api/guest/${plan.token}`);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.host, 'Maya');
  assert.strictEqual(res.body.unclaimed, true);
  assert.strictEqual(res.body.flock.name, 'Friday dinner');
  assert.strictEqual(res.body.going, 1);
  assert.deepStrictEqual(res.body.people.map((p) => [p.name, p.rsvp, p.kind]), [['Maya', 'in', 'guest']]);
  assert.deepStrictEqual(res.body.people, [{ name: 'Maya', rsvp: 'in', kind: 'guest', reconfirmed: false, isHost: true }]);
});

test('the roster marks the host\'s row and no other, and nobody once an account has kept the plan', async () => {
  const FOUR = ['kind', 'name', 'reconfirmed', 'rsvp'];
  const plan = await started();
  const friend = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  assert.strictEqual(friend.status, 201, JSON.stringify(friend.body));

  const open = await call('GET', `/api/guest/${plan.token}`);
  const byName = Object.fromEntries(open.body.people.map((p) => [p.name, p]));
  assert.deepStrictEqual(Object.keys(byName).sort(), ['Maya', 'Riley']);
  assert.deepStrictEqual(Object.keys(byName.Maya).sort(), ['isHost', ...FOUR]);
  assert.strictEqual(byName.Maya.isHost, true);
  assert.deepStrictEqual(Object.keys(byName.Riley).sort(), FOUR);

  const keeper = await mkUser('Maya Lopez');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).status, 200);
  const kept = await call('GET', `/api/guest/${plan.token}`);
  assert.strictEqual(kept.body.unclaimed, false);
  assert.ok(kept.body.people.length >= 2);
  for (const p of kept.body.people) assert.deepStrictEqual(Object.keys(p).sort(), FOUR, p.name);

  // The app's own invite link for the kept plan is still an /i/ link.
  const link = await call('POST', `/api/flocks/${plan.flockId}/invite-link`, { token: keeper.token, body: {} });
  assert.ok(link.status >= 200 && link.status < 300, JSON.stringify(link.body));
  assert.ok(link.body.url.endsWith(`/i/${link.body.token}`));
});

test('a friend can answer and vote, and cannot take the host\'s name', async () => {
  const plan = await started();
  const rsvp = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  assert.strictEqual(rsvp.status, 201, JSON.stringify(rsvp.body));
  const vote = await call('POST', `/api/guest/${plan.token}/vote`, {
    body: { guestToken: rsvp.body.guestToken, venueName: VENUE.name },
  });
  assert.strictEqual(vote.status, 201, JSON.stringify(vote.body));
  assert.deepStrictEqual(vote.body.venues, [{ venue_name: VENUE.name, votes: 1 }]);

  const page = await call('GET', `/api/guest/${plan.token}`);
  assert.strictEqual(page.body.going, 2);

  // No budget on a web plan, and the budget door says so instead of failing.
  const budget = await call('POST', `/api/guest/${plan.token}/budget`, {
    body: { guestToken: rsvp.body.guestToken, amount: 20 },
  });
  assert.strictEqual(budget.status, 400);

  const taken = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'maya', status: 'in' } });
  assert.strictEqual(taken.status, 409);
  assert.strictEqual(taken.body.nameTaken, true);
  const host = await one('SELECT is_hidden, is_host FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
  assert.strictEqual(host.is_hidden, false);
  assert.strictEqual(host.is_host, true);
});

test('/me says isHost for the host token only', async () => {
  const plan = await started();
  const friend = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  const asHost = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: plan.guestToken } });
  assert.strictEqual(asHost.status, 200, JSON.stringify(asHost.body));
  assert.strictEqual(asHost.body.isHost, true);
  assert.strictEqual(asHost.body.name, 'Maya');
  const asFriend = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: friend.body.guestToken } });
  assert.strictEqual(asFriend.status, 200);
  assert.strictEqual(asFriend.body.isHost, false);
});

test('the title is screened: profanity, a link, a handle, a phone number, and 61 characters', async () => {
  const { CHAT_ALLOWED } = require('../utils/moderation');
  const refused = [
    [`${CHAT_ALLOWED[0]} dinner`, /community guidelines/],
    ['see www.example.com', /link/],
    ['Dinner https://example.com/x', /link/],
    ['deals at example.com', /link/],
    ['follow @some_handle', /handle/],
    ['call 555-123-4567', /phone/],
    ['d'.repeat(61), /too long/],
    ['', /Give the plan a name/],
    ['   ', /Give the plan a name/],
  ];
  for (const [title, words] of refused) {
    const res = await start({ title });
    assert.strictEqual(res.status, 400, `"${title}" should be refused`);
    assert.match(res.body.error, words, title);
  }
  for (const title of ['d'.repeat(60), 'Dinner / drinks @ 7', 'Xmas 12-25-2026', 'St. Patrick\'s at Joe\'s']) {
    const res = await start({ title });
    assert.strictEqual(res.status, 201, `"${title}" should pass: ${JSON.stringify(res.body)}`);
  }
  const made = await one('SELECT COUNT(*)::int AS n FROM flocks WHERE web_ip_hash IS NOT NULL');
  assert.strictEqual(made.n, 4);
});

test('the name, the place and the guest token are checked', async () => {
  const { CHAT_ALLOWED } = require('../utils/moderation');
  const cases = [
    [{ name: '' }, /who you are/],
    [{ name: 'd'.repeat(61) }, /who you are/],
    [{ name: CHAT_ALLOWED[0] }, /community guidelines/],
    [{ name: ['Maya'] }, /Invalid name/],
    [{ guestToken: undefined }, /guest token/],
    [{ guestToken: 'x'.repeat(24) }, /guest token/],
    [{ venue: 'The Copper Finch' }, /Invalid place/],
    [{ venue: { placeId: VENUE.placeId } }, /Invalid place/],
    [{ venue: { name: 'd'.repeat(256) } }, /too long/],
    [{ venue: { name: 'Finch', placeId: 'not a place id' } }, /place id/],
    [{ venue: { name: 'visit www.example.com' } }, /link/],
  ];
  for (const [over, words] of cases) {
    const res = await start(over);
    assert.strictEqual(res.status, 400, JSON.stringify(over));
    assert.match(res.body.error, words, JSON.stringify(over));
  }
});

test('a time is required, in the future, and at most 60 days ahead', async () => {
  const missing = await start({ eventTime: undefined });
  assert.strictEqual(missing.status, 400);
  assert.match(missing.body.error, /Pick a day and a time/);
  const garbled = await start({ eventTime: 'next friday' });
  assert.strictEqual(garbled.status, 400);
  const past = await start({ eventTime: inDays(-1) });
  assert.strictEqual(past.status, 400);
  assert.match(past.body.error, /has not passed/);
  const far = await start({ eventTime: inDays(61) });
  assert.strictEqual(far.status, 400);
  assert.match(far.body.error, /next 60 days/);
  const edge = await start({ eventTime: inDays(59) });
  assert.strictEqual(edge.status, 201);
});

test('five plans an hour from one address', async () => {
  const hash = await ownAddressHash();
  await seedWebPlans(4, hash, 10);
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, /5 plans .* last hour/);
  assert.ok(res.body.retryAfterSeconds > 0 && res.body.retryAfterSeconds <= 3600);
  assert.ok(res.body.resetsAt);
  assert.ok(Number(res.headers['retry-after']) > 0);
  // Another address is not held by this one's count.
  await pool.query('UPDATE flocks SET web_ip_hash = $1 WHERE web_ip_hash = $2', ['y'.repeat(64), hash]);
  assert.strictEqual((await start()).status, 201);
});

test('fifteen plans a day from one address', async () => {
  const hash = await ownAddressHash();
  await pool.query(
    "UPDATE flocks SET created_at = (NOW() AT TIME ZONE 'UTC') - INTERVAL '3 hours' WHERE web_ip_hash = $1", [hash]
  );
  await seedWebPlans(13, hash, 120);
  assert.strictEqual((await start()).status, 201, 'the fifteenth');
  await pool.query(
    "UPDATE flocks SET created_at = (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 hours' WHERE web_ip_hash = $1", [hash]
  );
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, /15 plans .* last day/);
  // A plan older than a day no longer counts.
  await pool.query(
    `UPDATE flocks SET created_at = (NOW() AT TIME ZONE 'UTC') - INTERVAL '25 hours'
      WHERE id = (SELECT MIN(id) FROM flocks WHERE web_ip_hash = $1)`, [hash]
  );
  assert.strictEqual((await start()).status, 201);
});

test('three hundred web plans a day in all', async () => {
  await pool.query(
    `INSERT INTO flocks (name, event_time, web_ip_hash, created_at)
     SELECT 'Seeded', (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', md5(g::text),
            (NOW() AT TIME ZONE 'UTC') - INTERVAL '5 hours'
       FROM generate_series(1, 300) g`
  );
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, /last day/);
  assert.ok(res.body.retryAfterSeconds > 18 * 3600);
  await pool.query('DELETE FROM flocks WHERE id = (SELECT MIN(id) FROM flocks WHERE web_ip_hash IS NOT NULL)');
  assert.strictEqual((await start()).status, 201);
});

test('the host keeps the plan: the account adopts it, the host row retires, the vote comes across', async () => {
  const plan = await started();
  const voted = await call('POST', `/api/guest/${plan.token}/vote`, {
    body: { guestToken: plan.guestToken, venueName: VENUE.name },
  });
  assert.strictEqual(voted.status, 201, JSON.stringify(voted.body));
  const friend = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });

  const maya = await mkUser('Someone Else Entirely');
  const before = await call('GET', '/api/flocks', { token: maya.token });
  assert.deepStrictEqual(before.body.flocks, [], 'an unclaimed plan is in nobody\'s list');

  const res = await join(maya, plan.token, plan.guestToken);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.joined, true);
  assert.strictEqual(res.body.claimed, true);
  assert.strictEqual(res.body.flockId, plan.flockId);

  assert.strictEqual((await planRow(plan.flockId)).creator_id, maya.id);
  // The row its members now read carries no digest of the address it was started from.
  assert.strictEqual((await planRow(plan.flockId)).web_ip_hash, 'kept');
  const member = await one('SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2', [plan.flockId, maya.id]);
  assert.strictEqual(member.status, 'accepted');
  const host = await one('SELECT is_hidden, retired_at FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
  assert.strictEqual(host.is_hidden, true);
  assert.ok(host.retired_at);
  const vote = await one('SELECT venue_name FROM venue_votes WHERE flock_id = $1 AND user_id = $2', [plan.flockId, maya.id]);
  assert.strictEqual(vote.venue_name, VENUE.name);
  const other = await one('SELECT is_hidden FROM guest_rsvps WHERE guest_token = $1', [friend.body.guestToken]);
  assert.strictEqual(other.is_hidden, false, 'the friend\'s answer stays');

  const after = await call('GET', '/api/flocks', { token: maya.token });
  assert.deepStrictEqual(after.body.flocks.map((f) => f.id), [plan.flockId]);
  assert.strictEqual(after.body.flocks[0].web_ip_hash, 'kept');
  assert.strictEqual(after.body.flocks[0].going_count, 2);

  const page = await call('GET', `/api/guest/${plan.token}`);
  assert.strictEqual(page.body.unclaimed, false);
  assert.strictEqual(page.body.host, 'Someone');
  assert.strictEqual(page.body.going, 2);
  const me = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: plan.guestToken } });
  assert.strictEqual(me.status, 403);
  assert.strictEqual(me.body.code, 'JOINED_IN_APP');
});

test('a second claim does not take the plan, and of two at once exactly one wins', async () => {
  const plan = await started();
  const first = await mkUser('First Keeper');
  const second = await mkUser('Second Keeper');
  assert.strictEqual((await join(first, plan.token, plan.guestToken)).body.claimed, true);
  const late = await join(second, plan.token, plan.guestToken);
  assert.strictEqual(late.status, 200, JSON.stringify(late.body));
  assert.strictEqual(late.body.joined, true);
  assert.strictEqual(late.body.claimed, undefined);
  assert.strictEqual((await planRow(plan.flockId)).creator_id, first.id);

  const raced = await started();
  const a = await mkUser('Racer Aye');
  const b = await mkUser('Racer Bee');
  const both = await Promise.all([join(a, raced.token, raced.guestToken), join(b, raced.token, raced.guestToken)]);
  assert.deepStrictEqual(both.map((r) => r.status), [200, 200]);
  assert.strictEqual(both.filter((r) => r.body.claimed === true).length, 1);
  const winner = both[0].body.claimed ? a : b;
  assert.strictEqual((await planRow(raced.flockId)).creator_id, winner.id);
  const members = await one(
    "SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status = 'accepted'", [raced.flockId]
  );
  assert.strictEqual(members.n, 2);
});

test('a signed-in person who is not the host gets 409 unclaimed', async () => {
  const plan = await started();
  const friend = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley Stone', status: 'in' } });
  const riley = await mkUser('Riley Stone');
  for (const guestToken of [null, friend.body.guestToken, crypto.randomUUID()]) {
    const res = await join(riley, plan.token, guestToken);
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'unclaimed');
    assert.ok(res.body.error);
  }
  assert.strictEqual((await planRow(plan.flockId)).creator_id, null);
  const members = await one('SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1', [plan.flockId]);
  assert.strictEqual(members.n, 0);
  const row = await one('SELECT is_hidden FROM guest_rsvps WHERE guest_token = $1', [friend.body.guestToken]);
  assert.strictEqual(row.is_hidden, false);
});

test('a banned account and an unconfirmed one cannot keep a plan', async () => {
  const plan = await started();
  const banned = await mkUser('Banned Person', { banned: true });
  const unconfirmed = await mkUser('Unconfirmed Person', { verified: false });
  assert.strictEqual((await join(banned, plan.token, plan.guestToken)).status, 403);
  assert.strictEqual((await join(unconfirmed, plan.token, plan.guestToken)).status, 403);
  assert.strictEqual((await call('POST', `/api/guest/${plan.token}/join`, { body: { guestToken: plan.guestToken } })).status, 401);
  assert.strictEqual((await planRow(plan.flockId)).creator_id, null);
  const host = await one('SELECT is_hidden FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
  assert.strictEqual(host.is_hidden, false);
});

test('a host row a moderator removed leaves the page up with no host name, and keeps nobody', async () => {
  const plan = await started();
  await one('UPDATE guest_rsvps SET is_hidden = TRUE WHERE guest_token = $1 RETURNING id', [plan.guestToken]);
  const page = await call('GET', `/api/guest/${plan.token}`);
  assert.strictEqual(page.status, 200, JSON.stringify(page.body));
  assert.strictEqual(page.body.host, '');
  assert.strictEqual(page.body.unclaimed, true);
  assert.deepStrictEqual(page.body.people, []);
  const me = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: plan.guestToken } });
  assert.strictEqual(me.status, 403);
  const maya = await mkUser('Maya Lopez');
  const res = await join(maya, plan.token, plan.guestToken);
  assert.strictEqual(res.status, 409, JSON.stringify(res.body));
  assert.strictEqual(res.body.code, 'unclaimed');
  assert.strictEqual((await planRow(plan.flockId)).creator_id, null);
});

test('the sweep deletes an old unclaimed plan and leaves a kept one and a fresh one', async () => {
  const old = await started();
  const kept = await started();
  const fresh = await started();
  const recent = await started();
  await call('POST', `/api/guest/${old.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  const keeper = await mkUser('Keeper Person');
  assert.strictEqual((await join(keeper, kept.token, kept.guestToken)).body.claimed, true);
  const age = (flockId, days) => pool.query(
    "UPDATE flocks SET event_time = (NOW() AT TIME ZONE 'UTC') - make_interval(days => $2::int) WHERE id = $1",
    [flockId, days]
  );
  await age(old.flockId, 31);
  await age(kept.flockId, 31);
  await age(recent.flockId, 29);

  await sweep.runFlockCompletionSweep();

  assert.strictEqual(await planRow(old.flockId), undefined);
  const left = await one(
    `SELECT (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1)::int AS guests,
            (SELECT COUNT(*) FROM flock_invite_links WHERE flock_id = $1)::int AS links`,
    [old.flockId]
  );
  assert.deepStrictEqual(left, { guests: 0, links: 0 });
  assert.strictEqual((await planRow(kept.flockId)).creator_id, keeper.id);
  assert.ok(await planRow(fresh.flockId));
  assert.strictEqual((await planRow(fresh.flockId)).status, 'planning');
  assert.ok(await planRow(recent.flockId), 'gone after 30 days, not before');
  assert.strictEqual((await call('GET', `/api/guest/${old.token}`)).status, 404);
});

test('an admin takes an unclaimed plan down, by link token or by id, with an audit row', async () => {
  const admin = await mkUser('Admin Person', { role: 'admin' });
  const person = await mkUser('Plain Person');
  const plan = await started();
  const url = `/api/admin/web-plans/${plan.token}/takedown`;

  assert.strictEqual((await call('POST', url, { token: person.token, body: {} })).status, 403);
  assert.strictEqual((await call('POST', url, { body: {} })).status, 401);
  assert.strictEqual((await planRow(plan.flockId)).status, 'planning');

  const res = await call('POST', url, { token: admin.token, body: { reason: 'spam' } });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.flockId, plan.flockId);
  assert.strictEqual((await planRow(plan.flockId)).status, 'cancelled');
  const link = await one('SELECT revoked FROM flock_invite_links WHERE token = $1', [plan.token]);
  assert.strictEqual(link.revoked, true);
  const audit = (await pool.query(
    "SELECT moderator_id, action, reason FROM moderation_actions WHERE content_type = 'web_plan' AND content_id = $1",
    [plan.flockId]
  )).rows;
  assert.deepStrictEqual(audit, [{ moderator_id: admin.id, action: 'content_hidden', reason: 'spam' }]);

  assert.strictEqual((await call('GET', `/api/guest/${plan.token}`)).status, 404);
  const rsvp = await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  assert.strictEqual(rsvp.status, 404);
  assert.strictEqual((await join(person, plan.token, plan.guestToken)).status, 404);

  const again = await call('POST', url, { token: admin.token, body: {} });
  assert.strictEqual(again.status, 409);
  assert.strictEqual(audit.length, 1);

  const byId = await started();
  const viaId = await call('POST', `/api/admin/web-plans/${byId.flockId}/takedown`, { token: admin.token, body: {} });
  assert.strictEqual(viaId.status, 200, JSON.stringify(viaId.body));
  assert.strictEqual((await planRow(byId.flockId)).status, 'cancelled');

  // A plan an account has kept, and a plan made in the app, are not this route's to take down.
  const keptPlan = await started();
  assert.strictEqual((await join(person, keptPlan.token, keptPlan.guestToken)).body.claimed, true);
  const kept = await call('POST', `/api/admin/web-plans/${keptPlan.token}/takedown`, { token: admin.token, body: {} });
  assert.strictEqual(kept.status, 409);
  assert.strictEqual((await planRow(keptPlan.flockId)).status, 'planning');
  const inApp = await one("INSERT INTO flocks (name, creator_id) VALUES ('App plan', $1) RETURNING id", [person.id]);
  const notWeb = await call('POST', `/api/admin/web-plans/${inApp.id}/takedown`, { token: admin.token, body: {} });
  assert.strictEqual(notWeb.status, 404);
  assert.strictEqual((await call('POST', '/api/admin/web-plans/nope/takedown', { token: admin.token, body: {} })).status, 404);
});

test('the venue feed and the admin totals leave an unclaimed plan out', async () => {
  const plan = await started();
  const { listIncomingFlocks } = require('../services/incomingFlocks');
  assert.deepStrictEqual(await listIncomingFlocks(VENUE.placeId), []);
  const admin = await mkUser('Counting Admin', { role: 'admin' });
  const before = await call('GET', '/api/admin/analytics', { token: admin.token });
  assert.strictEqual(before.status, 200, JSON.stringify(before.body));
  assert.deepStrictEqual(before.body.webPlans, { started: 1, kept: 0 });

  const keeper = await mkUser('Feed Keeper');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).body.claimed, true);
  assert.deepStrictEqual((await listIncomingFlocks(VENUE.placeId)).map((f) => f.id), [plan.flockId]);
  const after = await call('GET', '/api/admin/analytics', { token: admin.token });
  assert.deepStrictEqual(after.body.webPlans, { started: 1, kept: 1 });
  assert.strictEqual(after.body.totalFlocks, before.body.totalFlocks + 1);
});
