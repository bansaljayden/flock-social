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

// `from` is the address the platform's proxy would append for this caller.
function call(method, url, { token, body, from } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + url, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(from ? { 'x-forwarded-for': from } : {}),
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
function start(over = {}, from = undefined) {
  const body = {
    name: 'Maya',
    title: 'Friday dinner',
    eventTime: inDays(3),
    venue: VENUE,
    guestToken: crypto.randomUUID(),
    ...over,
  };
  return call('POST', '/api/guest', { body, from });
}

async function started(over = {}, from = undefined) {
  const res = await start(over, from);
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

// Starts as the limits count them, under an address digest, `minutesAgo` old.
async function seedStarts(n, hash, minutesAgo) {
  await pool.query(
    `INSERT INTO web_plan_starts (address_hash, created_at)
     SELECT $2, NOW() - make_interval(mins => $3::int) FROM generate_series(1, $1::int)`,
    [n, hash, minutesAgo]
  );
}

async function clearWebPlans() {
  await pool.query('DELETE FROM flocks WHERE web_ip_hash IS NOT NULL');
  await pool.query('DELETE FROM web_plan_starts WHERE true');
}

const countedStarts = async () => (await one('SELECT COUNT(*)::int AS n FROM web_plan_starts')).n;
// How many starts each address digest holds, smallest first.
const startsByAddress = async () => (await pool.query(
  'SELECT COUNT(*)::int AS n FROM web_plan_starts GROUP BY address_hash ORDER BY n'
)).rows.map((r) => r.n);

// The digest this suite's own requests are counted under.
async function ownAddressHash() {
  await started();
  return (await one('SELECT address_hash FROM web_plan_starts ORDER BY id DESC LIMIT 1')).address_hash;
}

async function waitFor(check, what) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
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
  // As server.js sets it: one forwarding hop is trusted, the one the platform appends.
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/flocks', require('../routes/flocks'));
  app.use('/api/guest', guest.router);
  app.use('/api/flocks', require('../routes/venues'));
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
  // The address is counted in its own table, and nothing made from it is on the row members read.
  assert.strictEqual(plan.web_ip_hash, 'web');
  const counted = (await pool.query('SELECT address_hash FROM web_plan_starts')).rows;
  assert.strictEqual(counted.length, 1);
  assert.match(counted[0].address_hash, /^[0-9a-f]{64}$/);
  assert.ok(!Object.values(plan).includes(counted[0].address_hash));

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
  assert.strictEqual(await countedStarts(), 1, 'the resend is not counted as a second start');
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
  // Their own name in another case is still theirs; the host's is not.
  const rename = (name) => call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name, status: 'in', guestToken: rsvp.body.guestToken } });
  assert.strictEqual((await rename('riley ')).status, 200);
  assert.strictEqual((await rename('MAYA')).status, 409);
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
    ['tickets at example.ai', /link/],
    ['example.club night', /link/],
    ['Dinner example[.]com', /link/],
    ['Dinner example\u200B.com', /link/],
    ['Dinner \u202Emoc.elpmaxe', /link/],
    ['d'.repeat(61), /too long/],
    ['', /Give the plan a name/],
    ['   ', /Give the plan a name/],
  ];
  for (const [title, words] of refused) {
    const res = await start({ title });
    assert.strictEqual(res.status, 400, `"${title}" should be refused`);
    assert.match(res.body.error, words, title);
  }
  const passing = [
    'd'.repeat(60), 'Dinner / drinks @ 7', 'Xmas 12-25-2026', 'St. Patrick\'s at Joe\'s',
    'Dinner 12.24 at 7.30', 'Brunch at 10 a.m. sharp', 'Dr. Lee turns 40', 'Wait... dinner',
  ];
  for (const [i, title] of passing.entries()) {
    const res = await start({ title }, `198.51.100.${i + 1}`);
    assert.strictEqual(res.status, 201, `"${title}" should pass: ${JSON.stringify(res.body)}`);
  }
  const made = await one('SELECT COUNT(*)::int AS n FROM flocks WHERE web_ip_hash IS NOT NULL');
  assert.strictEqual(made.n, passing.length);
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

const tooManyThisHour = () => new RegExp(`^${guest.WEB_PLANS_PER_ADDRESS_PER_HOUR} plans .* last hour`);

test('a limit of plans an hour from one address', async () => {
  const hash = await ownAddressHash();
  await seedStarts(guest.WEB_PLANS_PER_ADDRESS_PER_HOUR - 1, hash, 10);
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, tooManyThisHour());
  assert.ok(res.body.retryAfterSeconds > 0 && res.body.retryAfterSeconds <= 3600);
  assert.ok(res.body.resetsAt);
  assert.ok(Number(res.headers['retry-after']) > 0);
  // A plan that is deleted or taken down gives nothing back.
  await pool.query('DELETE FROM flocks WHERE web_ip_hash IS NOT NULL');
  assert.strictEqual((await start()).status, 429);
  // Another address is not held by this one's count.
  await pool.query('UPDATE web_plan_starts SET address_hash = $1 WHERE address_hash = $2', ['y'.repeat(64), hash]);
  assert.strictEqual((await start()).status, 201);
});

test('a limit of plans a day from one address', async () => {
  const hash = await ownAddressHash();
  await pool.query("UPDATE web_plan_starts SET created_at = NOW() - INTERVAL '3 hours' WHERE address_hash = $1", [hash]);
  await seedStarts(guest.WEB_PLANS_PER_ADDRESS_PER_DAY - 2, hash, 120);
  assert.strictEqual((await start()).status, 201, 'the last one');
  await pool.query("UPDATE web_plan_starts SET created_at = NOW() - INTERVAL '2 hours' WHERE address_hash = $1", [hash]);
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, new RegExp(`^${guest.WEB_PLANS_PER_ADDRESS_PER_DAY} plans .* last day`));
  // A start older than a day no longer counts.
  await pool.query(
    `UPDATE web_plan_starts SET created_at = NOW() - INTERVAL '25 hours'
      WHERE id = (SELECT MIN(id) FROM web_plan_starts WHERE address_hash = $1)`, [hash]
  );
  assert.strictEqual((await start()).status, 201);
});

test('a limit of web plans a day in all', async () => {
  await pool.query(
    `INSERT INTO web_plan_starts (address_hash, created_at)
     SELECT md5(g::text), NOW() - INTERVAL '5 hours' FROM generate_series(1, $1::int) g`,
    [guest.WEB_PLANS_PER_DAY]
  );
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, /last day/);
  assert.ok(res.body.retryAfterSeconds > 18 * 3600);
  await pool.query('DELETE FROM web_plan_starts WHERE id = (SELECT MIN(id) FROM web_plan_starts)');
  assert.strictEqual((await start()).status, 201);
});

test('an address is counted whole for IPv4 and by its /64 for IPv6', () => {
  const bucket = guest.webAddressBucket;
  assert.strictEqual(bucket('203.0.113.9'), '203.0.113.9');
  assert.notStrictEqual(bucket('203.0.113.9'), bucket('203.0.113.10'));
  // IPv4 carried inside IPv6, dotted or in hex, is the IPv4 address.
  assert.strictEqual(bucket('::ffff:203.0.113.9'), '203.0.113.9');
  assert.strictEqual(bucket('::FFFF:cb00:7109'), '203.0.113.9');
  assert.strictEqual(bucket('0:0:0:0:0:ffff:203.0.113.9'), '203.0.113.9');
  const full = bucket('2001:0db8:0012:0034:aaaa:bbbb:cccc:dddd');
  assert.strictEqual(full, '2001:db8:12:34::/64');
  for (const same of ['2001:db8:12:34::1', '2001:DB8:12:34:ffff:ffff:ffff:ffff', '2001:db8:12:34::', '2001:db8:12:34:0:0:0:5%eth0']) {
    assert.strictEqual(bucket(same), full, same);
  }
  assert.strictEqual(bucket('2001:db8::1'), '2001:db8:0:0::/64');
  assert.strictEqual(bucket('::1'), '0:0:0:0::/64');
  assert.notStrictEqual(bucket('2001:db8:12:35::1'), full);
  for (const garbage of ['', '   ', 'unknown', 'not an address', '1.2.3', '1.2.3.4.5', '999.1.1.1', ':::', '12345::', '2001:db8', undefined, null, 7, {}, ['1.2.3.4']]) {
    assert.strictEqual(bucket(garbage), 'unknown', JSON.stringify(garbage));
  }
});

test('each address has its own count, and an address the caller wrote in front of the real one does not move it', async () => {
  const A = '203.0.113.9';
  const B = '203.0.113.10';
  const most = guest.WEB_PLANS_PER_ADDRESS_PER_HOUR;
  for (let i = 0; i < most; i++) assert.strictEqual((await start({}, A)).status, 201);
  assert.strictEqual((await start({}, A)).status, 429);
  // The proxy appends the address it saw; everything before that is the caller's own text.
  for (const forged of [`198.51.100.7, ${A}`, `${B}, ${A}`, `2001:db8::1, 10.0.0.1, ${A}`, `::ffff:${A}`]) {
    const res = await start({}, forged);
    assert.strictEqual(res.status, 429, forged);
    assert.match(res.body.error, tooManyThisHour());
  }
  assert.strictEqual((await start({}, B)).status, 201);
  assert.strictEqual((await start({}, `${A}, ${B}`)).status, 201, 'counted under the last address');
  assert.deepStrictEqual(await startsByAddress(), [2, most]);
});

test('IPv6 callers in one /64 share a count, and the next /64 has its own', async () => {
  const block = '2001:db8:12:34';
  const most = guest.WEB_PLANS_PER_ADDRESS_PER_HOUR;
  for (let i = 0; i < most; i++) {
    assert.strictEqual((await start({}, `${block}::${(i + 1).toString(16)}`)).status, 201);
  }
  assert.strictEqual((await start({}, `${block}:aaaa:bbbb:cccc:dddd`)).status, 429);
  assert.strictEqual((await start({}, '2001:db8:12:35::1')).status, 201);
  assert.deepStrictEqual(await startsByAddress(), [1, most]);
});

test('keeping each plan does not give the address its count back', async () => {
  const keeper = await mkUser('Serial Keeper');
  for (let i = 0; i < guest.WEB_PLANS_PER_ADDRESS_PER_HOUR; i++) {
    const plan = await started();
    const res = await join(keeper, plan.token, plan.guestToken);
    assert.strictEqual(res.body.claimed, true, JSON.stringify(res.body));
    assert.strictEqual((await planRow(plan.flockId)).web_ip_hash, 'kept');
  }
  const res = await start();
  assert.strictEqual(res.status, 429, JSON.stringify(res.body));
  assert.match(res.body.error, tooManyThisHour());
  assert.strictEqual(await countedStarts(), guest.WEB_PLANS_PER_ADDRESS_PER_HOUR);
  const open = await one("SELECT COUNT(*)::int AS n FROM flocks WHERE web_ip_hash = 'web'");
  assert.strictEqual(open.n, 0);
});

test('a place and a host name cannot carry a way to reach somebody', async () => {
  const { PROVIDER_ALLOWED, VENUE_REJECTED_MESSAGE } = require('../utils/moderation');
  const cases = [
    [{ name: '@maya_l' }, /A name cannot have a link, a handle or a phone number/],
    [{ name: 'Maya 555-123-4567' }, /A name cannot/],
    [{ name: 'Maya (555) 123 4567' }, /A name cannot/],
    [{ name: 'maya.club' }, /A name cannot/],
    [{ name: 'Maya @\u200Bmaya_l' }, /A name cannot/],
    [{ venue: { name: 'Text 555 123 4567' } }, /A place cannot have a link, a handle or a phone number/],
    [{ venue: { name: 'ask @finch_bar' } }, /A place cannot/],
    [{ venue: { ...VENUE, name: 'finch.club' } }, /A place cannot/],
    [{ venue: { ...VENUE, name: 'finch[.]com' } }, /A place cannot/],
    [{ venue: { ...VENUE, name: 'finch\u200B.dev' } }, /A place cannot/],
    [{ venue: { ...VENUE, address: 'DM @finch_bar' } }, /A place cannot/],
    [{ venue: { ...VENUE, address: 'call (555) 123-4567' } }, /A place cannot/],
    [{ venue: { ...VENUE, address: '12 Main St, finch.dev' } }, /A place cannot/],
    [{ venue: { ...VENUE, address: '12 Main St, PA 18015-3027 555-123-4567' } }, /A place cannot/],
    [{ venue: { name: 'Finch, 12 Main St, PA 18015-3027 555-123-4567' } }, /A place cannot/],
    [{ venue: { ...VENUE, name: 'd'.repeat(guest.WEB_PLAN_PLACE_MAX + 1) } }, /80 characters max/],
  ];
  for (const [over, words] of cases) {
    const res = await start(over);
    assert.strictEqual(res.status, 400, JSON.stringify(over));
    assert.match(res.body.error, words, JSON.stringify(over));
  }
  // A word the map provider's list lets through is refused here, with a place id or without one:
  // the id is whatever the caller sent.
  const word = PROVIDER_ALLOWED[0];
  for (const venue of [
    { ...VENUE, name: `${word} tavern` },
    { name: `${word} tavern` },
    { ...VENUE, address: `12 ${word} Rd` },
  ]) {
    const res = await start({ venue });
    assert.strictEqual(res.status, 400, JSON.stringify(venue));
    assert.strictEqual(res.body.error, VENUE_REJECTED_MESSAGE);
  }
  assert.strictEqual(await countedStarts(), 0);

  const passing = [
    { venue: { ...VENUE, name: 'd'.repeat(guest.WEB_PLAN_PLACE_MAX) } },
    { venue: { ...VENUE, name: 'St. Mark\'s Bar No. 7', address: '12 N. Main St, Bethlehem, PA 18015-3027' } },
    { venue: { name: 'The Copper Finch, 12 Main St, Bethlehem, PA 18015-3027' } },
    { name: 'J.R.' },
    { name: 'Maya L.' },
  ];
  for (const [i, over] of passing.entries()) {
    const res = await start(over, `198.51.100.${i + 1}`);
    assert.strictEqual(res.status, 201, `${JSON.stringify(over)}: ${JSON.stringify(res.body)}`);
  }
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
  const host = await one('SELECT is_hidden, retired_at, retired_user_id FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
  assert.strictEqual(host.is_hidden, true);
  assert.ok(host.retired_at);
  assert.strictEqual(host.retired_user_id, maya.id);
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

test('the write that hands a plan over checks the account itself, past the route\'s own gates', async () => {
  const plan = await started();
  const keeper = await mkUser('Late Unconfirmed');
  const holder = await pool.connect();
  let pending;
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [plan.flockId]);
    // The account is confirmed while the route's gates read it; the request then waits on the
    // plan's row, and the account stops being confirmed before the claim is written.
    pending = join(keeper, plan.token, plan.guestToken);
    await waitFor(async () => (await one(
      `SELECT COUNT(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`
    )).n > 0, 'the join to reach the plan\'s row');
    await holder.query('UPDATE users SET email_verified = FALSE WHERE id = $1', [keeper.id]);
    await holder.query('COMMIT');
  } catch (err) {
    await holder.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    holder.release();
  }
  const res = await pending;
  assert.strictEqual(res.status, 409, JSON.stringify(res.body));
  assert.strictEqual(res.body.code, 'unclaimed');
  const row = await planRow(plan.flockId);
  assert.strictEqual(row.creator_id, null);
  assert.strictEqual(row.web_ip_hash, 'web');
  const members = await one('SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1', [plan.flockId]);
  assert.strictEqual(members.n, 0);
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

test('the sweep drops counted starts once they are 48 hours old', async () => {
  const hash = 'a'.repeat(64);
  await seedStarts(2, hash, 49 * 60);
  await seedStarts(3, hash, 47 * 60);
  await sweep.runFlockCompletionSweep();
  assert.strictEqual(await countedStarts(), 3);
  assert.strictEqual(sweep.WEB_PLAN_START_KEEP_HOURS, 48);
});

test('an admin lists the plans nobody has kept, newest first, with no address on them', async () => {
  const admin = await mkUser('Listing Admin', { role: 'admin' });
  const person = await mkUser('Plain Person');
  const first = await started({ name: 'Maya Lopez', title: 'First plan' });
  await call('POST', `/api/guest/${first.token}/rsvp`, { body: { name: 'Riley', status: 'in' } });
  const second = await started({ title: 'Second plan', venue: undefined });
  const keptPlan = await started({ title: 'Kept plan' });
  assert.strictEqual((await join(person, keptPlan.token, keptPlan.guestToken)).body.claimed, true);
  const down = await started({ title: 'Taken down' });
  const taken = await call('POST', `/api/admin/web-plans/${down.token}/takedown`, { token: admin.token, body: {} });
  assert.strictEqual(taken.status, 200, JSON.stringify(taken.body));
  await one("INSERT INTO flocks (name, creator_id) VALUES ('App plan', $1) RETURNING id", [person.id]);

  assert.strictEqual((await call('GET', '/api/admin/web-plans', { token: person.token })).status, 403);
  assert.strictEqual((await call('GET', '/api/admin/web-plans')).status, 401);

  const res = await call('GET', '/api/admin/web-plans', { token: admin.token });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(res.body.plans.map((p) => p.title), ['Taken down', 'Second plan', 'First plan']);
  const [gone, two, one1] = res.body.plans;
  assert.deepStrictEqual(Object.keys(one1).sort(), [
    'createdAt', 'eventTime', 'guestCount', 'hostName', 'id', 'link', 'placeName', 'status', 'title',
  ]);
  assert.strictEqual(one1.id, first.flockId);
  assert.strictEqual(one1.hostName, 'Maya Lopez');
  assert.strictEqual(one1.placeName, VENUE.name);
  assert.strictEqual(one1.guestCount, 2);
  assert.strictEqual(one1.status, 'planning');
  assert.strictEqual(one1.link, `/w/${first.token}`);
  assert.ok(!Number.isNaN(Date.parse(one1.eventTime)));
  assert.ok(!Number.isNaN(Date.parse(one1.createdAt)));
  assert.strictEqual(two.id, second.flockId);
  assert.strictEqual(two.placeName, null);
  assert.strictEqual(two.guestCount, 1);
  assert.strictEqual(gone.status, 'cancelled');
  assert.strictEqual(gone.link, null);

  const digests = (await pool.query('SELECT DISTINCT address_hash FROM web_plan_starts')).rows;
  assert.ok(digests.length > 0);
  const sent = JSON.stringify(res.body);
  for (const d of digests) assert.ok(!sent.includes(d.address_hash));
  assert.ok(!/127\.0\.0\.1|address|hash/i.test(sent));

  await pool.query(
    `INSERT INTO flocks (name, event_time, web_ip_hash)
     SELECT 'Seeded ' || g, (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', 'web' FROM generate_series(1, 105) g`
  );
  const full = await call('GET', '/api/admin/web-plans', { token: admin.token });
  assert.strictEqual(full.body.plans.length, 100);
  const ids = full.body.plans.map((p) => p.id);
  assert.deepStrictEqual(ids, [...ids].sort((a, b) => b - a));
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

const seenAt = async (placeId) => (await require('../services/incomingFlocks').listIncomingFlocks(placeId))
  .map((f) => [f.id, f.status, Number(f.member_count) + f.guest_count]);

test('a venue sees a plan with it in the vote, whether or not an account has kept it', async () => {
  const other = { name: 'Kome', placeId: 'ChIJkomeForTheVote001' };
  const plan = await started({ eventTime: inDays(2), otherPlaces: [other] });
  await guestIn(plan, 'Theo');
  for (const place of [VENUE, other]) assert.deepStrictEqual(await seenAt(place.placeId), [[plan.flockId, 'planning', 2]]);
  assert.deepStrictEqual(await seenAt('ChIJnobodyVotesHere01'), []);

  const keeper = await mkUser('Vote Keeper');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).body.claimed, true);
  assert.strictEqual((await seenAt(other.placeId)).length, 1);

  // Locked in at one of them, it is coming there and nowhere else.
  await pool.query("UPDATE flocks SET status = 'confirmed', venue_name = $2, venue_id = $3 WHERE id = $1", [plan.flockId, other.name, other.placeId]);
  assert.deepStrictEqual((await seenAt(other.placeId)).map(([, status]) => status), ['confirmed']);
  assert.deepStrictEqual(await seenAt(VENUE.placeId), []);
  await pool.query("UPDATE flocks SET status = 'cancelled' WHERE id = $1", [plan.flockId]);
  assert.deepStrictEqual(await seenAt(other.placeId), []);
});

test('a place typed the way the lists on the website name it brings its place id', async () => {
  const { listedPlaces } = require('../services/listedNights');
  const [first, second] = listedPlaces().filter((p) => !p.town.includes(','));
  const asListed = ({ name, town }) => ({ name: `${name}, ${town}, PA` });
  const plan = await started({ venue: asListed(first), eventTime: inDays(2) });
  assert.strictEqual((await planRow(plan.flockId)).venue_id, first.id);
  assert.strictEqual((await seenAt(first.id)).length, 1);

  const two = await started({ venue: asListed(first), otherPlaces: [asListed(second), { name: `${second.name} on Main` }] });
  assert.deepStrictEqual((await stored(two.flockId)).map((o) => o.venue_id), [first.id, second.id, null]);
});

test('the admin totals leave an unclaimed plan out', async () => {
  const plan = await started();
  const admin = await mkUser('Counting Admin', { role: 'admin' });
  const before = await call('GET', '/api/admin/analytics', { token: admin.token });
  assert.strictEqual(before.status, 200, JSON.stringify(before.body));
  assert.deepStrictEqual(before.body.webPlans, { started: 1, kept: 0 });

  const keeper = await mkUser('Feed Keeper');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).body.claimed, true);
  const after = await call('GET', '/api/admin/analytics', { token: admin.token });
  assert.deepStrictEqual(after.body.webPlans, { started: 1, kept: 1 });
  assert.strictEqual(after.body.totalFlocks, before.body.totalFlocks + 1);
});

// Several places for the vote (flock_venue_options.added_by_guest, migration 147).
const KOME = { name: 'Kome' };
const BOLETE = { name: 'Bolete' };
const TULUM = { name: 'Tulum' };
const pageVenues = async (plan) => (await call('GET', `/api/guest/${plan.token}`)).body.venues;
const names = (rows) => rows.map((v) => v.venue_name);
const stored = async (flockId) => (await pool.query(
  'SELECT venue_name, venue_id, added_by, added_by_guest FROM flock_venue_options WHERE flock_id = $1 ORDER BY created_at, id',
  [flockId]
)).rows;
const guestIn = async (plan, name) => (
  await call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name, status: 'in' } })
).body.guestToken;
const guestVote = (plan, guestToken, venueName) => call('POST', `/api/guest/${plan.token}/vote`, {
  body: { guestToken, venueName },
});
const nothingMade = async () => {
  const left = await one(`SELECT (SELECT COUNT(*) FROM flocks WHERE web_ip_hash IS NOT NULL)::int AS plans,
                                 (SELECT COUNT(*) FROM flock_venue_options)::int AS places`);
  assert.deepStrictEqual(left, { plans: 0, places: 0 });
  assert.strictEqual(await countedStarts(), 0);
};

test('one place is where the plan goes, sent with an empty list of others or none', async () => {
  for (const over of [{}, { otherPlaces: [] }, { otherPlaces: null }, { venue: undefined, otherPlaces: [VENUE] }]) {
    const plan = await started(over);
    assert.strictEqual(plan.flock.chosenVenue, VENUE.name);
    const row = await planRow(plan.flockId);
    assert.strictEqual(row.venue_id, VENUE.placeId);
    assert.deepStrictEqual(await stored(plan.flockId), []);
    assert.strictEqual((await call('GET', `/api/guest/${plan.token}`)).body.flock.chosenVenue, VENUE.name);
  }
});

test('two places and four go to the vote in the order typed, and none is picked', async () => {
  for (const otherPlaces of [[KOME], [KOME, BOLETE, TULUM]]) {
    const plan = await started({ otherPlaces });
    assert.strictEqual(plan.flock.chosenVenue, null);
    const row = await planRow(plan.flockId);
    assert.deepStrictEqual([row.venue_name, row.venue_id, row.venue_address], [null, null, null]);
    const host = await one('SELECT id FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
    assert.deepStrictEqual(await stored(plan.flockId), [VENUE, ...otherPlaces].map((p) => ({
      venue_name: p.name, venue_id: p.placeId || null, added_by: null, added_by_guest: host.id,
    })));
    const page = await call('GET', `/api/guest/${plan.token}`);
    assert.strictEqual(page.body.flock.chosenVenue, null);
    assert.deepStrictEqual(page.body.venues, [VENUE, ...otherPlaces].map((p) => ({ venue_name: p.name, votes: 0 })));
  }
  // The id stays with its own place wherever that place was typed.
  const later = await started({ venue: KOME, otherPlaces: [{ name: VENUE.name, placeId: VENUE.placeId }] });
  assert.deepStrictEqual((await stored(later.flockId)).map((o) => [o.venue_name, o.venue_id]),
    [['Kome', null], [VENUE.name, VENUE.placeId]]);
});

test('five places are refused, and so is a list that is not one of places', async () => {
  const five = await start({ otherPlaces: [KOME, BOLETE, TULUM, { name: 'The Bookstore' }] });
  assert.strictEqual(five.status, 400);
  assert.strictEqual(five.body.error, 'A plan can start with up to 4 places');
  // Counted before repeats are dropped.
  assert.strictEqual((await start({ otherPlaces: [KOME, KOME, KOME, KOME] })).status, 400);
  assert.strictEqual((await start({ venue: undefined, otherPlaces: [KOME, BOLETE, TULUM, VENUE, { name: 'x' }] })).status, 400);
  for (const otherPlaces of ['Kome', { name: 'Kome' }, 7, ['Kome'], [null], [{}], [{ name: '' }], [{ name: ['Kome'] }], [[KOME]],
    [{ name: 'Kome', placeId: 'not a place' }], [{ name: 'Kome', placeId: { a: 1 } }]]) {
    const res = await start({ otherPlaces });
    assert.strictEqual(res.status, 400, JSON.stringify(otherPlaces));
  }
  await nothingMade();
});

test('a place given twice, whatever its case and spacing, is one place', async () => {
  const three = await started({ venue: KOME, otherPlaces: [{ name: ' kome ' }, BOLETE, { name: 'BOLETE' }] });
  assert.deepStrictEqual(names(await stored(three.flockId)), ['Kome', 'Bolete']);

  const same = await started({
    venue: { name: 'the copper  finch' },
    otherPlaces: [{ name: VENUE.name, placeId: VENUE.placeId }],
  });
  assert.strictEqual(same.flock.chosenVenue, 'the copper  finch');
  assert.strictEqual((await planRow(same.flockId)).venue_id, VENUE.placeId, 'the id came with one of the two');
  assert.deepStrictEqual(await stored(same.flockId), []);
});

test('every other place takes the checks the first one takes, and a refusal writes nothing', async () => {
  const { PROVIDER_ALLOWED, VENUE_REJECTED_MESSAGE } = require('../utils/moderation');
  const cases = [
    [{ name: `${PROVIDER_ALLOWED[0]} tavern` }, VENUE_REJECTED_MESSAGE],
    [{ name: `${PROVIDER_ALLOWED[0]} tavern`, placeId: VENUE.placeId }, VENUE_REJECTED_MESSAGE],
    [{ name: 'Text 555 123 4567' }, 'A place cannot have a link, a handle or a phone number in it'],
    [{ name: 'finch.club' }, 'A place cannot have a link, a handle or a phone number in it'],
    [{ name: 'ask @finch_bar' }, 'A place cannot have a link, a handle or a phone number in it'],
    [{ name: 'd'.repeat(guest.WEB_PLAN_PLACE_MAX + 1) }, 'Place name is too long (80 characters max)'],
  ];
  for (const [bad, words] of cases) {
    const res = await start({ otherPlaces: [KOME, bad] });
    assert.strictEqual(res.status, 400, JSON.stringify(bad));
    assert.strictEqual(res.body.error, words);
  }
  await nothingMade();
  const zip = await started({ otherPlaces: [{ name: '<b>Finch</b>, 12 Main St, Bethlehem, PA 18015-3027' }] });
  assert.deepStrictEqual(names(await stored(zip.flockId)), [VENUE.name, 'Finch, 12 Main St, Bethlehem, PA 18015-3027']);
});

test('a place as our own pages write it is never refused, and Hell\'s Kitchen is a part of town', async () => {
  let n = 0;
  for (const file of ['tonight', 'newYearsEve', 'thingsToDo']) {
    for (const { state, places } of require(`../../frontend/src/website/${file}.json`).areas) {
      for (const { n: name, t: town } of places) {
        // As whereOf writes it (frontend/src/website/tonightList.js).
        const where = `${name}, ${town}${/, [A-Z]{2}$/.test(town) ? '' : `, ${state}`}`;
        assert.strictEqual(guest.placeProblem(where), null, where);
        assert.ok(where.length <= guest.WEB_PLAN_PLACE_MAX, where);
        n += 1;
      }
    }
  }
  assert.ok(n > 1000, `${n} places`);
  for (const typed of ["Rudy's, Hell's Kitchen", 'Rudy\u2019s, hell\u2019s kitchen', 'Rudys Hells Kitchen']) assert.strictEqual(guest.placeProblem(typed), null);
  for (const typed of ['the hell bar', 'finch.club', 'escape.exe']) assert.ok(guest.placeProblem(typed), typed);

  const plan = await started({ venue: { name: "Dutch Fred's, Hell's Kitchen, NY" }, otherPlaces: [{ name: "Cock 'n Bull, Lahaska, PA" }] });
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { place: 'escape.exe, Bethlehem, PA' })).status, 201);
  assert.strictEqual((await change(plan, { newPlace: "Rudy's, Hell's Kitchen" })).status, 200);
});

test('a resend answers with the plan already made and puts nothing up twice', async () => {
  const guestToken = crypto.randomUUID();
  const body = { guestToken, eventTime: inDays(3), otherPlaces: [KOME] };
  const [a, b] = await Promise.all([start(body), start(body)]);
  assert.deepStrictEqual([a.status, b.status].sort(), [200, 201]);
  const again = await start(body);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.token, a.body.token);
  assert.strictEqual(again.body.flock.chosenVenue, null);
  const { flock_id: flockId } = await one('SELECT flock_id FROM flock_invite_links WHERE token = $1', [a.body.token]);
  assert.deepStrictEqual(names(await stored(flockId)), [VENUE.name, 'Kome']);
  assert.strictEqual((await one('SELECT COUNT(*)::int AS n FROM flock_venue_options')).n, 2);
});

test('guests vote on the places, and every place stays when the plan is kept', async () => {
  const plan = await started({ otherPlaces: [KOME, BOLETE] });
  const riley = await guestIn(plan, 'Riley');
  assert.strictEqual((await guestVote(plan, riley, 'Nowhere')).status, 400);
  const voted = await guestVote(plan, riley, 'Kome');
  assert.strictEqual(voted.status, 201, JSON.stringify(voted.body));
  const expected = [
    { venue_name: 'Kome', votes: 1 }, { venue_name: VENUE.name, votes: 0 }, { venue_name: 'Bolete', votes: 0 },
  ];
  assert.deepStrictEqual(voted.body.venues, expected);

  const maya = await mkUser('Maya Lopez');
  assert.strictEqual((await join(maya, plan.token, plan.guestToken)).body.claimed, true);
  assert.deepStrictEqual(await stored(plan.flockId), [VENUE, KOME, BOLETE].map((p) => ({
    venue_name: p.name, venue_id: p.placeId || null, added_by: maya.id, added_by_guest: null,
  })));
  assert.deepStrictEqual(await pageVenues(plan), expected);
  const members = await call('GET', `/api/flocks/${plan.flockId}/votes`, { token: maya.token });
  assert.deepStrictEqual(members.body.votes.map((v) => [v.venue_name, v.venue_id, Number(v.vote_count)]),
    [['Kome', null, 1], [VENUE.name, VENUE.placeId, 0], ['Bolete', null, 0]]);

  await pool.query('DELETE FROM users WHERE id = $1', [maya.id]);
  assert.deepStrictEqual(await stored(plan.flockId), [], 'they go with the account');
});

test('the one place a host starts with has their vote, this week and the next', async (t) => {
  process.env.GUEST_VOTES_FULL = 'on';
  t.after(() => { delete process.env.GUEST_VOTES_FULL; });
  const plan = await started();
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: VENUE.name, votes: 1 }]);
  const riley = await guestIn(plan, 'Riley');
  const other = await call('POST', `/api/guest/${plan.token}/vote`, { body: { guestToken: riley, place: 'Kome' } });
  assert.strictEqual(other.status, 201, JSON.stringify(other.body));
  const count = (venues) => Object.fromEntries(venues.map((v) => [v.venue_name, v.votes]));
  assert.deepStrictEqual(count(other.body.venues), { [VENUE.name]: 1, Kome: 1 }, 'one suggestion is level with it');
  assert.deepStrictEqual(count((await guestVote(plan, plan.guestToken, 'Kome')).body.venues), { Kome: 2 }, 'and it is theirs to move');

  const weekly = await weeklyPlanLastNight();
  await guestVote(weekly, await guestIn(weekly, 'Riley'), VENUE.name);
  assert.deepStrictEqual(await pageVenues(weekly), [{ venue_name: VENUE.name, votes: 2 }]);
  await sweep.runFlockCompletionSweep();
  assert.deepStrictEqual(await pageVenues(weekly), [{ venue_name: VENUE.name, votes: 1 }]);
});

test('a claim that does not go through leaves the places with the guest', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  const before = await stored(plan.flockId);
  const stranger = await mkUser('Not The Host');
  assert.strictEqual((await join(stranger, plan.token, crypto.randomUUID())).status, 409);
  const unconfirmed = await mkUser('Maya Lopez', { verified: false });
  assert.ok((await join(unconfirmed, plan.token, plan.guestToken)).status >= 400);
  assert.deepStrictEqual(await stored(plan.flockId), before);
});

test('a host row taken down takes its places off the vote except one voted for, and they come back with it', async () => {
  const admin = await mkUser('Row Admin', { role: 'admin' });
  const reporter = await mkUser('Reporter Person');
  const plan = await started({ otherPlaces: [KOME, BOLETE] });
  const riley = await guestIn(plan, 'Riley');
  await guestVote(plan, riley, 'Bolete');
  const host = await one('SELECT id FROM guest_rsvps WHERE guest_token = $1', [plan.guestToken]);
  const act = async (action) => {
    const { id } = await one(
      `INSERT INTO content_reports (reporter_id, content_type, content_id, reason)
       VALUES ($1, 'guest_rsvp', $2, 'spam') RETURNING id`,
      [reporter.id, host.id]
    );
    const res = await call('PUT', `/api/admin/reports/${id}`, { token: admin.token, body: { action } });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  };

  await act('hide');
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: 'Bolete', votes: 1 }]);
  assert.strictEqual((await guestVote(plan, riley, 'Kome')).status, 400);
  await act('unhide');
  assert.deepStrictEqual(names(await pageVenues(plan)), ['Bolete', VENUE.name, 'Kome']);
});

test('the admin list names the places up for the vote', async () => {
  const admin = await mkUser('Places Admin', { role: 'admin' });
  await started({ venue: BOLETE, otherPlaces: [KOME] });
  const res = await call('GET', '/api/admin/web-plans', { token: admin.token });
  assert.deepStrictEqual(res.body.plans.map((p) => p.placeName), ['Bolete or Kome']);
});

test('the sweep takes the places with the plan', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  await pool.query("UPDATE flocks SET event_time = (NOW() AT TIME ZONE 'UTC') - INTERVAL '31 days' WHERE id = $1", [plan.flockId]);
  await sweep.runFlockCompletionSweep();
  assert.strictEqual(await planRow(plan.flockId), undefined);
  assert.deepStrictEqual(await stored(plan.flockId), []);
});

// ── A plan that is on every week ────────────────────────────────────────

const NEW_YORK = 'America/New_York';
const weekly = (plan, over = {}) => call('POST', `/api/guest/${plan.token}/weekly`, {
  body: { guestToken: plan.guestToken, weekly: true, zone: NEW_YORK, ...over },
});
const setTime = (flockId, at) => pool.query('UPDATE flocks SET event_time = $2 WHERE id = $1', [flockId, new Date(at).toISOString()]);
const hoursAgo = (h) => Date.now() - h * 60 * 60 * 1000;
const timeOf = async (flockId) => (await one("SELECT (event_time AT TIME ZONE 'UTC') AS at FROM flocks WHERE id = $1", [flockId])).at;
const answerAs = (plan, name, over = {}) => call('POST', `/api/guest/${plan.token}/rsvp`, { body: { name, status: 'in', ...over } });
const rosterOf = async (plan) => Object.fromEntries(
  (await call('GET', `/api/guest/${plan.token}`)).body.people.map((p) => [p.name, p.rsvp])
);
// A plan on every week whose last date was yesterday at 7 PM in New York, which is five hours gone
// at any hour of today.
async function weeklyPlanLastNight(over = {}) {
  const { civilTime, instantForWallClock } = require('../utils/venueZone');
  const plan = await started(over);
  assert.strictEqual((await weekly(plan)).status, 200);
  const today = civilTime(Date.now(), NEW_YORK);
  const day = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
  const wall = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 19, minute: 0 };
  const at = instantForWallClock(wall, NEW_YORK);
  await setTime(plan.flockId, at);
  const nextDay = new Date(day.getTime() + 7 * 24 * 60 * 60 * 1000);
  const next = instantForWallClock({
    ...wall, year: nextDay.getUTCFullYear(), month: nextDay.getUTCMonth() + 1, day: nextDay.getUTCDate(),
  }, NEW_YORK);
  return { ...plan, at, next };
}

test('the host turns the repeat on and off, and nobody else does', async () => {
  const plan = await started();
  await setTime(plan.flockId, '2099-01-07T00:00:00Z');
  const friend = await answerAs(plan, 'Riley');

  const on = await weekly(plan);
  assert.strictEqual(on.status, 200, JSON.stringify(on.body));
  // Midnight UTC is Tuesday evening in New York.
  assert.deepStrictEqual(on.body, { weekly: { day: 2, time: '19:00' } });
  assert.deepStrictEqual((await call('GET', `/api/guest/${plan.token}`)).body.flock.weekly, { day: 2, time: '19:00' });

  const other = await weekly(plan, { guestToken: friend.body.guestToken, weekly: false });
  assert.strictEqual(other.status, 403);
  assert.strictEqual(other.body.code, 'NOT_HOST');
  assert.strictEqual((await weekly(plan, { guestToken: crypto.randomUUID() })).status, 403);
  assert.strictEqual((await planRow(plan.flockId)).web_weekly_zone, NEW_YORK);

  for (const zone of [undefined, null, '', 'Nope/Nowhere', 'UTC; DROP TABLE flocks', ['America/New_York'], 5]) {
    assert.strictEqual((await weekly(plan, { zone })).status, 400, String(zone));
  }
  assert.strictEqual((await weekly(plan, { weekly: 'soon' })).status, 400);

  const off = await weekly(plan, { weekly: false, zone: undefined });
  assert.deepStrictEqual(off.body, { weekly: null });
  assert.strictEqual((await call('GET', `/api/guest/${plan.token}`)).body.flock.weekly, null);
});

test('a plan that is over, kept, or taken down cannot be put on every week', async () => {
  const over = await started();
  await pool.query("UPDATE flocks SET status = 'cancelled' WHERE id = $1", [over.flockId]);
  assert.strictEqual((await weekly(over)).status, 409);

  const kept = await started();
  const keeper = await mkUser('Weekly Keeper');
  assert.strictEqual((await weekly(kept)).status, 200);
  assert.strictEqual((await join(keeper, kept.token, kept.guestToken)).body.claimed, true);
  assert.strictEqual((await planRow(kept.flockId)).web_weekly_zone, null, 'in the app a plan is on once');
  assert.strictEqual((await weekly(kept)).status, 403);

  const down = await started();
  await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE WHERE guest_token = $1', [down.guestToken]);
  assert.strictEqual((await weekly(down)).status, 403);
});

test('the sweep moves a weekly plan to the same hour next week and asks everybody again', async () => {
  const plan = await weeklyPlanLastNight({ venue: BOLETE, otherPlaces: [KOME] });
  const riley = await answerAs(plan, 'Riley');
  const sam = await answerAs(plan, 'Sam', { status: 'out' });
  const vote = (guestToken, body) => call('POST', `/api/guest/${plan.token}/vote`, { body: { guestToken, ...body } });
  assert.strictEqual((await vote(riley.body.guestToken, { place: 'The Tap Room' })).status, 201);
  assert.strictEqual((await vote(plan.guestToken, { venueName: KOME.name })).status, 201);

  await sweep.runFlockCompletionSweep();

  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), new Date(plan.next).toISOString());
  assert.strictEqual((await planRow(plan.flockId)).status, 'planning');
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'none', Sam: 'none' });
  const page = (await call('GET', `/api/guest/${plan.token}`)).body;
  assert.strictEqual(page.going, 1);
  assert.strictEqual(page.flock.weekly.time, '19:00');
  assert.deepStrictEqual(page.venues, [
    { venue_name: BOLETE.name, votes: 0 }, { venue_name: KOME.name, votes: 0 },
  ], 'the host\'s places stay up, and last week\'s votes and a guest\'s own place do not');

  const me = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: riley.body.guestToken } });
  assert.strictEqual(me.body.status, 'none');
  // Nothing they gave last week counts until they answer for this one.
  assert.strictEqual((await vote(riley.body.guestToken, { venueName: KOME.name })).body.code, 'NOT_IN');
  assert.strictEqual((await answerAs(plan, 'Riley', { guestToken: riley.body.guestToken })).status, 200);
  assert.strictEqual((await answerAs(plan, 'Sam', { guestToken: sam.body.guestToken })).status, 200);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'in', Sam: 'in' });

  // The link lasts past the new date, and a second pass has nothing to move.
  const link = await one('SELECT expires_at FROM flock_invite_links WHERE token = $1', [plan.token]);
  assert.ok(link.expires_at.getTime() >= plan.next + 7 * 24 * 60 * 60 * 1000 - 1000);
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), new Date(plan.next).toISOString());
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'in', Sam: 'in' });
});

test('a host who said they are out is asked again too', async () => {
  const plan = await weeklyPlanLastNight();
  await answerAs(plan, 'Maya', { guestToken: plan.guestToken, status: 'out' });
  await sweep.runFlockCompletionSweep();
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'none' });
  assert.strictEqual((await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: plan.guestToken } })).body.isHost, true);
});

test('a weekly plan stays put for five hours, and one that is on once closes as it did', async () => {
  const soon = await started();
  await weekly(soon);
  await setTime(soon.flockId, hoursAgo(4.9));
  const once = await started();
  await setTime(once.flockId, hoursAgo(13));
  const stopped = await started();
  await weekly(stopped);
  await weekly(stopped, { weekly: false });
  await setTime(stopped.flockId, hoursAgo(13));
  const takenDown = await started();
  await weekly(takenDown);
  await pool.query("UPDATE flocks SET status = 'cancelled' WHERE id = $1", [takenDown.flockId]);
  await setTime(takenDown.flockId, hoursAgo(13));
  const before = await timeOf(takenDown.flockId);

  await sweep.runFlockCompletionSweep();

  assert.ok(Math.abs((await timeOf(soon.flockId)).getTime() - hoursAgo(4.9)) < 60000);
  assert.strictEqual((await planRow(soon.flockId)).status, 'planning');
  assert.strictEqual((await planRow(once.flockId)).status, 'cancelled');
  assert.strictEqual((await planRow(stopped.flockId)).status, 'cancelled');
  assert.strictEqual((await timeOf(takenDown.flockId)).toISOString(), before.toISOString());
});

test('somebody back with no memory in their browser answers on the row they had', async () => {
  const plan = await weeklyPlanLastNight();
  const riley = await answerAs(plan, 'Riley');
  await answerAs(plan, 'Sam');
  await sweep.runFlockCompletionSweep();

  const again = await answerAs(plan, '  riley ');
  assert.strictEqual(again.status, 201, JSON.stringify(again.body));
  assert.notStrictEqual(again.body.guestToken, riley.body.guestToken);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', riley: 'in', Sam: 'none' });
  assert.strictEqual((await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: riley.body.guestToken } })).status, 403);

  // Answered for this week, so the name is somebody's now. The host's never was up for it.
  assert.strictEqual((await answerAs(plan, 'Riley')).body.nameTaken, true);
  await answerAs(plan, 'Maya', { guestToken: plan.guestToken, status: 'out' });
  await setTime(plan.flockId, hoursAgo(6));
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await rosterOf(plan)).Maya, 'none');
  assert.strictEqual((await answerAs(plan, 'Maya')).body.nameTaken, true);

  // A name a moderator removed is not given back to anybody.
  await pool.query("UPDATE guest_rsvps SET is_hidden = TRUE WHERE flock_id = $1 AND name = 'Sam'", [plan.flockId]);
  assert.strictEqual((await answerAs(plan, 'Sam')).status, 403);
});

test('a full weekly plan still takes the people already on it', async () => {
  const plan = await weeklyPlanLastNight();
  await pool.query(
    "INSERT INTO guest_rsvps (flock_id, name, status) SELECT $1, 'Regular ' || n, 'in' FROM generate_series(1, 199) n",
    [plan.flockId]
  );
  const full = (await call('GET', `/api/guest/${plan.token}`)).body;
  assert.strictEqual(full.guestsFull, true);
  assert.strictEqual(full.people.length, 200, 'and its host sees everybody on it');
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await call('GET', `/api/guest/${plan.token}`)).body.guestsFull, false);
  assert.strictEqual((await answerAs(plan, 'Regular 7')).status, 201);
  assert.strictEqual((await answerAs(plan, 'Somebody New')).body.guestCapReached, true);
});

test('a guest gone quiet for four weeks leaves the list, and a quiet plan stops', async () => {
  const plan = await weeklyPlanLastNight();
  const gone = await answerAs(plan, 'Gone');
  await answerAs(plan, 'Reported');
  await answerAs(plan, 'Regular');
  // Answered for a first date set a month ahead, and there last night.
  await answerAs(plan, 'Early');
  const quiet = (name, status) => pool.query(
    "UPDATE guest_rsvps SET updated_at = NOW() - INTERVAL '29 days', status = $3 WHERE flock_id = $1 AND name = $2",
    [plan.flockId, name, status]
  );
  await quiet('Gone', 'none');
  await quiet('Reported', 'none');
  await quiet('Early', 'in');
  const reported = await one("SELECT id FROM guest_rsvps WHERE flock_id = $1 AND name = 'Reported'", [plan.flockId]);
  const reporter = await mkUser('Some Reporter');
  await pool.query(
    "INSERT INTO content_reports (reporter_id, content_type, content_id, reason, status) VALUES ($1, 'guest_rsvp', $2, 'spam', 'open')",
    [reporter.id, reported.id]
  );
  await sweep.runFlockCompletionSweep();
  assert.deepStrictEqual(Object.keys(await rosterOf(plan)).sort(), ['Early', 'Maya', 'Regular', 'Reported']);
  // Their page starts them over, and the same identity can answer again.
  assert.strictEqual((await answerAs(plan, 'Gone', { guestToken: gone.body.guestToken })).status, 201);

  const dead = await weeklyPlanLastNight();
  await answerAs(dead, 'Riley');
  await pool.query("UPDATE guest_rsvps SET updated_at = NOW() - INTERVAL '29 days', status = CASE WHEN is_host THEN 'in' ELSE 'none' END WHERE flock_id = $1", [dead.flockId]);
  await setTime(dead.flockId, hoursAgo(13));
  const last = await timeOf(dead.flockId);
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await planRow(dead.flockId)).web_weekly_zone, null);
  assert.strictEqual((await timeOf(dead.flockId)).toISOString(), last.toISOString());
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await planRow(dead.flockId)).status, 'cancelled');
});

test('one weekly plan that cannot move does not hold up the rest, and the pass says it failed', async () => {
  const { jobStatus } = require('../utils/serverFault');
  const stuck = await weeklyPlanLastNight();
  const fine = await weeklyPlanLastNight();
  await pool.query(`CREATE FUNCTION weekly_test_refuses() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
  await pool.query(`CREATE TRIGGER weekly_test_refuses BEFORE UPDATE ON flocks FOR EACH ROW WHEN (OLD.id = ${Number(stuck.flockId)}) EXECUTE FUNCTION weekly_test_refuses()`);
  try {
    await sweep.runFlockCompletionSweep();
  } finally {
    await pool.query('DROP TRIGGER weekly_test_refuses ON flocks');
    await pool.query('DROP FUNCTION weekly_test_refuses()');
  }
  assert.strictEqual((await timeOf(fine.flockId)).getTime(), fine.next);
  assert.strictEqual((await timeOf(stuck.flockId)).getTime(), stuck.at);
  const job = jobStatus().find((j) => j.name === 'flockSweep');
  assert.ok(job.failuresSinceOk > 0);
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await timeOf(stuck.flockId)).getTime(), stuck.next);
  assert.strictEqual(jobStatus().find((j) => j.name === 'flockSweep').failuresSinceOk, 0);
});

test('the app does not list a guest who had not answered for the week it was kept in', async () => {
  const plan = await weeklyPlanLastNight();
  await answerAs(plan, 'Riley');
  await answerAs(plan, 'Sam');
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await answerAs(plan, 'Riley')).status, 201);
  const keeper = await mkUser('Maya Keeper');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).body.claimed, true);
  const detail = await call('GET', `/api/flocks/${plan.flockId}`, { token: keeper.token });
  assert.deepStrictEqual(detail.body.guests.map((g) => [g.name, g.status]), [['Riley', 'accepted']]);
});

test('the plan goes in a calendar: a file, or Google\'s own page on Android', async () => {
  const get = (token, agent) => new Promise((resolve, reject) => {
    http.get(`${base}/api/guest/${token}/calendar`, { headers: { 'user-agent': agent } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw }));
    }).on('error', reject);
  });
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36';
  const plan = await started({ title: 'Trivia; the team', venue: { name: 'Bolete, upstairs' } });
  await setTime(plan.flockId, '2099-01-07T00:00:00Z');

  const once = await get(plan.token, IPHONE);
  assert.strictEqual(once.status, 200);
  assert.match(once.headers['content-type'], /^text\/calendar/);
  assert.match(once.raw, /\r\nDTSTART:20990107T000000Z\r\n/);
  assert.match(once.raw, /\r\nSUMMARY:Trivia\\; the team\r\n/);
  assert.match(once.raw, /\r\nLOCATION:Bolete\\, upstairs\r\n/);
  assert.ok(once.raw.replace(/\r\n /g, '').includes(`/w/${plan.token}`));
  assert.doesNotMatch(once.raw, /RRULE/);
  assert.match(once.raw, /\r\nDTEND:20990107T020000Z\r\n/);

  // An evening on December 31 lasts past midnight.
  await setTime(plan.flockId, '2099-01-01T01:00:00Z');
  assert.match((await get(plan.token, IPHONE)).raw, /\r\nDTSTART:20990101T010000Z\r\nDTEND:20990101T053000Z\r\n/);
  await setTime(plan.flockId, '2099-01-07T00:00:00Z');

  await weekly(plan);
  const every = await get(plan.token, IPHONE);
  assert.match(every.raw, /\r\nDTSTART:20990106T190000\r\n/, 'the hour on the wall, so it holds when the clocks change');
  assert.match(every.raw, /\r\nRRULE:FREQ=WEEKLY\r\n/);

  const google = await get(plan.token, ANDROID);
  assert.strictEqual(google.status, 302);
  const to = new URL(google.headers.location);
  assert.strictEqual(to.origin, 'https://calendar.google.com');
  assert.strictEqual(to.searchParams.get('dates'), '20990106T190000/20990106T210000');
  assert.strictEqual(to.searchParams.get('ctz'), NEW_YORK);
  assert.strictEqual(to.searchParams.get('recur'), 'RRULE:FREQ=WEEKLY');

  await pool.query("UPDATE flocks SET status = 'cancelled' WHERE id = $1", [plan.flockId]);
  assert.strictEqual((await get(plan.token, IPHONE)).status, 409);
  assert.strictEqual((await get('nosuchlinkhere', IPHONE)).status, 404);
});

// ── What the host changes from the link ─────────────────────────────────

const change = (plan, body) => call('POST', `/api/guest/${plan.token}/plan`, { body: { guestToken: plan.guestToken, ...body } });
const voteAs = (plan, guestToken, body) => call('POST', `/api/guest/${plan.token}/vote`, { body: { guestToken, ...body } });
const flockOf = async (plan) => (await call('GET', `/api/guest/${plan.token}`)).body.flock;

test('the host moves the time, and the answers and votes stay', async () => {
  const plan = await started();
  const riley = await answerAs(plan, 'Riley');
  await answerAs(plan, 'Sam', { status: 'out' });
  assert.strictEqual((await voteAs(plan, riley.body.guestToken, { venueName: VENUE.name })).status, 201);

  const later = inDays(40);
  const res = await change(plan, { eventTime: later });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(res.body, {
    flock: { when: later, chosenVenue: VENUE.name, status: 'planning', weekly: null },
    venues: [{ venue_name: VENUE.name, votes: 1 }],
    vote: VENUE.name,
  });
  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), later);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'in', Sam: 'out' });
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: VENUE.name, votes: 1 }]);
  // Moved past the two weeks a link starts with, so the link lasts past the new time.
  const link = await one('SELECT expires_at FROM flock_invite_links WHERE token = $1', [plan.token]);
  assert.ok(link.expires_at.getTime() >= new Date(later).getTime() + 7 * 24 * 60 * 60 * 1000 - 1000);

  for (const eventTime of [inDays(-1), inDays(61), 'soon', null, [later], 5]) {
    assert.strictEqual((await change(plan, { eventTime })).status, 400, JSON.stringify(eventTime));
  }
  for (const body of [{}, { change: 'explode' }, { change: ['off'] }, { place: ['x'] }, { place: '' },
    { newPlace: '' }, { newPlace: null }, { newPlace: ['x'] }, { newPlace: 'x'.repeat(guest.WEB_PLAN_PLACE_MAX + 1) },
    { remove: '' }, { remove: null }, { remove: VENUE.name, newPlace: 'Kome' }, { place: null, newPlace: 'Kome' }]) {
    assert.strictEqual((await change(plan, body)).status, 400, JSON.stringify(body));
  }
  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), later);
});

test('nobody but the host changes the plan', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  const riley = await answerAs(plan, 'Riley');
  const before = await planRow(plan.flockId);
  for (const guestToken of [riley.body.guestToken, crypto.randomUUID()]) {
    for (const body of [{ eventTime: inDays(9) }, { place: KOME.name }, { place: null }, { newPlace: 'Tulum' }, { remove: KOME.name },
      { change: 'skip' }, { change: 'off' }]) {
      const res = await change({ ...plan, guestToken }, body);
      assert.strictEqual(res.status, 403, JSON.stringify(body));
      assert.strictEqual(res.body.code, 'NOT_HOST');
    }
  }
  assert.strictEqual((await change({ ...plan, guestToken: undefined }, { change: 'off' })).status, 400);
  assert.deepStrictEqual(await planRow(plan.flockId), before);

  // Kept by an account, it is changed in the app.
  const keeper = await mkUser('Maya Keeper');
  assert.strictEqual((await join(keeper, plan.token, plan.guestToken)).body.claimed, true);
  assert.strictEqual((await change(plan, { change: 'off' })).status, 403);
  // A host row a moderator took down changes nothing either.
  const down = await started();
  await pool.query('UPDATE guest_rsvps SET is_hidden = TRUE WHERE guest_token = $1', [down.guestToken]);
  assert.strictEqual((await change(down, { change: 'off' })).status, 403);
  assert.strictEqual((await change({ ...plan, token: 'nosuchlinkhere' }, { change: 'off' })).status, 404);
});

test('the host locks a place in, which closes the vote, and can open it again', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { venueName: KOME.name })).status, 201);
  assert.strictEqual((await flockOf(plan)).chosenVenue, null);

  assert.strictEqual((await change(plan, { place: 'Somewhere Else' })).status, 400);
  assert.strictEqual((await planRow(plan.flockId)).status, 'planning');

  const locked = await change(plan, { place: VENUE.name });
  assert.strictEqual(locked.status, 200, JSON.stringify(locked.body));
  assert.strictEqual(locked.body.flock.status, 'confirmed');
  assert.strictEqual(locked.body.flock.chosenVenue, VENUE.name);
  let row = await planRow(plan.flockId);
  assert.strictEqual(row.venue_id, VENUE.placeId);
  assert.ok(row.confirmed_at);
  assert.strictEqual((await voteAs(plan, riley, { venueName: VENUE.name })).body.code, 'LOCKED');

  // Another place, in one step.
  assert.strictEqual((await change(plan, { place: KOME.name })).body.flock.chosenVenue, KOME.name);
  row = await planRow(plan.flockId);
  assert.deepStrictEqual([row.venue_name, row.venue_id], [KOME.name, null]);

  const open = await change(plan, { place: null });
  assert.deepStrictEqual([open.body.flock.status, open.body.flock.chosenVenue], ['planning', null]);
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: KOME.name, votes: 1 }, { venue_name: VENUE.name, votes: 0 }]);
  assert.strictEqual((await voteAs(plan, riley, { venueName: VENUE.name })).status, 201);
  // Open already, so there is nothing to open.
  assert.strictEqual((await change(plan, { place: null })).body.flock.status, 'planning');
});

test('a plan started at one place keeps it when a friend\'s place is locked in and let go', async () => {
  const plan = await started();
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { place: 'The Tap Room' })).status, 201);

  const locked = await change(plan, { place: 'The Tap Room' });
  assert.strictEqual(locked.body.flock.chosenVenue, 'The Tap Room');
  let row = await planRow(plan.flockId);
  assert.deepStrictEqual([row.venue_id, row.venue_address], [null, null], 'nothing of the first place under the second one\'s name');
  assert.deepStrictEqual(names(await pageVenues(plan)).sort(), [VENUE.name, 'The Tap Room'].sort());

  assert.strictEqual((await change(plan, { place: null })).body.flock.chosenVenue, VENUE.name);
  row = await planRow(plan.flockId);
  assert.strictEqual(row.venue_id, VENUE.placeId);
  assert.strictEqual(row.status, 'planning');

  // Locked in at its own place, it keeps the address it came with.
  const other = await started();
  assert.strictEqual((await change(other, { place: VENUE.name })).body.flock.status, 'confirmed');
  assert.strictEqual((await planRow(other.flockId)).venue_address, VENUE.address);
});

// What the page shows of a plan's places after a change, with the answer to that change holding the same.
const placesAfter = async (plan, body) => {
  const res = await change(plan, body);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const page = (await call('GET', `/api/guest/${plan.token}`)).body;
  assert.deepStrictEqual(res.body.venues, page.venues);
  assert.deepStrictEqual([res.body.flock.chosenVenue, res.body.flock.status], [page.flock.chosenVenue, page.flock.status]);
  const me = await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken: plan.guestToken } });
  assert.strictEqual(res.body.vote, me.body.vote);
  return { at: page.flock.chosenVenue, status: page.flock.status, up: names(page.venues).sort(), vote: me.body.vote };
};

test('the host types where it is, instead of the one place it was at', async (t) => {
  process.env.GUEST_VOTES_FULL = 'on';
  t.after(() => { delete process.env.GUEST_VOTES_FULL; });
  const plan = await started();
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { venueName: VENUE.name })).status, 201);

  // Another spelling is the same place, with its listing and the votes for it.
  assert.deepStrictEqual(await placesAfter(plan, { newPlace: 'the copper  finch' }),
    { at: 'the copper  finch', status: 'planning', up: ['the copper  finch'], vote: 'the copper  finch' });
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: 'the copper  finch', votes: 2 }]);
  assert.strictEqual((await planRow(plan.flockId)).venue_id, VENUE.placeId);

  assert.deepStrictEqual(await placesAfter(plan, { newPlace: ' Bonn Place ' }),
    { at: 'Bonn Place', status: 'planning', up: ['Bonn Place'], vote: 'Bonn Place' });
  let row = await planRow(plan.flockId);
  assert.deepStrictEqual([row.venue_id, row.venue_address], [null, null]);
  assert.deepStrictEqual(await stored(plan.flockId), []);
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: 'Bonn Place', votes: 1 }]);

  // As the lists on the website name a place, it brings its id.
  const [listed] = require('../services/listedNights').listedPlaces().filter((p) => !p.town.includes(','));
  await placesAfter(plan, { newPlace: `${listed.name}, ${listed.town}, PA` });
  row = await planRow(plan.flockId);
  assert.strictEqual(row.venue_id, listed.id);

  // Locked in, it stays locked in at the next one.
  assert.strictEqual((await change(plan, { place: row.venue_name })).body.flock.status, 'confirmed');
  await pool.query('UPDATE flocks SET reconfirm_opened_at = NOW() WHERE id = $1', [plan.flockId]);
  assert.deepStrictEqual(await placesAfter(plan, { newPlace: 'Tulum' }), { at: 'Tulum', status: 'confirmed', up: ['Tulum'], vote: 'Tulum' });
  assert.strictEqual((await planRow(plan.flockId)).reconfirm_opened_at, null, 'nobody has said they are still in for this one');

  const bare = await started({ venue: undefined });
  assert.deepStrictEqual(await placesAfter(bare, { newPlace: 'Kome' }), { at: 'Kome', status: 'planning', up: ['Kome'], vote: 'Kome' });
});

test('a place the host types leaves a friend\'s on the list, and is locked in', async () => {
  const plan = await started();
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { place: 'The Tap Room' })).status, 201);

  assert.deepStrictEqual(await placesAfter(plan, { newPlace: 'Bonn Place' }),
    { at: 'Bonn Place', status: 'confirmed', up: ['Bonn Place', 'The Tap Room'], vote: 'Bonn Place' });
  // The friend's own, in the host's spelling.
  assert.deepStrictEqual(await placesAfter(plan, { newPlace: 'the tap room' }),
    { at: 'The Tap Room', status: 'confirmed', up: ['Bonn Place', 'The Tap Room'], vote: 'The Tap Room' });
  assert.strictEqual((await change(plan, { place: null })).body.flock.chosenVenue, 'Bonn Place');
});

test('a place the host types joins the several they have up, until there is no room', async () => {
  const plan = await started({ otherPlaces: [KOME, BOLETE] });
  const typed = await placesAfter(plan, { newPlace: 'Tulum' });
  assert.deepStrictEqual(typed, { at: 'Tulum', status: 'confirmed', up: [VENUE.name, 'Kome', 'Bolete', 'Tulum'].sort(), vote: 'Tulum' });
  const open = await placesAfter(plan, { place: null });
  assert.deepStrictEqual([open.at, open.status, open.up], [null, 'planning', typed.up]);

  for (const name of ['Five', 'Six', 'Seven', 'Eight']) await placesAfter(plan, { newPlace: name });
  const before = await planRow(plan.flockId);
  const full = await change(plan, { newPlace: 'Nine', eventTime: inDays(5) });
  assert.strictEqual(full.status, 409);
  assert.strictEqual(full.body.error, 'There is no room for another place on this plan. Remove one first.');
  assert.deepStrictEqual(await planRow(plan.flockId), before);
});

test('a place the host types is where the plan is the next week too', async () => {
  const plan = await weeklyPlanLastNight();
  await placesAfter(plan, { newPlace: 'Bonn Place' });
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await timeOf(plan.flockId)).getTime(), plan.next);
  const { chosenVenue, status } = await flockOf(plan);
  assert.deepStrictEqual([chosenVenue, status], ['Bonn Place', 'planning']);

  // With the date of another week, it is that week's.
  const at = new Date(plan.next + 14 * 24 * 60 * 60 * 1000).toISOString();
  const moved = (await change(plan, { newPlace: 'Kome', eventTime: at })).body.flock;
  assert.deepStrictEqual([moved.when, moved.chosenVenue, moved.status], [at, 'Kome', 'planning']);
});

test('the host takes a place off with its votes, and the last one left is where it is', async (t) => {
  process.env.GUEST_VOTES_FULL = 'on';
  t.after(() => { delete process.env.GUEST_VOTES_FULL; });
  const plan = await started({ otherPlaces: [KOME] });
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  const sam = (await answerAs(plan, 'Sam')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { place: 'The Tap Room' })).status, 201);
  assert.strictEqual((await voteAs(plan, sam, { venueName: KOME.name })).status, 201);

  assert.strictEqual((await change(plan, { remove: 'Nowhere' })).status, 400);
  assert.deepStrictEqual(await placesAfter(plan, { remove: 'The Tap Room' }),
    { at: null, status: 'planning', up: [VENUE.name, 'Kome'].sort(), vote: null });
  const mine = async (guestToken) => (await call('POST', `/api/guest/${plan.token}/me`, { body: { guestToken } })).body.vote;
  assert.deepStrictEqual([await mine(riley), await mine(sam)], [null, 'Kome']);

  assert.strictEqual((await change(plan, { place: KOME.name })).body.flock.status, 'confirmed');
  const locked = await change(plan, { remove: KOME.name });
  assert.strictEqual(locked.status, 409);
  assert.strictEqual(locked.body.error, 'That place is locked in. Open the vote again first.');
  await change(plan, { place: null });

  assert.deepStrictEqual(await placesAfter(plan, { remove: VENUE.name }), { at: 'Kome', status: 'planning', up: ['Kome'], vote: 'Kome' });
  assert.deepStrictEqual(await stored(plan.flockId), []);
  assert.deepStrictEqual(await pageVenues(plan), [{ venue_name: 'Kome', votes: 2 }]);

  // The only one: the plan is at no place, and somebody can put one up.
  assert.deepStrictEqual(await placesAfter(plan, { remove: 'Kome' }), { at: null, status: 'planning', up: [], vote: null });
  assert.strictEqual((await voteAs(plan, riley, { place: 'Bolete' })).status, 201);
  assert.deepStrictEqual(names(await pageVenues(plan)), ['Bolete']);

  // One with its listing keeps it.
  const two = await started({ otherPlaces: [KOME] });
  await placesAfter(two, { remove: KOME.name });
  assert.strictEqual((await planRow(two.flockId)).venue_id, VENUE.placeId);
});

test('a place the host types is screened as any other', async () => {
  const { PROVIDER_ALLOWED } = require('../utils/moderation');
  const plan = await started();
  for (const newPlace of [`${PROVIDER_ALLOWED[0]} tavern`, 'Text 555 123 4567', 'finch.club', 'ask @finch_bar']) {
    assert.strictEqual((await change(plan, { newPlace })).status, 400, newPlace);
  }
  assert.strictEqual((await flockOf(plan)).chosenVenue, VENUE.name);
});

test('a time and a place change together, and a place that is not up changes neither', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  const was = (await timeOf(plan.flockId)).toISOString();
  assert.strictEqual((await change(plan, { place: 'Nowhere', eventTime: inDays(5) })).status, 400);
  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), was);
  const at = inDays(5);
  const both = (await change(plan, { place: KOME.name, eventTime: at })).body.flock;
  assert.deepStrictEqual([both.when, both.status, both.chosenVenue], [at, 'confirmed', KOME.name]);
});

test('the host calls the plan off, and that is the end of it', async () => {
  const plan = await started();
  await weekly(plan);
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  const off = await change(plan, { change: 'off' });
  assert.strictEqual(off.status, 200, JSON.stringify(off.body));
  assert.deepStrictEqual([off.body.flock.status, off.body.flock.weekly], ['cancelled', null]);
  assert.strictEqual((await flockOf(plan)).status, 'cancelled', 'the link still opens and says so');
  assert.strictEqual((await answerAs(plan, 'Sam')).status, 409);
  assert.strictEqual((await voteAs(plan, riley, { venueName: VENUE.name })).status, 409);
  for (const body of [{ change: 'off' }, { eventTime: inDays(4) }, { place: VENUE.name }]) {
    assert.strictEqual((await change(plan, body)).status, 409, JSON.stringify(body));
  }
});

test('the host skips a week, and everybody is asked about the next one', async () => {
  const plan = await started({ venue: BOLETE, otherPlaces: [KOME] });
  assert.strictEqual((await change(plan, { change: 'skip' })).status, 409, 'on once');
  assert.strictEqual((await weekly(plan)).status, 200);
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { venueName: KOME.name })).status, 201);
  const at = await timeOf(plan.flockId);
  const clock = (await flockOf(plan)).weekly;

  const skipped = await change(plan, { change: 'skip' });
  assert.strictEqual(skipped.status, 200, JSON.stringify(skipped.body));
  const days = (new Date(skipped.body.flock.when) - at) / (24 * 60 * 60 * 1000);
  assert.ok(days > 6.9 && days < 7.1, `${days} days on`);
  assert.deepStrictEqual(skipped.body.flock.weekly, clock);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'none' });
  assert.deepStrictEqual((await pageVenues(plan)).map((v) => v.votes), [0, 0]);

  // The same tap again, after an answer that got lost, is for the week already skipped.
  const twice = await change(plan, { change: 'skip', when: at.toISOString() });
  assert.deepStrictEqual([twice.status, twice.body.flock.when], [200, skipped.body.flock.when]);
  assert.strictEqual((await timeOf(plan.flockId)).toISOString(), skipped.body.flock.when);
  const nextOne = await change(plan, { change: 'skip', when: skipped.body.flock.when });
  assert.ok(new Date(nextOne.body.flock.when) > new Date(skipped.body.flock.when));
  assert.strictEqual((await change(plan, { change: 'skip', when: 'last week' })).status, 400);

  // Sixty days on is as far as a plan goes, skipped there or not.
  let last = nextOne;
  for (let i = 0; i < 9 && last.status === 200; i += 1) last = await change(plan, { change: 'skip' });
  assert.strictEqual(last.status, 400);
  assert.ok(await timeOf(plan.flockId) <= new Date(inDays(60)));
});

test('a weekly plan moved by a day keeps its answers, and moved to another week asks again', async () => {
  const at = (days) => { const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000); d.setUTCHours(23, 0, 0, 0); return d.toISOString(); };
  const plan = await started({ venue: BOLETE, otherPlaces: [KOME], eventTime: at(3) });
  await weekly(plan);
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  assert.strictEqual((await voteAs(plan, riley, { place: 'The Tap Room' })).status, 201);
  const was = (await flockOf(plan)).weekly.day;

  const dayLater = (await change(plan, { eventTime: at(4) })).body.flock;
  assert.strictEqual(dayLater.weekly.day, (was + 1) % 7, 'on that day every week from now on');
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'in' });
  assert.strictEqual((await pageVenues(plan))[0].votes, 1);

  // A place locked in with the new date is still locked in there.
  const weekLater = (await change(plan, { eventTime: at(11), place: 'The Tap Room' })).body.flock;
  assert.deepStrictEqual([weekLater.when, weekLater.status, weekLater.chosenVenue], [at(11), 'confirmed', 'The Tap Room']);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'none' });
  assert.deepStrictEqual((await pageVenues(plan)).map((v) => v.votes).filter(Boolean), []);

  // With the date alone, the vote is open again.
  const again = (await change(plan, { eventTime: at(18) })).body.flock;
  assert.deepStrictEqual([again.status, again.chosenVenue], ['planning', null]);
  assert.deepStrictEqual(names(await pageVenues(plan)), [BOLETE.name, KOME.name]);
});

test('an answer sent from a page still on last week is asked for again', async () => {
  const plan = await weeklyPlanLastNight();
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  await sweep.runFlockCompletionSweep();
  const was = new Date(plan.at).toISOString();
  for (const over of [{ guestToken: riley }, { guestToken: riley, status: 'out' }]) {
    const late = await answerAs(plan, 'Riley', { ...over, when: was });
    assert.deepStrictEqual([late.status, late.body.error], [409, 'This plan has moved to another week. Answer for the new date.']);
  }
  assert.strictEqual((await answerAs(plan, 'Sam', { when: was })).status, 409);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'none' });

  // A day's move is the same week. A page from before it sent the date is taken at its word.
  const dayOff = new Date(plan.next + 24 * 60 * 60 * 1000).toISOString();
  assert.strictEqual((await answerAs(plan, 'Riley', { guestToken: riley, when: dayOff })).status, 200);
  assert.strictEqual((await answerAs(plan, 'Sam')).status, 201);
  const once = await started();
  assert.strictEqual((await answerAs(once, 'Sam', { when: was })).status, 201, 'a plan that is on once');
});

test('a name on an answer carries no link, handle or phone number', async () => {
  const plan = await started();
  const says = 'A name cannot have a link, a handle or a phone number in it';
  for (const name of ['@maya_l', 'maya.club', 'Maya 555-123-4567']) {
    const res = await answerAs(plan, name);
    assert.deepStrictEqual([res.status, res.body.error], [400, says], name);
  }
  const { guestToken } = (await answerAs(plan, 'J.R. St. James')).body;
  assert.deepStrictEqual([(await answerAs(plan, 'jr.club', { guestToken })).body.error], [says]);
  // One stored before that was checked still answers as it is.
  await pool.query("UPDATE guest_rsvps SET name = 'jr.club' WHERE guest_token = $1", [guestToken]);
  assert.strictEqual((await answerAs(plan, 'jr.club', { guestToken, status: 'out' })).status, 200);
});

test('a weekly plan with a place locked in votes again for its next date', async () => {
  const plan = await weeklyPlanLastNight({ venue: BOLETE, otherPlaces: [KOME] });
  await answerAs(plan, 'Riley');
  assert.strictEqual((await change(plan, { place: KOME.name })).body.flock.status, 'confirmed');
  await pool.query('UPDATE flocks SET reconfirm_opened_at = NOW() WHERE id = $1', [plan.flockId]);

  await sweep.runFlockCompletionSweep();

  assert.strictEqual((await timeOf(plan.flockId)).getTime(), plan.next);
  const row = await planRow(plan.flockId);
  assert.deepStrictEqual([row.status, row.venue_name, row.reconfirm_opened_at], ['planning', null, null]);
  assert.deepStrictEqual(names(await pageVenues(plan)), [BOLETE.name, KOME.name]);
  assert.deepStrictEqual(await rosterOf(plan), { Maya: 'in', Riley: 'none' });

  // One place every week stays the place.
  const usual = await weeklyPlanLastNight();
  assert.strictEqual((await change(usual, { place: VENUE.name })).body.flock.status, 'confirmed');
  await sweep.runFlockCompletionSweep();
  const next = await planRow(usual.flockId);
  assert.deepStrictEqual([next.status, next.venue_name, next.venue_id], ['planning', VENUE.name, VENUE.placeId]);
});

test('a plan locked in from the link is asked who is still in, and is done after its night', async () => {
  const { runReconfirmSweep } = require('../services/reconfirmSweep');
  const plan = await started();
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  await change(plan, { place: VENUE.name });
  await pool.query(
    "UPDATE flocks SET event_time = (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 hours', updated_at = (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 day' WHERE id = $1",
    [plan.flockId]
  );
  await runReconfirmSweep(null);
  assert.deepStrictEqual((({ count, total }) => ({ count, total }))((await call('GET', `/api/guest/${plan.token}`)).body.reconfirm), { count: 0, total: 2 });
  assert.strictEqual((await call('POST', `/api/guest/${plan.token}/reconfirm`, { body: { guestToken: riley } })).body.count, 1);

  // Another time is another question.
  assert.strictEqual((await change(plan, { eventTime: inDays(2) })).status, 200);
  assert.strictEqual((await call('GET', `/api/guest/${plan.token}`)).body.reconfirm, null);
  assert.strictEqual((await one('SELECT reconfirmed_at FROM guest_rsvps WHERE guest_token = $1', [riley])).reconfirmed_at, null);

  await setTime(plan.flockId, hoursAgo(13));
  await sweep.runFlockCompletionSweep();
  assert.strictEqual((await planRow(plan.flockId)).status, 'completed');
});

test('a vote and a lock-in at the same moment leave the plan locked', async () => {
  const plan = await started({ otherPlaces: [KOME] });
  const riley = (await answerAs(plan, 'Riley')).body.guestToken;
  const [vote, lock] = await Promise.all([
    voteAs(plan, riley, { venueName: KOME.name }),
    change(plan, { place: VENUE.name }),
  ]);
  assert.strictEqual(lock.status, 200, JSON.stringify(lock.body));
  assert.ok([201, 409].includes(vote.status), JSON.stringify(vote.body));
  assert.deepStrictEqual([(await flockOf(plan)).status, (await flockOf(plan)).chosenVenue], ['confirmed', VENUE.name]);
});

test('migration 150 replays and holds', async () => {
  const { migrate } = require('../db/migrate');
  await pool.query("DELETE FROM schema_migrations WHERE name = '150_web_plan_weekly.sql'");
  await migrate(pool);
  const checks = await pool.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.guest_rsvps'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%status%'`
  );
  assert.strictEqual(checks.rows.length, 1);
  assert.match(checks.rows[0].def, /'none'/);
  const plan = await started();
  await assert.rejects(
    pool.query("INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, 'X', 'maybe')", [plan.flockId]),
    /guest_rsvps_status_check/
  );
});

test('migration 147 replays, and holds with the server version before it still writing', async () => {
  const { migrate } = require('../db/migrate');
  await pool.query("DELETE FROM schema_migrations WHERE name = '147_flock_venue_options_guest.sql'");
  await migrate(pool);

  const plan = await started({ otherPlaces: [KOME] });
  const maya = await mkUser('Maya Lopez');
  // That version's write when a member votes for a place whose owner it cannot see.
  const takeOver = (name) => pool.query(
    `INSERT INTO flock_venue_options (flock_id, venue_name, added_by) VALUES ($1, $2, $3)
     ON CONFLICT (flock_id, venue_name) DO UPDATE SET added_by = EXCLUDED.added_by, created_at = EXCLUDED.created_at`,
    [plan.flockId, name, maya.id]
  );
  await takeOver('Kome');
  assert.deepStrictEqual(names(await pageVenues(plan)), [VENUE.name], 'a row with an account on it is the account\'s');
  assert.strictEqual((await join(maya, plan.token, plan.guestToken)).body.claimed, true);
  assert.deepStrictEqual(names(await pageVenues(plan)), [VENUE.name, 'Kome']);
  await assert.rejects(
    pool.query("INSERT INTO flock_venue_options (flock_id, venue_name) VALUES ($1, 'Nobody')", [plan.flockId]),
    /flock_venue_options_owned/
  );
});
