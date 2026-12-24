// GET /api/venues/public-name/:placeId names a verified venue for the website's
// /plan/ page, which a stranger opens from the venue's QR code without signing in.
// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'venue-public-name-test-secret';

const pool = require('../config/database');

// Every other route on the router still needs a session: this stand-in refuses them all.
const authMod = require('../middleware/auth');
let signInAsked = 0;
authMod.authenticate = (_req, res) => { signInAsked += 1; res.status(401).json({ error: 'Sign in' }); };

const PLACE = 'ChIJStubCopperKettleTap02';
let world;
let queries;
let unknown;
let eventReads;
let dealReads;
let failNext = false;

const NAME_SQL = 'SELECT vp.business_name, vp.category FROM venue_profiles vp JOIN users u ON u.id = vp.user_id AND u.is_banned IS NOT TRUE WHERE vp.google_place_id = $1 AND vp.verified = true ORDER BY vp.id DESC LIMIT 1';

pool.query = async (sql, params) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  queries.push(flat);
  if (failNext) { failNext = false; throw new Error('connection terminated: host db.internal'); }
  if (flat === NAME_SQL) {
    const owners = new Map(world.users.map((u) => [u.id, u]));
    const hit = world.profiles
      .filter((p) => p.google_place_id === params[0] && p.verified === true)
      .filter((p) => owners.has(p.user_id) && owners.get(p.user_id).is_banned !== true)
      .sort((a, b) => b.id - a.id)[0];
    return hit ? { rows: [{ business_name: hit.business_name, category: hit.category ?? null }], rowCount: 1 } : { rows: [], rowCount: 0 };
  }
  if (flat.startsWith('SELECT e.id, e.google_place_id, e.title, e.event_date, e.event_time, e.repeats_weekly FROM venue_events e JOIN venue_profiles vp')) {
    if (world.eventsFail) throw new Error('connection terminated: host db.internal');
    eventReads.push(params);
    const rows = params[0].length === 1 && params[0][0] === PLACE ? world.events : [];
    return { rows, rowCount: rows.length };
  }
  if (flat.startsWith('SELECT p.id, p.title, p.description, p.time_slot, p.days FROM venue_promotions p JOIN venue_profiles vp')) {
    if (world.dealsFail) throw new Error('connection terminated: host db.internal');
    dealReads.push(params);
    const rows = params[0] === PLACE ? world.deals : [];
    return { rows, rowCount: rows.length };
  }
  unknown.push(flat);
  return { rows: [], rowCount: 0 };
};

const router = require('../routes/venueSearch');

let server;
let base;
test.before(async () => {
  const app = express();
  app.use('/api/venues', router);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

test.beforeEach(() => {
  world = {
    users: [{ id: 7, is_banned: false }, { id: 8, is_banned: true }, { id: 9, is_banned: null }],
    profiles: [{ id: 3, user_id: 7, google_place_id: PLACE, business_name: 'Copper Kettle Tap Room', verified: true }],
    events: [],
    deals: [],
  };
  eventReads = [];
  dealReads = [];
  queries = [];
  unknown = [];
  signInAsked = 0;
  failNext = false;
});

async function get(path) {
  const res = await fetch(base + path);
  let body = null;
  try { body = await res.json(); } catch (_) { /* empty */ }
  return { status: res.status, body, cache: res.headers.get('cache-control') };
}

test('a verified venue is named to someone who has not signed in', async () => {
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { name: 'Copper Kettle Tap Room' });
  assert.strictEqual(signInAsked, 0);
  // Never cached, so a ban or a lost check takes the name off the page at once.
  assert.strictEqual(r.cache, 'no-store');
  assert.deepStrictEqual(unknown, []);
});

test('a place says which hours fit it, and an evening one says nothing', async () => {
  for (const category of ['Cafe / Coffee', 'Dessert / Bakery', 'Museum / Gallery', 'Shop / Market']) {
    world.profiles[0].category = category;
    assert.deepStrictEqual((await get(`/api/venues/public-name/${PLACE}`)).body, { name: 'Copper Kettle Tap Room', daytime: true }, category);
  }
  for (const category of ['Activity / Games', 'Sports / Outdoors', 'Studio / Classes', 'Event Space', 'Other']) {
    world.profiles[0].category = category;
    assert.deepStrictEqual((await get(`/api/venues/public-name/${PLACE}`)).body, { name: 'Copper Kettle Tap Room', afternoon: true }, category);
  }
  for (const category of ['Bar / Nightclub', 'Restaurant', 'Live Music / Shows', '', null]) {
    world.profiles[0].category = category;
    assert.deepStrictEqual((await get(`/api/venues/public-name/${PLACE}`)).body, { name: 'Copper Kettle Tap Room' }, String(category));
  }
});

// The dates are on the real clock, which the route judges them by.
const dayAhead = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('what is on there next comes with the name, for someone with no account', async () => {
  world.events = [
    { id: 41, title: 'Quiz', event_date: dayAhead(-14), event_time: '7 PM', repeats_weekly: true },
    { id: 42, title: 'Wine tasting', event_date: dayAhead(2), event_time: '6 PM', repeats_weekly: false },
    { id: 43, title: 'Open mic', event_date: dayAhead(9), event_time: 'doors at 9', repeats_weekly: false },
  ];
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.strictEqual(r.status, 200);
  // The tasting is about drinks and nobody here has said their age.
  assert.deepStrictEqual(r.body.events, [
    { title: 'Quiz', event_date: dayAhead(0), event_time: '7 PM', starts_at: '19:00', repeats_weekly: true },
    { title: 'Open mic', event_date: dayAhead(9), event_time: 'doors at 9' },
  ]);
  // Read for nobody in particular: no account's reports are looked up.
  assert.deepStrictEqual(eventReads.map((p) => [p[0], p[2]]), [[[PLACE], null]]);
  assert.strictEqual(r.cache, 'no-store');

  world.events = Array.from({ length: 9 }, (_, i) => ({ id: i, title: `Night ${i}`, event_date: dayAhead(i + 1), event_time: null, repeats_weekly: false }));
  assert.deepStrictEqual((await get(`/api/venues/public-name/${PLACE}`)).body.events.map((e) => e.title), ['Night 0', 'Night 1', 'Night 2', 'Night 3', 'Night 4']);
});

test('the name still comes when the events cannot be read, and an unchecked claim\'s are never asked for', async () => {
  world.eventsFail = true;
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { name: 'Copper Kettle Tap Room' });
  world.eventsFail = false;
  world.events = [{ id: 41, title: 'Quiz', event_date: dayAhead(3), event_time: null, repeats_weekly: false }];
  world.profiles[0].verified = false;
  assert.strictEqual((await get(`/api/venues/public-name/${PLACE}`)).status, 404);
  assert.deepStrictEqual(eventReads, []);
});

test('its newest deal comes too, and one on drinks is passed over', async () => {
  world.deals = [
    { id: 3, title: 'Two for one', description: 'House wine', time_slot: 'Evening', days: 'Daily' },
    { id: 2, title: ' Half-price wings ', description: 'With any sandwich', time_slot: 'All Day', days: '' },
    { id: 1, title: 'Free soup', description: null, time_slot: null, days: null },
  ];
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.deepStrictEqual(r.body, { name: 'Copper Kettle Tap Room', deal: { title: 'Half-price wings', time_slot: 'All Day', days: null } });
  assert.deepStrictEqual(unknown, [], 'nobody\'s age is looked up');

  world.deals = [world.deals[0]];
  assert.deepStrictEqual((await get(`/api/venues/public-name/${PLACE}`)).body, { name: 'Copper Kettle Tap Room' });

  world.dealsFail = true;
  const failed = await get(`/api/venues/public-name/${PLACE}`);
  assert.deepStrictEqual([failed.status, failed.body], [200, { name: 'Copper Kettle Tap Room' }]);
});

test('an unchecked claim gets the same answer as no venue at all', async () => {
  world.profiles[0].verified = false;
  const claimed = await get(`/api/venues/public-name/${PLACE}`);
  const nothing = await get('/api/venues/public-name/ChIJNobodyClaimedThis01');
  assert.strictEqual(claimed.status, 404);
  assert.deepStrictEqual(claimed.body, nothing.body);
  assert.strictEqual(nothing.status, 404);
  // Not kept either, so a venue checked a minute later is named on the next scan.
  assert.strictEqual(claimed.cache, 'no-store');
  assert.strictEqual(nothing.cache, 'no-store');
});

test('a place on the public nights pages goes by its name there until its account is checked', async () => {
  const { listedPlaces, listedNightsAt } = require('../services/listedNights');
  const { venueEventIsOver21 } = require('../utils/over21');
  const shownAt = (id) => listedNightsAt(id).filter((e) => !venueEventIsOver21(e));
  const listed = listedPlaces().find(({ id }) => shownAt(id).length > 0);
  world.profiles[0] = { ...world.profiles[0], google_place_id: listed.id, business_name: 'What the claimant typed', verified: false };
  const before = await get(`/api/venues/public-name/${listed.id}`);
  assert.strictEqual(before.status, 200);
  assert.strictEqual(before.cache, 'no-store');
  assert.deepStrictEqual(before.body, {
    name: listed.name, events: shownAt(listed.id).slice(0, 5).map(({ id, ...shown }) => shown),
  });
  assert.deepStrictEqual([eventReads, dealReads], [[], []]);

  // Checked, it is the owner's own name and events.
  world.profiles[0].verified = true;
  assert.deepStrictEqual((await get(`/api/venues/public-name/${listed.id}`)).body, { name: 'What the claimant typed' });
  assert.strictEqual(eventReads.length, 1);
});

test('a banned owner\'s venue is not named', async () => {
  world.profiles[0].user_id = 8;
  assert.strictEqual((await get(`/api/venues/public-name/${PLACE}`)).status, 404);
  world.profiles[0].user_id = 9;
  assert.strictEqual((await get(`/api/venues/public-name/${PLACE}`)).status, 200);
});

test('a malformed place id never reaches the database', async () => {
  for (const bad of ['abc', 'x'.repeat(129), 'Ch%20IJ%27--', 'ChIJ..%2F..%2Fetc']) {
    const r = await get(`/api/venues/public-name/${bad}`);
    assert.strictEqual(r.status, 404, bad);
    assert.strictEqual(r.cache, 'no-store', bad);
  }
  assert.deepStrictEqual(queries, []);
});

test('the name is tidied and kept short', async () => {
  world.profiles[0].business_name = `  The   Long\n\tName ${'b'.repeat(120)}`;
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.name.startsWith('The Long Name bbb'));
  assert.ok(r.body.name.length <= 80);
  world.profiles[0].business_name = '   ';
  assert.strictEqual((await get(`/api/venues/public-name/${PLACE}`)).status, 404);
});

test('a database failure says nothing about the database', async () => {
  failNext = true;
  const r = await get(`/api/venues/public-name/${PLACE}`);
  assert.strictEqual(r.status, 500);
  assert.strictEqual(r.cache, 'no-store');
  assert.ok(!JSON.stringify(r.body).includes('db.internal'));
});

test('everything else on the router still asks for a session', async () => {
  const r = await get('/api/venues/search?query=tap%20room');
  assert.strictEqual(r.status, 401);
  assert.strictEqual(signInAsked, 1);
  assert.deepStrictEqual(queries, []);
});

test('the router is mounted ahead of the /api routers that ask every request for a session', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const venues = server.indexOf("app.use('/api/venues', venueSearchLimiter, venueSearchRoutes);");
  const firstGate = server.indexOf("app.use('/api', apiLimiter, moderationRoutes);");
  assert.ok(venues > 0 && firstGate > 0);
  assert.ok(venues < firstGate);
});

test('signed-out name lookups have their own rate limit, and leave the searches\' allowance alone', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  const own = server.indexOf("app.use('/api/venues/public-name', venueNameLimiter);");
  const venues = server.indexOf("app.use('/api/venues', venueSearchLimiter, venueSearchRoutes);");
  const nights = server.indexOf("app.use('/api/venues/public-nights', venueNameLimiter);");
  assert.ok(own > 0 && own < venues);
  assert.ok(nights > 0 && nights < venues);
  const limiter = server.slice(server.indexOf('const venueSearchLimiter = '), server.indexOf('const venueNameLimiter = '));
  assert.match(limiter, /skip: \(req\) => VENUE_NAME_ROUTE\.test\(req\.originalUrl \|\| ''\),/);
  const [, source, flags] = server.match(/const VENUE_NAME_ROUTE = \/(.+)\/([a-z]*);/);
  assert.strictEqual(flags, 'i');
  const VENUE_NAME_ROUTE = new RegExp(source, flags);
  assert.ok(VENUE_NAME_ROUTE.test('/api/venues/public-name/ChIJN1t_tDeuEmsRUsoyG83frY4'));
  assert.ok(VENUE_NAME_ROUTE.test('/api/venues/public-name/ChIJN1t_tDeuEmsRUsoyG83frY4?x=1'));
  // Express routes these whatever their case, so the search bucket skips them the same way.
  assert.ok(VENUE_NAME_ROUTE.test('/api/venues/Public-Name/ChIJN1t_tDeuEmsRUsoyG83frY4'));
  assert.ok(VENUE_NAME_ROUTE.test('/API/VENUES/PUBLIC-NAME/ChIJN1t_tDeuEmsRUsoyG83frY4'));
  for (const nightly of ['/api/venues/public-nights', '/api/venues/public-nights/', '/api/venues/Public-Nights?x=1']) assert.ok(VENUE_NAME_ROUTE.test(nightly), nightly);
  for (const other of ['/api/venues/search?query=bar', '/api/venues/photo/abc', '/api/venues/public-names', '/api/venues/public-nightsky']) {
    assert.ok(!VENUE_NAME_ROUTE.test(other), other);
  }
});
