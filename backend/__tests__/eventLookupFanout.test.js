// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const { NO_MODEL } = require('./helpers/trainedModel');

process.env.TICKETMASTER_API_KEY = 'event-fanout-test-key';
process.env.JWT_SECRET = 'event-lookup-fanout-test-secret';

const pool = require('../config/database');
// Baselines, feedback and neighbours are not under test and may not reach a
// real server.
pool.query = async () => ({ rows: [], rowCount: 0 });

const mlPredictor = require('../services/mlPredictor');
const { getNearbyEvents, __resetEventBudget } = mlPredictor._internals;
const charged = () => mlPredictor.eventBudgetStatus().globalUsed;

const VENUE = {
  place_id: 'event-fanout-test-venue',
  name: 'Test Bar',
  types: ['bar'],
  location: { latitude: 40.62, longitude: -75.37 },
};
const WEATHER = { temp: 60, conditions: 'Clear', weatherId: 800 };
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const realFetch = global.fetch;
const realNow = Date.now;
const START = Date.UTC(2026, 11, 18, 18, 5);
let now = START;
let calls = 0;
let asked = []; // the query of each call
let provider = null; // what Ticketmaster does with a call

test.beforeEach(() => {
  now = START;
  calls = 0;
  asked = [];
  Date.now = () => now;
  __resetEventBudget();
  provider = async () => ({ ok: true, status: 200, json: async () => ({}) });
  global.fetch = async (url) => {
    if (!String(url).includes('ticketmaster')) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
    calls += 1;
    asked.push(new URL(String(url)).searchParams);
    return provider(calls);
  };
});
test.afterEach(() => {
  Date.now = realNow;
  global.fetch = realFetch;
});

const strip = async () => {
  calls = 0;
  const out = await mlPredictor.predictHourlyForecast(VENUE, WEATHER, new Date(now).getHours(), 24, new Date(now));
  assert.strictEqual(out.length, 24, 'the strip keeps every hour whatever Ticketmaster does');
  return out;
};
const timeout = async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; };
const status = (code) => async () => ({ ok: false, status: code, json: async () => ({}) });
const listing = (events) => async () => ({ ok: true, status: 200, json: async () => ({ _embedded: { events } }) });
const show = (name, start, extra = {}) => ({
  name,
  dates: { start, ...extra },
  _embedded: { venues: [{ location: { latitude: '40.62', longitude: '-75.37' } }] },
});
const at = (ms) => ({ dateTime: new Date(ms).toISOString() });
const eventAt = (ms) => getNearbyEvents(40.62, -75.37, new Date(ms));

test('a strip built after the last answers expired asks once, like the first one', { skip: NO_MODEL }, async () => {
  await strip();
  assert.strictEqual(calls, 1, 'a first strip is one wide call');
  now += 150 * MINUTE;
  const later = await strip();
  assert.strictEqual(calls, 1, `an expired answer is not one the prefetch may skip: ${calls} calls`);
  assert.ok(later.every((h) => h.eventsObserved === true), 'and every hour was checked');
});

test('the same 24 hours, asked again after an hour, are bought again and not kept', { skip: NO_MODEL }, async () => {
  // The clock moves and the strip does not, so every hour is one the first
  // strip already answered.
  const base = new Date(now);
  const sameStrip = () => mlPredictor.predictHourlyForecast(VENUE, WEATHER, base.getHours(), 24, base);
  await sameStrip();
  const eight = START + 8 * HOUR;
  assert.strictEqual((await eventAt(eight)).hasEvent, false);
  now += 61 * MINUTE;
  provider = listing([show('Added since', at(eight))]);
  calls = 0;
  await sameStrip();
  assert.strictEqual(calls, 1, 'one wide call replaces all 24');
  assert.strictEqual((await eventAt(eight)).nearestName, 'Added since');
  assert.strictEqual(calls, 1, 'and the hour reads what that call brought');
});

// The three reads a strip makes before its first hour, each held until it is let
// go. `scoring` counts the queries of the hours themselves.
function holdReads() {
  const weatherService = require('../services/weatherService');
  const realHourly = weatherService.getHourlyForecast;
  const realQuery = pool.query;
  const open = {};
  const gates = {};
  for (const name of ['weather', 'events', 'curve']) gates[name] = new Promise((resolve) => { open[name] = resolve; });
  const held = { out: new Set(), scoring: 0 };
  const hold = async (name, answer) => { held.out.add(name); await gates[name]; return answer; };
  weatherService.getHourlyForecast = () => hold('weather', null);
  provider = () => hold('events', { ok: true, status: 200, json: async () => ({}) });
  pool.query = async (sql) => {
    const text = String(sql && sql.text ? sql.text : sql);
    if (/^\s*SELECT day_of_week[^$]*WHERE google_place_id = \$1\s*$/.test(text)) return hold('curve', { rows: [], rowCount: 0 });
    held.scoring += 1;
    return { rows: [], rowCount: 0 };
  };
  held.allOut = async () => {
    for (let i = 0; i < 200 && held.out.size < 3; i += 1) await new Promise((r) => { setTimeout(r, 5); });
    return [...held.out].sort();
  };
  held.letGo = (...names) => names.forEach((n) => open[n]());
  held.restore = () => {
    held.letGo('weather', 'events', 'curve');
    weatherService.getHourlyForecast = realHourly;
    pool.query = realQuery;
  };
  return held;
}

test('a strip asks for its weather, its events and its curve together, and scores when all three are in', { skip: NO_MODEL }, async () => {
  for (const last of ['weather', 'events', 'curve']) {
    __resetEventBudget();
    const held = holdReads();
    try {
      const venue = { ...VENUE, place_id: `ChIJeventFanoutTogether_${last}` };
      const done = mlPredictor.predictHourlyForecast(venue, WEATHER, new Date(now).getHours(), 24, new Date(now));
      assert.deepStrictEqual(await held.allOut(), ['curve', 'events', 'weather'], 'none waits for another');
      held.letGo(...['weather', 'events', 'curve'].filter((n) => n !== last));
      await new Promise((r) => { setTimeout(r, 30); });
      assert.strictEqual(held.scoring, 0, `an hour was scored before the ${last} was in`);
      held.letGo(last);
      assert.strictEqual((await done).length, 24);
      assert.ok(held.scoring > 0, 'and scoring is what is counted');
    } finally {
      held.restore();
    }
  }
});

test('strips built side by side on one street share one wide call', { skip: NO_MODEL }, async () => {
  const spent = charged();
  const doors = [1, 2, 3, 4, 5].map((i) => ({
    ...VENUE, place_id: `event-fanout-door-${i}`, location: { latitude: 40.62 + i / 10000, longitude: -75.37 },
  }));
  const strips = await Promise.all(doors.map((v) => mlPredictor.predictHourlyForecast(
    v, WEATHER, new Date(now).getHours(), 24, new Date(now))));
  assert.strictEqual(calls, 1, `five venues, one street, ${calls} calls`);
  assert.strictEqual(charged(), spent + 1, 'and one charge');
  assert.ok(strips.every((s) => s.length === 24 && s.every((h) => h.eventsObserved === true)));
});

test('another street at the same moment is another question', { skip: NO_MODEL }, async () => {
  const far = { ...VENUE, place_id: 'event-fanout-far', location: { latitude: 41.2, longitude: -75.37 } };
  await Promise.all([VENUE, far].map((v) => mlPredictor.predictHourlyForecast(
    v, WEATHER, new Date(now).getHours(), 24, new Date(now))));
  assert.strictEqual(calls, 2);
  assert.deepStrictEqual(asked.map((q) => q.get('latlong')).sort(), ['40.62,-75.37', '41.2,-75.37']);
});

test('an account with no budget left is not what the others wait for', async () => {
  const { allowEventFetch, prefetchEventRange } = mlPredictor._internals;
  while (allowEventFetch(4242)) { /* spend the account's hour */ }
  await Promise.all([
    prefetchEventRange(40.62, -75.37, START, 24, 4242),
    prefetchEventRange(40.62, -75.37, START, 24, 4343),
  ]);
  assert.strictEqual(calls, 1, 'the second account buys the list');
  assert.strictEqual((await eventAt(START + 8 * HOUR)).observed, true);
  assert.strictEqual(calls, 1, 'and its hours are in hand');
});

test('a strip missing other hours does not wait for this one\'s', async () => {
  const { prefetchEventRange } = mlPredictor._internals;
  // Hours 5 to 8 are in hand when the first strip asks, and expire while its
  // call is out. The second strip has the same first and last hour.
  for (const h of [5, 6, 7, 8]) await eventAt(START + h * HOUR);
  now += 59 * MINUTE;
  calls = 0;
  let answer;
  const out = new Promise((resolve) => { answer = resolve; });
  provider = async () => { await out; return { ok: true, status: 200, json: async () => ({}) }; };
  const first = prefetchEventRange(40.62, -75.37, START, 24);
  now += 2 * MINUTE;
  const second = prefetchEventRange(40.62, -75.37, START, 24);
  answer();
  await Promise.all([first, second]);
  assert.strictEqual(calls, 2, 'two wide calls');
  await eventAt(START + 6 * HOUR);
  assert.strictEqual(calls, 2, 'and no hour is left to ask for itself');
});

test('side by side while Ticketmaster is down, they share that too', { skip: NO_MODEL }, async () => {
  provider = timeout;
  await Promise.all([1, 2, 3, 4, 5].map((i) => mlPredictor.predictHourlyForecast(
    { ...VENUE, place_id: `event-fanout-down-${i}` }, WEATHER, new Date(now).getHours(), 24, new Date(now))));
  assert.strictEqual(calls, 2, 'the wide call and one hour, for all five');
  now += MINUTE;
  provider = listing([]);
  await strip();
  assert.strictEqual(calls, 1, 'and the failed call is not still being waited for');
});

test('answers still in hand are not bought again', async () => {
  await strip();
  now += 20 * MINUTE;
  await strip();
  assert.strictEqual(calls, 0, 'the same 24 hours, 20 minutes later, are all in the cache');
});

test('while Ticketmaster is not answering, one strip asks twice and not 25 times', { skip: NO_MODEL }, async () => {
  for (const [name, down, reason] of [
    ['a timeout', timeout, 'timeout'],
    ['a 503', status(503), 'provider_error'],
    ['a rate limit', status(429), 'provider_error'],
  ]) {
    __resetEventBudget();
    provider = down;
    const out = await strip();
    assert.strictEqual(calls, 2, `${name}: the wide call and one hour, ${calls} calls`);
    for (const h of out) {
      assert.strictEqual(h.eventsObserved, false, `${name}: an unchecked street is never called empty`);
      assert.strictEqual(h.eventsUnavailableReason, reason);
    }
    const spent = charged();
    await strip();
    assert.strictEqual(calls, 0, `${name}: the next card in the same minute does not ask`);
    assert.strictEqual(charged(), spent, `${name}: and a question nobody asked is charged to nobody`);
  }
});

test('a minute later one call tests it: a failure closes it again, an answer opens it', { skip: NO_MODEL }, async () => {
  provider = timeout;
  await strip();
  now += MINUTE;
  await strip();
  assert.strictEqual(calls, 1, 'still down: one call finds out');
  now += MINUTE;
  provider = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const back = await strip();
  assert.strictEqual(calls, 1, 'back: the strip is one wide call again');
  assert.ok(back.every((h) => h.eventsObserved === true));
  // The answer cleared the count, so the next single failure is a first one.
  provider = timeout;
  calls = 0;
  await getNearbyEvents(31, -80, new Date(now));
  await getNearbyEvents(32, -80, new Date(now));
  assert.strictEqual(calls, 2, 'one failure after a recovery does not stop the next venue');
});

test('one dropped call does not cost the strip its events', { skip: NO_MODEL }, async () => {
  provider = async (n) => {
    if (n === 1) return timeout();
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const spent = charged();
  asked = [];
  const out = await strip();
  assert.ok(out.every((h) => h.eventsObserved === true));
  // All 24 hours, then the first, then the 23 after it, each with the three
  // hours a show from before can run.
  const iso = (h) => new Date(Math.floor(START / HOUR) * HOUR + h * HOUR).toISOString().replace('.000Z', 'Z');
  const ends = (h) => new Date(Math.floor(START / HOUR) * HOUR + h * HOUR - 1000).toISOString().replace('.000Z', 'Z');
  assert.deepStrictEqual(asked.map((q) => [q.get('startDateTime'), q.get('endDateTime')]), [
    [iso(-3), ends(24)], [iso(-3), ends(1)], [iso(-2), ends(24)],
  ]);
  assert.strictEqual(calls, 3, `one hour, then the wide call again, not 24 hours: ${calls} calls`);
  assert.strictEqual(charged(), spent + 3, 'and each was charged');

  // Two strips side by side share those as well.
  __resetEventBudget();
  calls = 0;
  const both = await Promise.all([1, 2].map((i) => mlPredictor.predictHourlyForecast(
    { ...VENUE, place_id: `event-fanout-dropped-${i}` }, WEATHER, new Date(now).getHours(), 24, new Date(now))));
  assert.ok(both.flat().every((h) => h.eventsObserved === true));
  assert.strictEqual(calls, 3);
});

test('a Ticketmaster that only fails the wide question still answers every hour', { skip: NO_MODEL }, async () => {
  asked = [];
  const wide = (q) => Date.parse(q.get('endDateTime')) - Date.parse(q.get('startDateTime')) > 4 * HOUR;
  provider = async () => (wide(asked[asked.length - 1]) ? status(503)() : { ok: true, status: 200, json: async () => ({}) });
  const out = await strip();
  assert.ok(out.every((h) => h.eventsObserved === true));
  assert.strictEqual(calls, 26, 'the wide call twice, then each hour once');
  // Nor is it called down: the next street is asked too.
  assert.strictEqual((await getNearbyEvents(31, -80, new Date(now))).observed, true);
});

test('an hour the dial has just brought is not what the failed strip finds out with', async () => {
  // The card asks for its current hour beside its strip. That answer lands
  // first, then the wide call fails, and goes on failing.
  const { prefetchEventRange } = mlPredictor._internals;
  let fail;
  const held = new Promise((resolve) => { fail = resolve; });
  const wide = (q) => Date.parse(q.get('endDateTime')) - Date.parse(q.get('startDateTime')) > 4 * HOUR;
  asked = [];
  provider = async () => {
    if (!wide(asked[asked.length - 1])) return { ok: true, status: 200, json: async () => ({}) };
    await held;
    return status(503)();
  };
  const seeding = prefetchEventRange(40.62, -75.37, START, 24);
  await eventAt(START);
  fail();
  await seeding;
  for (let h = 0; h < 24; h += 1) {
    assert.strictEqual((await eventAt(START + h * HOUR)).observed, true, `hour ${h}`);
  }
});

test('the second wide call is shared like the first', async () => {
  const { prefetchEventRange } = mlPredictor._internals;
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  let third;
  const isOut = new Promise((resolve) => { third = resolve; });
  provider = async (n) => {
    if (n === 1) return timeout();
    if (n >= 3) { third(); await held; }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const first = prefetchEventRange(40.62, -75.37, START, 24);
  await isOut;
  // The first hour is in hand now, so a strip opened here is missing the same
  // 23 the call that is out will bring.
  const second = prefetchEventRange(40.62, -75.37, START, 24);
  answer();
  await Promise.all([first, second]);
  assert.strictEqual(calls, 3);
});

test('hours another strip brought meanwhile are not bought again after a failure', async () => {
  const { prefetchEventRange } = mlPredictor._internals;
  let fail;
  const out = new Promise((resolve) => { fail = resolve; });
  provider = async (n) => {
    if (n === 1) { await out; return timeout(); }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const short = prefetchEventRange(40.62, -75.37, START, 12);
  await prefetchEventRange(40.62, -75.37, START, 24);
  fail();
  await short;
  assert.strictEqual(calls, 2);
});

test('a strip Ticketmaster rejects is not asked twice as a strip', { skip: NO_MODEL }, async () => {
  provider = async (n) => (n === 1 ? status(400)() : { ok: true, status: 200, json: async () => ({}) });
  asked = [];
  const out = await strip();
  assert.ok(out.every((h) => h.eventsObserved === true));
  assert.strictEqual(calls, 25, 'the wide call, then each hour for itself');
});

test('a question Ticketmaster rejects says nothing about the next venue', async () => {
  provider = status(400);
  const at = new Date(now);
  for (let i = 0; i < 4; i += 1) {
    const r = await getNearbyEvents(30 + i, -80, at);
    assert.strictEqual(r.unavailableReason, 'provider_error');
  }
  assert.strictEqual(calls, 4, 'four places, four questions');
});

test('a body nobody can read counts as a failure, so it stops the strip like one', { skip: NO_MODEL }, async () => {
  provider = listing([null]);
  const out = await strip();
  assert.strictEqual(calls, 2, `unreadable answers: ${calls} calls`);
  assert.ok(out.every((h) => h.eventsObserved === false));

  // And it adds to a failure already counted, in the wide call as well.
  __resetEventBudget();
  provider = timeout;
  await getNearbyEvents(31, -80, new Date(now));
  provider = listing([null]);
  await strip();
  assert.strictEqual(calls, 1, 'the wide call was the second failure in a row');
});

test('a 200 that is not a listing is a failure, not 24 empty hours', { skip: NO_MODEL }, async () => {
  for (const body of ['maintenance', null, [], { _embedded: { events: 'soon' } }]) {
    __resetEventBudget();
    provider = async () => ({ ok: true, status: 200, json: async () => body });
    const out = await strip();
    assert.ok(out.every((h) => h.eventsObserved === false), `${JSON.stringify(body)} is not an empty street`);
    assert.strictEqual(calls, 2);
  }
});

test('a body that breaks part way seeds none of its hours', async () => {
  // Read only when its hour is worked out, five hours into the strip.
  const broken = show('Broken', at(START + 5 * HOUR));
  broken._embedded.venues[0].name = { not: 'a name' };
  provider = listing([broken]);
  await mlPredictor._internals.prefetchEventRange(40.62, -75.37, START, 24);
  assert.strictEqual(calls, 3, 'the wide call, one hour, and the wide call once more');
  assert.strictEqual(mlPredictor.eventBudgetStatus().cacheEntries, 1, 'the one hour is all there is');
});

test('a time nobody can read is not held against Ticketmaster or charged', async () => {
  const spent = charged();
  for (const lat of [31, 32, 33]) {
    const r = await getNearbyEvents(lat, -80, 'not a time');
    assert.strictEqual(r.observed, false);
  }
  // The machine's own hour, because that is the one an unreadable time used to
  // be filed under. Beside a real question that is out, and after its answer.
  const realHour = new Date(realNow());
  const [good, bad] = await Promise.all([getNearbyEvents(35, -80, realHour), getNearbyEvents(35, -80, 'not a time')]);
  assert.deepStrictEqual([good.observed, bad.observed], [true, false], 'it does not share a real question\'s answer');
  assert.strictEqual((await getNearbyEvents(35, -80, 'not a time')).observed, false, 'or read the current hour as its own');
  calls -= 1;
  assert.strictEqual(calls, 0);
  assert.strictEqual(charged(), spent + 1, 'only the real question was charged');
  assert.strictEqual((await getNearbyEvents(34, -80, new Date(now))).observed, true, 'the next real question is asked');
});

test('a single hour that fails late does not replace the answer its strip brought', { skip: NO_MODEL }, async () => {
  // The card's own pair: the current hour and the strip, started together.
  let failLate;
  provider = () => new Promise((resolve) => { failLate = () => resolve({ ok: false, status: 503, json: async () => ({}) }); });
  const single = eventAt(START);
  assert.strictEqual(calls, 1, 'the single hour is out and waiting');
  provider = listing([show('On now', at(START))]);
  await strip();
  failLate();
  assert.strictEqual((await single).nearestName, 'On now', 'the late failure reads the answer in hand');
  assert.strictEqual((await eventAt(START)).nearestName, 'On now', 'and leaves it there');

  // Nor does one that answers late with something else.
  __resetEventBudget();
  let answerLate;
  provider = () => new Promise((resolve) => { answerLate = () => resolve({ ok: true, status: 200, json: async () => ({}) }); });
  const late = eventAt(START);
  provider = listing([show('On now', at(START))]);
  await strip();
  answerLate();
  assert.strictEqual((await late).nearestName, 'On now');
  assert.strictEqual((await eventAt(START)).nearestName, 'On now');

  // And the other way round: the strip is the late one.
  __resetEventBudget();
  provider = () => new Promise((resolve) => { answerLate = () => resolve({ ok: true, status: 200, json: async () => ({}) }); });
  const lateStrip = mlPredictor._internals.prefetchEventRange(40.62, -75.37, START, 24);
  provider = listing([show('On now', at(START))]);
  assert.strictEqual((await eventAt(START)).nearestName, 'On now');
  answerLate();
  await lateStrip;
  assert.strictEqual((await eventAt(START)).nearestName, 'On now', 'one hour, one answer');
});

test('an event with no start time is on for its own evening, not for every hour of the strip', { skip: NO_MODEL }, async () => {
  const undated = (extra) => show('Doors TBA', { localDate: '2026-12-18' }, extra);
  provider = listing([undated({ timezone: 'America/New_York' })]);
  await strip();
  const seven = Date.UTC(2026, 11, 19, 0); // 7 PM in New York on the 18th
  assert.strictEqual((await eventAt(seven)).nearestName, 'Doors TBA', 'training put it at 7 PM');
  assert.strictEqual((await eventAt(seven - HOUR)).hasEvent, false, 'not before');
  assert.strictEqual((await eventAt(seven + 9 * HOUR)).hasEvent, false, 'and not at 4 AM');
  assert.strictEqual(calls, 1, 'all read from the wide call');

  __resetEventBudget();
  provider = listing([show('Midnight show', { localDate: '2026-12-19', localTime: '00:00:00' }, { timezone: 'America/New_York' })]);
  await strip();
  assert.strictEqual((await eventAt(seven + 5 * HOUR)).nearestName, 'Midnight show', 'midnight is an hour, not a missing one');
  assert.strictEqual((await eventAt(seven)).hasEvent, false);

  __resetEventBudget();
  provider = listing([undated({})]);
  await strip();
  assert.strictEqual((await eventAt(seven)).hasEvent, false, 'with no zone it is left out');
});

test('when the page fills up, one more wide call starts where it ended', { skip: NO_MODEL }, async () => {
  // 200 shows, the last of them five hours in: the page ran out there, and that
  // hour may have more shows than it listed.
  const page = (most, last) => Array.from({ length: 200 }, (_, i) => show(`Show ${i}`, at(START + (i < 199 ? most : last))));
  const rest = [show('Same hour', at(START + 5 * HOUR)), show('Ten hours in', at(START + 10 * HOUR))];
  provider = (n) => listing(n === 1 ? page(HOUR, 5 * HOUR) : rest)();
  asked = [];
  await strip();
  assert.strictEqual(calls, 2, 'two wide calls, not one per hour');
  // The hour it ended in, less the three hours a show from before it can run.
  assert.strictEqual(asked[1].get('startDateTime'), '2026-12-18T20:00:00Z');
  assert.strictEqual(asked[1].get('endDateTime'), asked[0].get('endDateTime'));
  await getNearbyEvents(31, -80, new Date(now));
  assert.deepStrictEqual(asked.map((q) => q.get('size')), ['200', '200', '200'], 'and a single hour asks for a full page too');
  assert.strictEqual((await eventAt(START + 4 * HOUR)).totalEvents, 199, 'an hour the first page covered is read from it');
  assert.strictEqual((await eventAt(START + 5 * HOUR)).nearestName, 'Same hour', 'the hour it ended in is asked again');
  assert.strictEqual((await eventAt(START + 10 * HOUR)).nearestName, 'Ten hours in');

  // A page that never gets past the first hour cannot be resumed, and the hours
  // ask for themselves: the wide call, then one each.
  __resetEventBudget();
  provider = (n) => listing(n === 1 ? page(0, 0) : [])();
  await strip();
  assert.strictEqual(calls, 25);
});

test('wide questions that fail on their own never stop the single hours', { skip: NO_MODEL }, async () => {
  const wide = (q) => Date.parse(q.get('endDateTime')) - Date.parse(q.get('startDateTime')) > 4 * HOUR;
  const onlyHours = async () => (wide(asked[asked.length - 1]) ? status(503)() : { ok: true, status: 200, json: async () => ({}) });
  const ahead = (venue) => mlPredictor.prefetchStripEvents(venue, new Date(now).getHours(), 24, new Date(now));

  // The demo asks ahead for its pins, and its card asks again for what is missing.
  provider = onlyHours;
  await ahead(VENUE);
  const out = await strip();
  assert.ok(out.every((h) => h.eventsObserved === true), 'the card still reads every hour');

  // Two streets whose wide calls fail in the same moment.
  __resetEventBudget();
  asked = [];
  await Promise.all([[31, -80], [32, -81]].map(([latitude, longitude]) => ahead({ ...VENUE, location: { latitude, longitude } })));
  assert.strictEqual((await getNearbyEvents(33, -82, new Date(now))).observed, true, 'a third street is still asked');
});
