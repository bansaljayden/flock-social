// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

process.env.JWT_SECRET = 'cache-key-eviction-fixes-secret';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
process.env.WEATHER_API_KEY = 'test-weather-key';

const BACKEND = path.join(__dirname, '..');
const readSrc = (...p) => fs.readFileSync(path.join(BACKEND, ...p), 'utf8');

// routes/auth.js — underageAttempts.clear() THE EXPLOIT.

const authRouter = require('../routes/auth');
const {
  recordUnderageAttempt, underageBlocked, clearUnderageAttempts,
  underageAttemptCount, UNDERAGE_MAX_KEYS, UNDERAGE_LOW_WATER,
  UNDERAGE_IP_TTL_MS, UNDERAGE_EMAIL_TTL_MS,
} = authRouter.__testing;

test('the age gate survives the flood that used to clear() it', () => {
  clearUnderageAttempts();
  const t0 = Date.now();

  // The refusal the attacker wants gone: one mailbox, one address.
  recordUnderageAttempt('kid@example.com', '198.51.100.7', t0, { addressProved: true });
  assert.strictEqual(underageBlocked('kid@example.com', null, t0 + 1), true);
  assert.strictEqual(underageBlocked(null, '198.51.100.7', t0 + 1), true);

  // Now spray. More than twice the ceiling, so eviction runs several times
  // rather than once — a fix that only survives the first pass is not a fix.
  const FLOOD = UNDERAGE_MAX_KEYS * 2 + 5000;
  for (let i = 0; i < FLOOD; i++) {
    recordUnderageAttempt(`flood-${i}@example.com`, null, t0 + 1000 + i, { addressProved: true });
  }
  const after = t0 + 1000 + FLOOD;

  // 1. The map is bounded — the flood cannot grow it without limit.
  assert.ok(underageAttemptCount() <= UNDERAGE_MAX_KEYS + 1,
    `map holds ${underageAttemptCount()}, ceiling is ${UNDERAGE_MAX_KEYS}`);
  // 2. And it is NOT empty, which is the whole finding. clear() left zero.
  assert.ok(underageAttemptCount() >= UNDERAGE_LOW_WATER,
    `the flood emptied the lockout map (${underageAttemptCount()} entries left); `
    + 'that is the clear() bug, back');

  // Every write they made expires LATER than it, so longest-remaining-first deletes their
  // own entries before it ever reaches the target.
  assert.strictEqual(underageBlocked('kid@example.com', null, after), true,
    'a flood of refused signups displaced the under-13 refusal it was aimed at');

  assert.ok(t0 + UNDERAGE_IP_TTL_MS > after, 'the IP entry must still be inside its window');
  assert.strictEqual(underageBlocked(null, '198.51.100.7', after), true,
    'the flood evicted the IP blocks, which are what the age gate rests on');

  clearUnderageAttempts();
});

test('a refused signup cannot buy anyone else a passing date: eviction order is stated, not incidental', () => {
  clearUnderageAttempts();
  const t0 = Date.now();
  // Two blocks recorded at the same instant, one email (24h) and one IP (15m).
  recordUnderageAttempt('early@example.com', null, t0, { addressProved: true });
  recordUnderageAttempt(null, '203.0.113.5', t0);
  // Fill past the ceiling with entries that all expire later than both.
  for (let i = 0; i < UNDERAGE_MAX_KEYS + 2500; i++) {
    recordUnderageAttempt(`late-${i}@example.com`, null, t0 + 10 + i, { addressProved: true });
  }
  const now = t0 + 10 + UNDERAGE_MAX_KEYS + 2500;
  assert.strictEqual(underageBlocked(null, '203.0.113.5', now), true,
    'the shortest-lived entry must be the LAST evicted, not the first');
  assert.strictEqual(underageBlocked('early@example.com', null, now), true);
  assert.ok(UNDERAGE_EMAIL_TTL_MS > UNDERAGE_IP_TTL_MS);
  clearUnderageAttempts();
});

test('no wholesale clear() survives on the lockout map outside the test-only export', () => {
  // Comments are stripped first: the block that documents the bug quotes the
  // call it removed, and prose is not a call site.
  const src = readSrc('routes', 'auth.js').replace(/^\s*\/\/.*$/gm, '');
  const clears = src.split('\n').filter((l) => l.includes('underageAttempts.clear()'));
  assert.strictEqual(clears.length, 1,
    `underageAttempts.clear() appears ${clears.length} times; it may exist only on the `
    + '__testing export');
  assert.ok(/clearUnderageAttempts:\s*\(\)\s*=>\s*underageAttempts\.clear\(\)/.test(clears[0]),
    `the surviving clear() is not the test-only export: ${clears[0].trim()}`);
});

// services/weatherService.js — weatherCache THE EXPLOIT.

const weatherService = require('../services/weatherService');
const wx = weatherService.__test;

test('weather coordinates are bucketed to the same 2dp grid the crowd routes use', () => {
  assert.strictEqual(wx.bucketCoord(40.712776), '40.71');
  assert.strictEqual(wx.bucketCoord(-74.005974), '-74.01');
  assert.strictEqual(wx.getCacheKey(40.712776, -74.005974), '40.71,-74.01');
  // Two callers a few metres apart are one key and therefore one paid call.
  assert.strictEqual(wx.getCacheKey(40.7123, -74.0061), wx.getCacheKey(40.7119, -74.0059));
});

test('the bucketing is single-sourced: the cache key and the outbound URL round identically', () => {
  const src = readSrc('services', 'weatherService.js');
  // Both request URLs must interpolate bucketCoord, not their own toFixed(2).
  const urls = src.match(/api\.openweathermap\.org[^`]*/g) || [];
  assert.ok(urls.length >= 2, 'expected both the current-conditions and forecast URLs');
  for (const u of urls) {
    assert.ok(u.includes('${bucketCoord(lat)}') && u.includes('${bucketCoord(lon)}'),
      `a weather URL rounds its own coordinates instead of using bucketCoord: ${u.slice(0, 120)}`);
  }
  // And nothing else in the file rounds a coordinate on its own.
  const strays = src.match(/Number\((lat|lon)\)\.toFixed\(/g) || [];
  assert.deepStrictEqual(strays, [],
    'a second copy of the rounding rule is a key that can stop describing what is stored under it');
});

test('a whole day of paid weather calls cannot evict one unexpired cache entry', () => {
  weatherService.__resetWeatherState();
  // Keeping the cache larger than that ceiling makes eviction unreachable inside a day.
  assert.ok(wx.WX_DAILY < wx.MAX_CACHE_ENTRIES,
    `WX_DAILY (${wx.WX_DAILY}) must stay under MAX_CACHE_ENTRIES (${wx.MAX_CACHE_ENTRIES}); `
    + 'raise the cache when you raise the budget, or the budget buys a flush');
  // The old numbers, for the record: 950 paid calls against a 100-entry cache.
  assert.ok(wx.WX_DAILY > 100, 'this pin is meaningless if the daily budget is tiny');

  const victim = wx.getCacheKey(39.74, -104.98);
  wx.setCache(victim, { temp: 61 });

  // Walk the grid with every unit the day allows.
  for (let i = 0; i < wx.WX_DAILY; i++) {
    wx.setCache(wx.getCacheKey(-89 + (i % 170) + i / 1000, (i % 359) - 179), { temp: i });
  }
  assert.ok(wx.cacheHas(victim),
    'a day of coordinate-walking flushed the shared weather cache; every evicted entry is a '
    + "paid call somebody else's crowd score now has to make");
  weatherService.__resetWeatherState();
});

test('the weather cache is still bounded when the day rolls over', () => {
  weatherService.__resetWeatherState();
  for (let i = 0; i < wx.MAX_CACHE_ENTRIES + 250; i++) {
    wx.setCache(`synthetic:${i}`, { temp: i });
  }
  assert.ok(wx.cacheSize() <= wx.MAX_CACHE_ENTRIES,
    `cache holds ${wx.cacheSize()}, ceiling is ${wx.MAX_CACHE_ENTRIES}`);
  weatherService.__resetWeatherState();
});

// routes/badge.js — the unbounded, unshaped, undimensioned public badge THE EXPLOIT, in
// three parts.

const pool = require('../config/database');
let queries = [];
let dbHandlers = [];
pool.query = (sql, params) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  queries.push({ sql: flat, params });
  for (const [re, fn] of dbHandlers) {
    if (re.test(flat)) return Promise.resolve(fn(params || [], flat) || { rows: [], rowCount: 0 });
  }
  return Promise.resolve({ rows: [], rowCount: 0 });
};

const authMod = require('../middleware/auth');
authMod.authenticate = (req, _res, next) => { req.user = { id: 7, name: 'Ava' }; next(); };

weatherService.getWeather = async () => ({
  temp: 61, conditions: 'clear sky', humidity: 40, windSpeed: 3,
  isRaining: false, conditionId: 800, fetchedAt: Date.now(),
});

const mlPredictor = require('../services/mlPredictor');
mlPredictor.predictBusyness = async () => ({
  score: 55, label: 'Moderate', confidence: 60, factors: {},
  dataSourcesUsed: ['ml_model'], predictionMethod: 'ml', modelVersion: 'test',
});

let googleCalls = [];
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://places.googleapis.com/')) {
    googleCalls.push(u);
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'PLACE_BADGE', displayName: { text: 'The Bar' }, types: ['bar'],
        location: { latitude: 39.74, longitude: -104.98 },
        rating: 4.4, userRatingCount: 120, priceLevel: 'PRICE_LEVEL_MODERATE',
        currentOpeningHours: { openNow: true },
      }),
    });
  }
  return realFetch(url, opts);
};
test.after(() => { global.fetch = realFetch; });

const badgeRouter = require('../routes/badge');
const badge = badgeRouter.__test;
const { __resetPlacesBudget } = require('../utils/placesBudget');

const app = express();
app.use('/api/badge', badgeRouter);
let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  queries = [];
  dbHandlers = [];
  googleCalls = [];
  __resetPlacesBudget();
  badge.resetBadgeBudget();
});

async function getBadgeRoute(pathname) {
  const res = await realFetch(`${base}${pathname}`);
  return { status: res.status, body: await res.text() };
}

test('an unshaped badge id never reaches Postgres', async () => {
  dbHandlers.push([/FROM venue_profiles/, () => ({ rows: [{ x: 1 }], rowCount: 1 })]);

  // 300 characters, which the old isLength({min:4,max:300}) accepted verbatim.
  const junk = 'A'.repeat(300);
  const refused = await getBadgeRoute(`/api/badge/${junk}.svg`);
  assert.strictEqual(refused.status, 404);
  assert.deepStrictEqual(queries, [],
    'a 300-character junk id still bought an unauthenticated query on the primary pool');
  assert.deepStrictEqual(googleCalls, []);

  // Shaped-but-unknown gets the SAME answer, so the refusal is not an oracle
  // for which ids happen to be the right shape.
  dbHandlers = [];
  const unknown = await getBadgeRoute('/api/badge/PLACE_UNKNOWN_ID.svg');
  assert.strictEqual(unknown.status, 404, 'a shaped unknown id and an unshaped one must agree');
});

test('badge.js gates on the shared place-id helper rather than its own copy of the regex', () => {
  const src = readSrc('routes', 'badge.js');
  assert.ok(/require\('\.\.\/utils\/places'\)/.test(src),
    'badge.js must import isPlaceIdShaped from utils/places.js');
  assert.ok(src.includes('isPlaceIdShaped(placeId)'), 'the shape gate is not wired in');
  // A second copy of the rule is a second thing to keep in step with the first.
  assert.ok(!/\[A-Za-z0-9_-\]\{\d+,\d+\}/.test(src),
    'a place-id regex has been copied into badge.js; import PLACE_ID_RE instead');
});

test('a badge miss is metered per address, and a cache hit is free', async () => {
  dbHandlers.push([/FROM venue_profiles/, () => ({ rows: [{ x: 1 }], rowCount: 1 })]);

  const first = await getBadgeRoute('/api/badge/PLACE_BADGE_ONE.svg');
  assert.strictEqual(first.status, 200);
  assert.strictEqual(queries.length, 1);
  assert.strictEqual(googleCalls.length, 1);

  // Second request for the same venue rides the cache: no query, no Google
  // call, and no budget unit — an embed serves its whole audience off one entry.
  const second = await getBadgeRoute('/api/badge/PLACE_BADGE_ONE.svg');
  assert.strictEqual(second.status, 200);
  assert.strictEqual(second.body, first.body);
  assert.strictEqual(queries.length, 1, 'a cache hit must not reach Postgres');
  assert.strictEqual(googleCalls.length, 1, 'a cache hit must not reach Google');
});

// The day's 600 is a ceiling on Google spend, and only a verified venue reaches Google.
test("misses on ids no venue has claimed do not spend the day's badge count", async () => {
  badge.resetBadgeBudget();
  const unknown = await getBadgeRoute('/api/badge/PLACE_NOT_CLAIMED_1.svg');
  assert.strictEqual(unknown.status, 404);
  assert.strictEqual(badge.badgeDaySpent(), 0, 'an unclaimed id spent a unit of the day');
  assert.deepStrictEqual(googleCalls, []);

  dbHandlers.push([/FROM venue_profiles/, () => ({ rows: [{ x: 1 }], rowCount: 1 })]);
  const real = await getBadgeRoute('/api/badge/PLACE_BADGE_DAY.svg');
  assert.strictEqual(real.status, 200);
  assert.strictEqual(badge.badgeDaySpent(), 1, "a verified venue's miss is the one that counts");
});

test('a spent day still refuses before the Postgres lookup, with the paused badge', async () => {
  badge.resetBadgeBudget();
  for (let i = 0; i < badge.BADGE_DAILY; i++) assert.strictEqual(badge.chargeBadgeDay(), true);
  assert.strictEqual(badge.chargeBadgeDay(), false);
  const res = await getBadgeRoute('/api/badge/PLACE_AFTER_SPENT.svg');
  assert.strictEqual(res.status, 429);
  assert.match(res.body, /Live status paused/);
  assert.deepStrictEqual(queries, [], 'a spent day still bought a Postgres lookup');
  badge.resetBadgeBudget();
});

test('one address cannot walk the badge surface without limit', () => {
  badge.resetBadgeBudget();
  const req = { ip: '198.51.100.9' };
  let allowed = 0;
  for (let i = 0; i < badge.BADGE_IP_HOURLY + 40; i++) if (badge.allowBadgeMiss(req)) allowed++;
  assert.strictEqual(allowed, badge.BADGE_IP_HOURLY,
    'the per-address hourly gate on badge misses is not holding');
  // A refusal consumes nothing, so a different address is unaffected.
  assert.strictEqual(badge.allowBadgeMiss({ ip: '203.0.113.4' }), true);
  badge.resetBadgeBudget();
});

test('the badge cache is bounded and evicts to a low-water mark', () => {
  badge.resetBadgeBudget();
  for (let i = 0; i < badge.BADGE_CACHE_MAX + 300; i++) badge.setBadge(`PLACE_BOUND_${i}`, '<svg/>');
  assert.ok(badge.cacheSize() <= badge.BADGE_CACHE_MAX,
    `badge cache holds ${badge.cacheSize()}, ceiling is ${badge.BADGE_CACHE_MAX}`);
  assert.ok(badge.cacheSize() >= badge.BADGE_CACHE_LOW_WATER,
    'evicting past the low-water mark makes every later write pay a full scan');
  badge.resetBadgeBudget();
});

// routes/venueSearch.js — venueCache, and the cap as an inequality THE EXPLOIT.

const venueSearchRouter = require('../routes/venueSearch');
const vs = venueSearchRouter.__test;

test('one account\'s entire Places allowance cannot flush the shared venue cache', () => {
  // Every write here is one charged unit, so an account's writes ARE its allowance.
  const oneAccountPerDay = vs.PER_USER_HOURLY * 24;
  assert.ok(oneAccountPerDay < vs.VENUE_CACHE_MAX,
    `one account can write ${oneAccountPerDay} entries a day against a cache of `
    + `${vs.VENUE_CACHE_MAX}; raise VENUE_CACHE_MAX or lower PER_USER_HOURLY`);

  vs.clearVenueCache();
  const victim = 'search:oakwood bars|39.74,-104.98';
  vs.setCache(victim, { venues: [] });
  for (let i = 0; i < oneAccountPerDay; i++) vs.setCache(`search:walk-${i}|`, { venues: [] });
  assert.ok(vs.getCached(victim),
    'a single account walked the free-text key space and flushed everybody else\'s cache');
  vs.clearVenueCache();
});

test('the venue cache still evicts, to a low-water mark, once the budget could not have paid for it', () => {
  vs.clearVenueCache();
  for (let i = 0; i < vs.VENUE_CACHE_MAX + 200; i++) vs.setCache(`search:bound-${i}|`, { venues: [] });
  assert.ok(vs.venueCacheSize() <= vs.VENUE_CACHE_MAX,
    `venue cache holds ${vs.venueCacheSize()}, ceiling is ${vs.VENUE_CACHE_MAX}`);
  assert.ok(vs.venueCacheSize() >= vs.VENUE_CACHE_LOW_WATER,
    'evicting to exactly the ceiling makes a full cache sort itself on every write');
  vs.clearVenueCache();
});

// utils/placesBudget.js — a caller dimension on the doors with no caller THE FINDING,
// restated.

test('every unauthenticated Places door has a daily sub-ceiling under the shared day', () => {
  assert.ok(badge.BADGE_DAILY < badge.GLOBAL_DAILY,
    `BADGE_DAILY (${badge.BADGE_DAILY}) must sit under GLOBAL_DAILY (${badge.GLOBAL_DAILY})`);
  const PHOTO_DAILY = require('../services/photoStore').PHOTO_FETCH_BURST_PER_DAY;
  assert.ok(PHOTO_DAILY < vs.GLOBAL_DAILY,
    `the photo proxy's daily brake (${PHOTO_DAILY}) must sit under GLOBAL_DAILY `
    + `(${vs.GLOBAL_DAILY}); a sub-ceiling above its ceiling never binds`);

  // The public demo's own leg is declared inline in routes/publicCrowd.js. Read
  // it rather than retyping it, so this stays true if it moves.
  const demoSrc = readSrc('routes', 'publicCrowd.js');
  const demoLeg = demoSrc.match(/dayCount\s*>=\s*(\d+)/);
  assert.ok(demoLeg, 'routes/publicCrowd.js no longer declares a daily demo leg');
  const DEMO_DAILY = Number(demoLeg[1]);
  assert.ok(DEMO_DAILY < vs.GLOBAL_DAILY);

  // And together they cannot take the whole invoice.
  const unauthenticatedTotal = badge.BADGE_DAILY + PHOTO_DAILY + DEMO_DAILY;
  assert.ok(unauthenticatedTotal < vs.GLOBAL_DAILY,
    `the three unauthenticated doors can together spend ${unauthenticatedTotal} of a `
    + `${vs.GLOBAL_DAILY}-call day, which leaves the signed-in product nothing`);
});

test('the Vision spend counter has no unauthenticated door for a per-IP budget to cover', () => {
  // Adding one would make the inventory row LOOK closed while changing nothing, which is
  // the failure the inventory exists to prevent.
  const visionCallers = [];
  for (const dir of ['routes', 'utils', 'services', 'sockets']) {
    for (const f of fs.readdirSync(path.join(BACKEND, dir)).filter((n) => n.endsWith('.js'))) {
      const src = readSrc(dir, f);
      if (/allowVisionCall\s*\(/.test(src) && f !== 'visionBudget.js') visionCallers.push(`${dir}/${f}`);
    }
  }
  assert.deepStrictEqual(visionCallers, ['utils/moderation.js'],
    'a new caller of allowVisionCall appeared; re-ask whether it has an account behind it '
    + 'before trusting the visionBudget inventory row');

  // And every door into moderateImage is authenticated.
  const doors = [];
  for (const dir of ['routes', 'sockets']) {
    for (const f of fs.readdirSync(path.join(BACKEND, dir)).filter((n) => n.endsWith('.js'))) {
      const src = readSrc(dir, f);
      if (/moderateImage\s*\(/.test(src)) doors.push([`${dir}/${f}`, src]);
    }
  }
  assert.ok(doors.length >= 3, 'the moderateImage scan found almost nothing, so it is broken');
  for (const [name, src] of doors) {
    assert.ok(/authenticate/.test(src),
      `${name} reaches billed Cloud Vision without an authenticated identity; the visionBudget `
      + 'row\'s "no unauthenticated door" argument no longer holds');
  }
});
