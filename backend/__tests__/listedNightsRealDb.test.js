// The weekly nights and one-date events read off venues' own pages (data/weeklyNights.json,
// data/listedDays.json): on a place's card, near a person, and in the account of a venue that joins.
// Run: node --test (from backend/)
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

const PG_PORT = pickEmbeddedPgPort('listedNightsRealDb');
const DB_NAME = 'flock_listed_nights_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-listed-nights';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;
delete process.env.VENUE_BILLING_ENABLED;

// The list, read this morning, with its nights set by how far off they are, so the suite reads the
// same on any day of the week.
const DAY_MS = 24 * 60 * 60 * 1000;
const dayAhead = (n) => new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10);
const weekdayAhead = (n) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.now() + n * DAY_MS).getUTCDay()];
const HOLIDAY = dayAhead(4);
const spot = (n) => [40.6 + n / 100, -75.4];
const BALTIMORE = [39.287, -76.609];
const LISTED = {
  corner: ['ChIJlistedCorner00001', 'Corner Pub', 'Bethlehem', ...spot(2), [[weekdayAhead(3), '20:00', 'Karaoke night'], [weekdayAhead(2), '19:00', 'Trivia night']]],
  mill: ['ChIJlistedMill0000001', 'Mill House', 'Allentown', ...spot(5), [[weekdayAhead(2), '18:30', 'Music bingo']]],
  harbor: ['ChIJlistedHarbor00001', 'Harbor Bar', 'Baltimore', ...BALTIMORE, [[weekdayAhead(2), '19:00', 'Trivia night']]],
  holiday: ['ChIJlistedHoliday0001', 'Holiday Inn Lounge', 'Easton', ...spot(3), [[weekdayAhead(4), '19:00', 'Live music']]],
  later: ['ChIJlistedLater000001', 'Later Lounge', 'Easton', ...spot(3), [[weekdayAhead(5), '19:00', 'Quizzo', dayAhead(12)]]],
  season: ['ChIJlistedSeason00001', 'Season Rink', 'Dover', 39.158, -75.524, [[weekdayAhead(2), '19:00', 'Ice skating', '', dayAhead(9)], [weekdayAhead(4), '19:00', 'Student night', '', dayAhead(4)]]],
  joiner: ['ChIJlistedJoiner00001', 'Joiner Tap Room', 'Easton', ...spot(1), [[weekdayAhead(2), '19:00', 'Trivia night'], [weekdayAhead(5), '21:00', 'Karaoke night']]],
  busy: ['ChIJlistedBusy0000001', 'Busy Tap Room', 'Easton', ...spot(1), [[weekdayAhead(2), '18:00', 'Trivia night']]],
};
// More places than the Nest is sent, all of them on the same evening, and a last one a day later.
const BOSTON = [42.36, -71.06];
const CROWD = [
  ...Array.from({ length: 45 }, (_, i) => [`ChIJcrowdEarly0000${100 + i}`, `Early Bar ${i}`, 'Boston', ...BOSTON, [[weekdayAhead(2), '19:00', 'Trivia night']]]),
  ...Array.from({ length: 45 }, (_, i) => [`ChIJcrowdWine00000${100 + i}`, `Wine Bar ${i}`, 'Boston', ...BOSTON, [[weekdayAhead(2), '22:00', 'Wine bingo']]]),
  ['ChIJcrowdLater0000001', 'Next Day Hall', 'Boston', 42.4, -71.06, [[weekdayAhead(3), '19:00', 'Open mic night']]],
];
// What is on for one date: at a place with weekly nights as well, at one with nothing else, and one
// whose date has gone.
const ONCE = {
  both: ['ChIJlistedHarbor00001', 'Harbor Gala', 'Baltimore', ...BALTIMORE, [['21:00', "New Year's Eve party"]]],
  only: ['ChIJlistedOnce0000001', 'Once Hall', 'Dover, NJ', 40.884, -74.562, [['17:00', "New Year's Eve dinner"], ['21:00', "New Year's Eve party, 21+"]]],
  gone: ['ChIJlistedGone0000001', 'Gone Hall', 'Dover, NJ', 40.884, -74.562, [['20:00', 'Halloween party']]],
};
const stub = (name, exports) => {
  const file = require.resolve(name);
  require.cache[file] = { id: file, filename: file, loaded: true, children: [], paths: [], exports };
};
stub('../data/weeklyNights.json', { read: dayAhead(0), off: [HOLIDAY], places: [...Object.values(LISTED), ...CROWD] });
stub('../data/listedDays.json', { days: [{ date: dayAhead(-3), places: [ONCE.gone] }, { date: dayAhead(4), places: [ONCE.both, ONCE.only] }] });
const { listedNightsAt, GOOD_FOR_DAYS } = require('../services/listedNights');
const { nightsNear } = require('../services/nightsNear');
const { startOfEvent } = require('../utils/venueEventDate');

let pg;
let pool;
let dataDir;
let server;
let base;
let signUserToken;
let decideVenueClaim;
let seq = 0;

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-listed-nights-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'listedNightsRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);
  ({ signUserToken } = require('../middleware/auth'));
  ({ decideVenueClaim } = require('../services/venueClaimDecision'));
  const app = express();
  app.use(express.json());
  app.set('io', null);
  app.use('/api/venue-dashboard', require('../routes/venueDashboard'));
  app.use('/api/venues', require('../routes/venueSearch'));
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
  removeTempDir(dataDir, 'listedNightsRealDb');
});

async function user(name, { role = 'user', dob = null } = {}) {
  seq += 1;
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, role, date_of_birth) VALUES ($1, 'x', $2, true, $3, $4) RETURNING *`,
    [`listed${seq}.${Date.now()}@example.com`, name, role, dob]
  );
  return { ...u, token: signUserToken(u) };
}

async function venue(name, placeId, { verified = true, at = null } = {}) {
  const owner = await user(name, { role: 'venue_owner' });
  const { rows: [profile] } = await pool.query(
    `INSERT INTO venue_profiles (user_id, business_name, google_place_id, verified, verification_requested_at)
     VALUES ($1, $2, $3, $4, NOW()) RETURNING id`,
    [owner.id, name, placeId, verified]
  );
  if (at) await pool.query('INSERT INTO venue_place_spots (google_place_id, latitude, longitude, located_at) VALUES ($1, $2, $3, NOW())', [placeId, ...at]);
  return { ...owner, profileId: profile.id };
}

const event = (owner, placeId, title, date, extra = {}) => pool.query(
  `INSERT INTO venue_events (venue_user_id, google_place_id, title, event_date, event_time, repeats_weekly) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
  [owner.id, placeId, title, date, extra.time ?? '19:00', extra.weekly ?? false]
).then(({ rows }) => rows[0].id);

async function call(method, url, who, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${who.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* empty body */ }
  return { status: res.status, body: json };
}
async function card(who, placeId) {
  const r = await call('GET', `/api/venue-dashboard/public-events/${placeId}`, who);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body.events;
}
async function near(who, [lat, lng] = [40.6, -75.4]) {
  const r = await call('GET', `/api/venues/nights?lat=${lat}&lng=${lng}`, who);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body.nights;
}
const eventsOf = (owner) => pool.query('SELECT * FROM venue_events WHERE venue_user_id = $1 ORDER BY event_date, id', [owner.id]).then(({ rows }) => rows);
const verify = (owner, placeId, verified = true) => decideVenueClaim({ verified, profileId: owner.profileId, moderatorId: null, reviewedPlaceId: placeId });

test('a place nobody runs on Flock shows its listed nights on its card, soonest first', async () => {
  const viewer = await user('Viewer');
  assert.deepStrictEqual(await card(viewer, LISTED.corner[0]), [
    { id: `listed:${LISTED.corner[0]}:${weekdayAhead(2)}:19:00`, title: 'Trivia night', event_date: dayAhead(2), event_time: '7 PM', starts_at: '19:00', repeats_weekly: true },
    { id: `listed:${LISTED.corner[0]}:${weekdayAhead(3)}:20:00`, title: 'Karaoke night', event_date: dayAhead(3), event_time: '8 PM', starts_at: '20:00', repeats_weekly: true },
  ]);
  assert.deepStrictEqual(await card(viewer, 'ChIJnobodyListed00001'), []);
  assert.deepStrictEqual((await card(viewer, LISTED.mill[0])).map((e) => e.event_time), ['6:30 PM']);
});

test('a listed night that is wrong can be reported, and the report says which one it is', async () => {
  const viewer = await user('Viewer');
  const [trivia, karaoke] = await card(viewer, LISTED.corner[0]);
  const report = (contentId, extra = {}) => call('POST', '/api/reports', viewer, { content_type: 'venue_event', content_id: contentId, reason: 'other', ...extra });
  const filed = () => pool.query('SELECT content_type, content_id, reported_user_id, details FROM content_reports WHERE reporter_id = $1 ORDER BY id', [viewer.id]).then(({ rows }) => rows);

  const first = await report(trivia.id, { details: 'They stopped doing this' });
  assert.strictEqual(first.status, 201, JSON.stringify(first.body));
  assert.strictEqual((await report(trivia.id)).body.report.id, first.body.report.id);
  assert.strictEqual((await report(karaoke.id)).status, 201);
  const day = (n) => new Date(Date.now() + n * DAY_MS).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  assert.deepStrictEqual(await filed(), [
    { content_type: 'venue_event', content_id: null, reported_user_id: null, details: `Listed night: Trivia night, ${day(2)} 7 PM, Corner Pub, Bethlehem\n\nThey stopped doing this` },
    { content_type: 'venue_event', content_id: null, reported_user_id: null, details: `Listed night: Karaoke night, ${day(3)} 8 PM, Corner Pub, Bethlehem` },
  ]);

  for (const made of [`listed:${LISTED.corner[0]}:${weekdayAhead(2)}:23:00`, 'listed:nowhere:tue:19:00', 'listed:', ['listed:x']]) {
    assert.strictEqual((await report(made)).status, 400, String(made));
  }
  assert.strictEqual((await call('POST', '/api/reports', viewer, { content_type: 'dm', content_id: trivia.id, reason: 'other' })).status, 400);
  assert.strictEqual((await filed()).length, 2);
});

test('a night skips a holiday, waits for its first date, and goes when the list is old', () => {
  assert.strictEqual(listedNightsAt(LISTED.holiday[0])[0].event_date, dayAhead(11));
  assert.strictEqual(listedNightsAt(LISTED.later[0])[0].event_date, dayAhead(12));
  assert.strictEqual(listedNightsAt(LISTED.corner[0], new Date(Date.now() + (GOOD_FOR_DAYS - 2) * DAY_MS)).length, 2);
  assert.deepStrictEqual(listedNightsAt(LISTED.corner[0], new Date(Date.now() + (GOOD_FOR_DAYS + 1) * DAY_MS)), []);
});

test('a weekly night says its following date only where that is not simply a week later', () => {
  const next = (place, n, title) => {
    const night = listedNightsAt(place[0], new Date(`${dayAhead(n)}T20:00:00Z`)).find((e) => e.title === title);
    return [night.event_date, night.next_date];
  };
  assert.deepStrictEqual(next(LISTED.corner, 0, 'Trivia night'), [dayAhead(2), undefined]);
  // Its last date, and a date with none of the season left after it.
  assert.deepStrictEqual(next(LISTED.season, 0, 'Ice skating'), [dayAhead(2), undefined]);
  assert.deepStrictEqual(next(LISTED.season, 5, 'Ice skating'), [dayAhead(9), null]);
  assert.strictEqual(listedNightsAt(ONCE.only[0])[0].next_date, undefined);
});

test('a night of a season is over after its last date, and when its last date is a holiday', () => {
  const on = (n) => listedNightsAt(LISTED.season[0], new Date(Date.parse(dayAhead(n)) + 15 * 60 * 60 * 1000)).map((e) => [e.title, e.event_date]);
  assert.deepStrictEqual([0, 3, 9, 10].map(on), [[['Ice skating', dayAhead(2)]], [['Ice skating', dayAhead(9)]], [['Ice skating', dayAhead(9)]], []]);
});

test('what is on for one date shows until that date has gone, a holiday or not', async () => {
  const viewer = await user('Viewer');
  assert.deepStrictEqual((await card(viewer, ONCE.both[0])).map((e) => [e.id, e.title, e.event_date, e.event_time, e.repeats_weekly]), [
    [`listed:${ONCE.both[0]}:${weekdayAhead(2)}:19:00`, 'Trivia night', dayAhead(2), '7 PM', true],
    [`listed:${ONCE.both[0]}:${dayAhead(4)}:21:00`, "New Year's Eve party", dayAhead(4), '9 PM', undefined],
  ]);
  assert.deepStrictEqual(await card(viewer, ONCE.gone[0]), []);
  const at = (n) => listedNightsAt(ONCE.only[0], new Date(Date.parse(dayAhead(4)) + n * 60 * 60 * 1000)).length;
  assert.deepStrictEqual([at(0), at(35), at(37)], [2, 2, 0]);

  // One with an age limit of 21 only reaches somebody we know is.
  const adult = await user('Adult', { dob: `${new Date().getUTCFullYear() - 30}-01-01` });
  const titles = async (who) => [(await card(who, ONCE.only[0])).map((e) => e.title), (await near(who, [40.9, -74.6])).map((n) => [n.name, n.title, n.event_date])];
  assert.deepStrictEqual(await titles(viewer), [["New Year's Eve dinner"], [['Once Hall', "New Year's Eve dinner", dayAhead(4)]]]);
  assert.deepStrictEqual((await titles(adult))[0], ["New Year's Eve dinner", "New Year's Eve party, 21+"]);

  const [dinner] = await card(viewer, ONCE.only[0]);
  assert.strictEqual((await call('POST', '/api/reports', viewer, { content_type: 'venue_event', content_id: dinner.id, reason: 'other' })).status, 201);
  const { rows: [filed] } = await pool.query('SELECT details FROM content_reports WHERE reporter_id = $1', [viewer.id]);
  assert.strictEqual(filed.details, `Listed night: New Year's Eve dinner, ${dayAhead(4)} 5 PM, Once Hall, Dover, NJ`);
});

test('once a venue is verified only its own events show, and an unchecked claim changes nothing', async () => {
  const viewer = await user('Viewer');
  const owner = await venue('Corner Pub', LISTED.corner[0], { verified: false });
  assert.strictEqual((await card(viewer, LISTED.corner[0])).length, 2);
  await pool.query('UPDATE venue_profiles SET verified = true WHERE id = $1', [owner.profileId]);
  assert.deepStrictEqual(await card(viewer, LISTED.corner[0]), []);
  assert.deepStrictEqual((await near(viewer)).filter((n) => n.place_id === LISTED.corner[0]), []);
  await pool.query('UPDATE users SET is_banned = true WHERE id = $1', [owner.id]);
  assert.strictEqual((await card(viewer, LISTED.corner[0])).length, 2);
  await pool.query('DELETE FROM venue_profiles WHERE id = $1', [owner.profileId]);
});

test('near a point: the soonest day first, then the nearest, then the earliest, within the week and the distance', async () => {
  const viewer = await user('Viewer');
  const nights = await near(viewer);
  assert.deepStrictEqual(nights.map((n) => [n.name, n.town, n.title, n.event_date, n.starts_at]), [
    ['Busy Tap Room', 'Easton', 'Trivia night', dayAhead(2), '18:00'],
    ['Joiner Tap Room', 'Easton', 'Trivia night', dayAhead(2), '19:00'],
    ['Corner Pub', 'Bethlehem', 'Trivia night', dayAhead(2), '19:00'],
    ['Mill House', 'Allentown', 'Music bingo', dayAhead(2), '18:30'],
    ['Corner Pub', 'Bethlehem', 'Karaoke night', dayAhead(3), '20:00'],
    ['Joiner Tap Room', 'Easton', 'Karaoke night', dayAhead(5), '21:00'],
  ]);
  assert.deepStrictEqual(Object.keys(nights[0]).sort(), ['event_date', 'event_time', 'name', 'place_id', 'repeats_weekly', 'starts_at', 'title', 'town']);
  assert.deepStrictEqual((await near(viewer, BALTIMORE)).map((n) => [n.name, n.title]), [['Harbor Bar', 'Trivia night'], ['Harbor Bar', "New Year's Eve party"]]);
  assert.deepStrictEqual(await near(viewer, [34.05, -118.24]), []);
});

test('what has begun, or is not for this person, leaves its place to what is still to come', async () => {
  const [lat, lng] = BOSTON;
  const at = (hour) => new Date(startOfEvent({ event_date: dayAhead(2), starts_at: hour }, 'America/New_York'));
  const names = async (hour, over21) => [...new Set((await nightsNear({ lat, lng }, { now: at(hour), over21 })).map((n) => n.name.replace(/ \d+$/, '')))];
  assert.deepStrictEqual(await names('18:59', false), ['Early Bar']);
  assert.deepStrictEqual(await names('19:00', false), ['Next Day Hall']);
  assert.deepStrictEqual(await names('19:00', true), ['Wine Bar']);
  assert.deepStrictEqual(await names('22:30', true), ['Next Day Hall']);
  // Before seven in the morning the evening before still counts as a day to come, and it is over.
  const nextMorning = new Date(startOfEvent({ event_date: dayAhead(3), starts_at: '05:30' }, 'America/New_York'));
  assert.deepStrictEqual([...new Set((await nightsNear({ lat, lng }, { now: nextMorning, over21: true })).map((n) => n.name))], ['Next Day Hall']);
});

test('a point that is not one is refused, and so is a visitor with no account', async () => {
  const viewer = await user('Viewer');
  for (const query of ['', '?lat=40.6', '?lat=abc&lng=1', '?lat=91&lng=1', '?lat=40&lat=41&lng=-75']) {
    assert.strictEqual((await call('GET', `/api/venues/nights${query}`, viewer)).status, 400, query);
  }
  assert.strictEqual((await call('GET', '/api/venues/nights?lat=40.6&lng=-75.4', null)).status, 401);
});

test("a verified venue's own events are near people too, by the same rules as its card", async () => {
  const viewer = await user('Viewer');
  const adult = await user('Adult', { dob: `${new Date().getUTCFullYear() - 30}-01-01` });
  const placeId = 'ChIJownedLanes0000001';
  const owner = await venue('Main Street Lanes', placeId, { at: [40.601, -75.4] });
  const league = await event(owner, placeId, 'League night', dayAhead(1), { weekly: true });
  await event(owner, placeId, 'Bourbon tasting', dayAhead(1), { time: '20:00' });
  await event(owner, placeId, 'Next month', dayAhead(30));
  const mine = (nights) => nights.filter((n) => n.place_id === placeId);

  const [first] = await near(viewer);
  assert.deepStrictEqual(first, {
    title: 'League night', event_date: dayAhead(1), event_time: '19:00', starts_at: '19:00', repeats_weekly: true, place_id: placeId, name: 'Main Street Lanes',
  });
  assert.deepStrictEqual(mine(await near(viewer)).map((n) => n.title), ['League night']);
  assert.deepStrictEqual(mine(await near(adult)).map((n) => n.title), ['League night', 'Bourbon tasting']);

  const reported = await call('POST', '/api/reports', viewer, { content_type: 'venue_event', content_id: league, reason: 'spam' });
  assert.ok(reported.status < 300, JSON.stringify(reported.body));
  assert.deepStrictEqual(mine(await near(viewer)), []);
  assert.strictEqual(mine(await near(adult)).length, 2);

  // Where it is comes from Google and is kept for 30 days.
  await pool.query(`UPDATE venue_place_spots SET located_at = NOW() - INTERVAL '31 days' WHERE google_place_id = $1`, [placeId]);
  assert.deepStrictEqual(mine(await near(adult)), []);
});

test('a listed venue that is verified starts with its nights as its own', async () => {
  const viewer = await user('Viewer');
  const placeId = LISTED.joiner[0];
  const owner = await venue('The Joiner', placeId, { verified: false });
  await verify(owner, placeId, false);
  assert.deepStrictEqual(await eventsOf(owner), []);

  await pool.query('UPDATE venue_profiles SET verification_requested_at = NOW() WHERE id = $1', [owner.profileId]);
  const row = await verify(owner, placeId);
  assert.strictEqual(row.verified, true);
  const given = await eventsOf(owner);
  assert.deepStrictEqual(given.map((e) => [e.title, e.event_date, e.event_time, e.repeats_weekly, e.capacity, e.google_place_id]), [
    ['Trivia night', dayAhead(2), '7 PM', true, null, placeId],
    ['Karaoke night', dayAhead(5), '9 PM', true, null, placeId],
  ]);
  assert.deepStrictEqual((await card(viewer, placeId)).map((e) => [e.id, e.title, e.starts_at]), given.map((e, i) => [e.id, e.title, ['19:00', '21:00'][i]]));
  // Still near people, under the name it goes by here, in its listed town until its spot is on file.
  assert.deepStrictEqual((await near(viewer)).filter((n) => n.place_id === placeId).map((n) => [n.name, n.town, n.title]), [
    ['The Joiner', 'Easton', 'Trivia night'], ['The Joiner', 'Easton', 'Karaoke night'],
  ]);

  // Its owner's to change and delete, and never given twice.
  const edited = await call('PUT', `/api/venue-dashboard/events/${given[0].id}`, owner, { title: 'Team trivia' });
  assert.strictEqual(edited.status, 200, JSON.stringify(edited.body));
  for (const e of given) assert.strictEqual((await call('DELETE', `/api/venue-dashboard/events/${e.id}`, owner)).status, 200);
  await verify(owner, placeId);
  assert.deepStrictEqual(await card(viewer, placeId), []);
});

test('what is on for one date is given once, and does not repeat', async () => {
  const owner = await venue('Harbor Bar', ONCE.both[0], { verified: false });
  await verify(owner, ONCE.both[0]);
  assert.deepStrictEqual((await eventsOf(owner)).map((e) => [e.title, e.event_date, e.event_time, e.repeats_weekly]), [
    ['Trivia night', dayAhead(2), '7 PM', true], ["New Year's Eve party", dayAhead(4), '9 PM', false],
  ]);
});

test('the website hears what an owner has changed on a listed place, signed out', async () => {
  const placeId = ONCE.only[0];
  const party = dayAhead(4);
  const heard = async () => {
    const r = await call('GET', '/api/venues/public-nights', null);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body.places.find((p) => p.name === 'Once Hall');
  };
  const owner = await venue('Once Hall Inc', placeId, { verified: false });
  assert.strictEqual(await heard(), undefined);
  await verify(owner, placeId);
  // As listed, one for people of 21 and over included, under the names the lists use.
  assert.deepStrictEqual(await heard(), { name: 'Once Hall', town: 'Dover, NJ', same: [[party, '17:00'], [party, '21:00']], nights: [] });

  const [dinner, ball] = await eventsOf(owner);
  const change = async (id, body) => assert.strictEqual((await call('PUT', `/api/venue-dashboard/events/${id}`, owner, body)).status, 200);
  await change(dinner.id, { eventTime: '6:30 PM' });
  await change(ball.id, { title: 'Champagne party' });
  await event(owner, placeId, 'Open mic', dayAhead(9), { time: '7:30 PM', weekly: true });
  await event(owner, placeId, 'Bourbon tasting', dayAhead(2));
  await event(owner, placeId, 'Doors when we feel like it', dayAhead(2), { time: 'late' });
  assert.deepStrictEqual(await heard(), {
    name: 'Once Hall',
    town: 'Dover, NJ',
    same: [[party, '21:00']],
    nights: [[weekdayAhead(4), '18:30', "New Year's Eve dinner", party, party], [weekdayAhead(9), '19:30', 'Open mic', dayAhead(9)]],
  });

  assert.strictEqual((await call('DELETE', `/api/venue-dashboard/events/${dinner.id}`, owner)).status, 200);
  assert.deepStrictEqual((await heard()).nights.map(([, , name]) => name), ['Open mic']);
  await pool.query('UPDATE users SET is_banned = true WHERE id = $1', [owner.id]);
  assert.strictEqual(await heard(), undefined);
});

test('a venue that has written events keeps only those', async () => {
  const placeId = LISTED.busy[0];
  const owner = await venue('Busy Tap Room', placeId, { verified: false });
  await event(owner, placeId, 'Chili cook-off', dayAhead(6));
  await verify(owner, placeId);
  assert.deepStrictEqual((await eventsOf(owner)).map((e) => e.title), ['Chili cook-off']);
});
