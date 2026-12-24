// A verified venue near a person joins the list Discover opens on.
// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('venuesOnFlock');
const DB_NAME = 'flock_venues_on_flock_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-venues-on-flock';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => { req.user = { id: 7, name: 'Ava' }; next(); };

const BETHLEHEM = { lat: 40.62, lng: -75.37 };
const POCONOS = { lat: 41.09, lng: -75.33 };
const BROWSE = 'popular restaurants cafes bars fast food';
const ACTIVITIES = 'fun activities for groups';

const listingAt = (id, name, latitude, longitude) => ({
  id, displayName: { text: name }, formattedAddress: '1 Main St', rating: 4.6, userRatingCount: 90,
  types: ['bowling_alley'], location: { latitude, longitude },
  currentOpeningHours: { openNow: true, periods: [] }, utcOffsetMinutes: -300,
});
const LISTINGS = {
  ChIJnearLanes01: listingAt('ChIJnearLanes01', 'Lehigh Lanes', 40.6, -75.4),
  ChIJnextArcade1: listingAt('ChIJnextArcade1', 'Main Street Arcade', 40.625, -75.375),
  ChIJhillThrows1: listingAt('ChIJhillThrows1', 'Hill Throws', 41.09, -75.33),
  ChIJbannedBar01: listingAt('ChIJbannedBar01', 'Banned Bar', 40.62, -75.37),
  ChIJunconfirmed: listingAt('ChIJunconfirmed', 'Unconfirmed Bar', 40.62, -75.37),
  ChIJnoPointBar1: { id: 'ChIJnoPointBar1', displayName: { text: 'No Point Bar' }, types: ['bar'] },
};
const popular = (n) => Array.from({ length: n }, (_, i) => listingAt(`ChIJpopular${String(i).padStart(3, '0')}`, `Popular ${i}`, 40.62 + i / 1000, -75.37));

let answer = popular(20);
let detailsDown = false;
let asked = [];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (!u.startsWith('https://places.googleapis.com/')) return realFetch(url, opts);
  if (u.includes(':searchText')) return { ok: true, status: 200, json: async () => ({ places: answer }) };
  const id = u.split('/places/')[1].split('?')[0];
  asked.push(id);
  if (detailsDown) return { ok: false, status: 503, json: async () => ({ error: { code: 503, message: 'busy' } }) };
  if (LISTINGS[id]) return { ok: true, status: 200, json: async () => LISTINGS[id] };
  return { ok: false, status: 404, json: async () => ({ error: { code: 404, status: 'NOT_FOUND', message: 'gone' } }) };
};

const placesBudget = require('../utils/placesBudget');
const detailsCache = require('../services/placeDetailsCache');

let pg;
let pool;
let dataDir;
let server;
let base;
let venuesOnFlock;
const owners = {};

async function venue(placeId, { verified = true, banned = false } = {}) {
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, is_banned) VALUES ($1, 'x', 'Owner', true, $2) RETURNING id`,
    [`${placeId.toLowerCase()}@venue.test`, banned],
  );
  owners[placeId] = u.id;
  await pool.query(
    'INSERT INTO venue_profiles (user_id, business_name, google_place_id, verified) VALUES ($1, $2, $3, $4)',
    [u.id, placeId, placeId, verified],
  );
}

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-venues-on-flock-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'venuesOnFlock', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  await require('../db/migrate').migrate(pool);
  venuesOnFlock = require('../services/venuesOnFlock');
  await venue('ChIJnearLanes01');
  await venue('ChIJnextArcade1');
  await venue('ChIJhillThrows1');
  await venue('ChIJnoPointBar1');
  await venue('ChIJgoneListing');
  await venue('ChIJbannedBar01', { banned: true });
  await venue('ChIJunconfirmed', { verified: false });

  const app = express();
  app.use('/api/venues', require('../routes/venueSearch'));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  global.fetch = realFetch;
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'venuesOnFlock');
});

test.beforeEach(() => {
  answer = popular(20);
  detailsDown = false;
  asked = [];
  placesBudget.__resetPlacesBudget();
  detailsCache.__test.reset();
});

// Each search below uses its own point, or its own words, because an answer is kept for five minutes.
async function search(q, { lat, lng }) {
  const res = await realFetch(`${base}/api/venues/search?query=${encodeURIComponent(q)}&location=${lat},${lng}`);
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.total, body.venues.length);
  return body.venues.map((v) => v.place_id);
}
const near = (at, i) => ({ lat: Number((at.lat + i / 100).toFixed(2)), lng: at.lng });
const spots = async () => (await pool.query('SELECT google_place_id, latitude FROM venue_place_spots ORDER BY 1')).rows;

test('a verified venue\'s place is read once, and a busy Google is asked again', async () => {
  detailsDown = true;
  assert.strictEqual(await venuesOnFlock.locateVerifiedVenues(), 0);
  assert.deepStrictEqual(await spots(), [], 'an outage says nothing about where a venue is');

  detailsDown = false;
  asked = [];
  assert.strictEqual(await venuesOnFlock.locateVerifiedVenues(), 3);
  assert.deepStrictEqual((await spots()).map((s) => [s.google_place_id, s.latitude]), [
    ['ChIJgoneListing', null], ['ChIJhillThrows1', 41.09], ['ChIJnearLanes01', 40.6],
    ['ChIJnextArcade1', 40.625], ['ChIJnoPointBar1', null],
  ]);
  assert.ok(!asked.includes('ChIJbannedBar01') && !asked.includes('ChIJunconfirmed'));

  asked = [];
  detailsCache.__test.reset();
  assert.strictEqual(await venuesOnFlock.locateVerifiedVenues(), 0);
  assert.deepStrictEqual(asked, [], 'nothing is read twice');
});

test('verified venues nearby join after the first ten, closest first, and the list stays at twenty', async () => {
  const plain = popular(20).map((p) => p.id);
  for (const q of [BROWSE, ACTIVITIES]) {
    assert.deepStrictEqual(await search(q, BETHLEHEM), [
      ...plain.slice(0, 10), 'ChIJnextArcade1', 'ChIJnearLanes01', ...plain.slice(10, 18),
    ]);
  }
  assert.ok(!asked.includes('ChIJhillThrows1'), 'a venue 50 km away is not asked about');
  assert.deepStrictEqual((await search(BROWSE, POCONOS)).filter((id) => id === 'ChIJhillThrows1'), ['ChIJhillThrows1']);
});

test('the row is the one every other place gets', async () => {
  const res = await realFetch(`${base}/api/venues/search?query=${encodeURIComponent(BROWSE)}&location=${BETHLEHEM.lat},${BETHLEHEM.lng}`);
  const { venues } = await res.json();
  assert.deepStrictEqual(Object.keys(venues[10]), Object.keys(venues[0]));
  assert.strictEqual(venues[10].name, 'Main Street Arcade');
  assert.deepStrictEqual(venues[10].location, { latitude: 40.625, longitude: -75.375 });
});

test('a short list keeps every place it had', async () => {
  answer = popular(4);
  assert.deepStrictEqual(await search(BROWSE, near(BETHLEHEM, 1)), [
    ...popular(4).map((p) => p.id), 'ChIJnextArcade1', 'ChIJnearLanes01',
  ]);
});

test('typed words get Google\'s answer alone', async () => {
  assert.deepStrictEqual(await search('bowling', BETHLEHEM), popular(20).map((p) => p.id));
  assert.deepStrictEqual(asked, []);
});

test('a venue Google already listed keeps its place and is not paid for again', async () => {
  answer = [LISTINGS.ChIJnearLanes01, LISTINGS.ChIJnextArcade1, ...popular(18)];
  assert.deepStrictEqual(await search(BROWSE, near(BETHLEHEM, 2)), answer.map((p) => p.id));
  assert.deepStrictEqual(asked, []);
});

test('a venue that is no longer verified leaves at once, also from a kept answer', async () => {
  const at = near(BETHLEHEM, 3);
  assert.ok((await search(BROWSE, at)).includes('ChIJnearLanes01'));
  await pool.query('UPDATE venue_profiles SET verified = false WHERE google_place_id = $1', ['ChIJnearLanes01']);
  await pool.query('UPDATE users SET is_banned = true WHERE id = $1', [owners.ChIJnextArcade1]);
  try {
    assert.deepStrictEqual(await search(BROWSE, at), popular(20).map((p) => p.id));
  } finally {
    await pool.query('UPDATE venue_profiles SET verified = true WHERE google_place_id = $1', ['ChIJnearLanes01']);
    await pool.query('UPDATE users SET is_banned = false WHERE id = $1', [owners.ChIJnextArcade1]);
  }
});

test('trouble leaves the plain list: a busy Google, a short allowance, a failed read', async (t) => {
  const plain = popular(20).map((p) => p.id);
  detailsDown = true;
  assert.deepStrictEqual(await search(BROWSE, near(BETHLEHEM, 4)), plain);

  detailsDown = false;
  detailsCache.__test.reset();
  asked = [];
  while (placesBudget.placesBudgetStatus(null).unauthRemaining > venuesOnFlock.__test.LEAVE_UNSPENT) placesBudget.allowGlobalPlacesCall();
  assert.deepStrictEqual(await search(BROWSE, near(BETHLEHEM, 5)), plain);
  assert.deepStrictEqual(asked, []);

  t.mock.method(console, 'error', () => {});
  const query = pool.query;
  pool.query = (text, ...rest) => (/venue_place_spots/.test(String(text)) ? Promise.reject(new Error('connection lost')) : query.call(pool, text, ...rest));
  try {
    assert.deepStrictEqual(await search(BROWSE, near(BETHLEHEM, 6)), plain);
  } finally {
    pool.query = query;
  }
});

test('coordinates are read again after 25 days and gone at 30', async () => {
  await pool.query(`UPDATE venue_place_spots SET located_at = NOW() - INTERVAL '26 days' WHERE google_place_id = 'ChIJnearLanes01'`);
  await pool.query(`UPDATE venue_place_spots SET located_at = NOW() - INTERVAL '31 days' WHERE google_place_id IN ('ChIJnextArcade1', 'ChIJhillThrows1')`);
  assert.ok(!(await search(BROWSE, near(BETHLEHEM, 7))).includes('ChIJnextArcade1'));

  await pool.query('UPDATE venue_profiles SET verified = false WHERE google_place_id = $1', ['ChIJhillThrows1']);
  detailsCache.__test.reset();
  asked = [];
  assert.strictEqual(await venuesOnFlock.locateVerifiedVenues(), 2);
  assert.deepStrictEqual(asked.sort(), ['ChIJnearLanes01', 'ChIJnextArcade1']);
  assert.ok(!(await spots()).some((s) => s.google_place_id === 'ChIJhillThrows1'), 'a venue that left is not kept');
});

test('the two searches are the ones the app sends', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', ...p), 'utf8');
  assert.ok(read('App.js').includes(`searchVenues('${BROWSE}', locStr)`));
  assert.ok(read('lib', 'venueCategory.js').includes(`ACTIVITY_SEARCH = '${ACTIVITIES}'`));
});
