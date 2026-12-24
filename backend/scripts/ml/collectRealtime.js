// Collects BestTime live busyness with real-time weather, one row per venue called.

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const { corpusPool } = require('./corpusPool');
const { getWeather } = require('../../services/weatherService');
const { fetchLiveBusyness, NETWORK_ERR_RE } = require('./bestTimeService');
const { describeError, describeDbError } = require('./logSafe');
const { CITIES, getLocalTime, isHoliday, isSchoolBreak, sleep, withCorpusWriteLock } = require('./config');
const {
  getNearestEvent, fetchTicketmasterPage, fetchSeatGeekEvents, nearestEventFromAnswers, distanceKm,
  NEARBY_KM, TM_PAGE_SIZE, ticketmasterQuota,
} = require('./eventService');
const { specialNightFor, isHolidayEve } = require('./specialNights');
const { refreshCollectedBaselines, collectedBaselinesDue, REFUSAL_MESSAGE } = require('./buildBaselines');
const { buildRecentDeviation, describeStatementSeconds, planDue } = require('./buildRecentDeviation');
const { refreshSportsIfDue } = require('./collectSportsSchedules');
const { requireSlotIndex } = require('./collectWeekly');

const REALTIME_SLOT_INDEX = 'ml_training_data_realtime_slot_uniq';

const HOUR_AXIS_VENUE_LOCAL = 'venue_local';

// A forecast row is a vendor model's output, a live row an observation. A row that says neither
// ('unknown' to the exporter) is never written here.

const LABEL_LIVE = 'live';
const LABEL_FORECAST = 'forecast';

// The whole live/forecast decision, in one pure function, exported so the test can
// table-drive it without a database or a network.
function classifyReading(live) {
  if (!live || typeof live !== 'object') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const liveValue = num(live.liveBusyness);
  const forecastValue = num(live.forecastedBusyness);

  if (live.liveAvailable === true && liveValue !== null) {
    // vendorForecast rides along even here — in fact ESPECIALLY here.
    return { source: LABEL_LIVE, busyness: liveValue, vendorForecast: forecastValue };
  }
  if (forecastValue !== null) {
    return { source: LABEL_FORECAST, busyness: forecastValue, vendorForecast: forecastValue };
  }
  return null;
}

const clampPct = (v) => (v == null ? null : Math.max(0, Math.min(100, v)));

// Three nullable columns: anything that is not a clean value is NULL.
const LIVE_LOCAL_TIME_MAX = 48;

// The six event FEATURE columns of a realtime row, from a lookup's answer
// (eventService.nearestEventFromAnswers).
function eventFeatureColumns(eventData) {
  const e = eventData || {};
  if (e.observed !== true) {
    return [
      ['has_nearby_event', null], ['total_nearby_events', null],
      ['total_nearby_attendance', null], ['nearest_event_attendance', null],
      ['nearest_event_distance_km', e.event_distance_km ?? null], ['nearest_event_type', e.event_type ?? null],
    ];
  }
  const s = e.served;
  if (s && typeof s === 'object' && s.observed === true) {
    return [
      ['has_nearby_event', s.hasEvent === true],
      ['total_nearby_events', s.totalEvents],
      ['total_nearby_attendance', s.totalAttendance],
      ['nearest_event_attendance', s.nearestAttendance],
      ['nearest_event_distance_km', s.hasEvent === true ? s.nearestDistance : null],
      ['nearest_event_type', s.hasEvent === true ? s.nearestType : null],
    ];
  }
  return [
    ['has_nearby_event', e.event_nearby === true],
    ['total_nearby_events', e.event_nearby === true ? 1 : 0],
    ['total_nearby_attendance', e.event_nearby === true ? (e.event_size ?? null) : 0],
    ['nearest_event_attendance', e.event_nearby === true ? (e.event_size ?? null) : 0],
    ['nearest_event_distance_km', e.event_distance_km ?? null],
    ['nearest_event_type', e.event_type ?? null],
  ];
}

function liveAnswerColumns(live) {
  const src = live && typeof live === 'object' ? live : {};
  const h = src.hourStart;
  const hourStart = typeof h === 'number' && Number.isInteger(h) && h >= 0 && h <= 23 ? h : null;
  let venueOpen = null;
  if (src.venueOpen === true || src.venueOpen === false) venueOpen = src.venueOpen;
  else if (typeof src.venueOpen === 'string') {
    const t = src.venueOpen.trim().toLowerCase();
    if (t === 'open') venueOpen = true;
    else if (t === 'closed') venueOpen = false;
  }
  const lt = typeof src.vendorLocalTime === 'string' ? src.vendorLocalTime.trim() : '';
  const localTime = lt && lt.length <= LIVE_LOCAL_TIME_MAX ? lt : null;
  return [
    ['live_hour_start', hourStart],
    ['live_venue_open', venueOpen],
    ['live_local_time', localTime],
  ];
}

// Decides only whether a venue is called; what a row contains does not depend on it.
const OPEN_HOUR_PAD = 2;

// The 24 venue-local hours a venue may be called at, as a bitmask.
function buildOpenHourMask(hours, pad = OPEN_HOUR_PAD) {
  let mask = 0;
  for (const raw of hours || []) {
    const hour = Number(raw);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    for (let d = -pad; d <= pad; d++) mask |= 1 << ((hour + d + 24) % 24);
  }
  return mask;
}

// `mask` undefined/null is "this venue has no weekly evidence", which is a reason to call
// it, not a reason to skip it.
function isOpenAtHour(mask, hour) {
  if (mask === undefined || mask === null) return true;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return true;
  return (mask & (1 << hour)) !== 0;
}

const pool = corpusPool();

// Weekly rows stay dateless by design ("typical Tuesday").
async function ensureHolidayColumns() {
  const { rows } = await pool.query(
    `SELECT attname FROM pg_attribute
      WHERE attrelid = to_regclass('ml_training_data') AND attnum > 0 AND NOT attisdropped`);
  const present = new Set(rows.map((r) => r.attname));
  const add = async (sql) => {
    if (!present.has(sql.match(/ADD COLUMN IF NOT EXISTS (\w+)/)[1])) await pool.query(sql);
  };
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS observed_date DATE`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS is_holiday_eve BOOLEAN DEFAULT false`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS special_night VARCHAR(40)`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS special_night_effect VARCHAR(8)`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS special_night_conf VARCHAR(4)`);
  // The ALTERs stay because these scripts are also pointed at databases that have not
  // booted it — the same reason hour_axis is re-declared below.
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS label_source VARCHAR(10)`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS vendor_forecast_pct SMALLINT`);
  // Which clock this row's `hour` is on.
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS hour_axis VARCHAR(16)`);
  // Migration 094 owns these three.
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_hour_start SMALLINT`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_venue_open BOOLEAN`);
  await add(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_local_time VARCHAR(48)`);
}

// One query per run, not one per venue.
async function loadOpenHourMasks(cityScope, { weekDays = null, db = pool } = {}) {
  const params = [HOUR_AXIS_VENUE_LOCAL];
  if (cityScope) params.push(cityScope);
  const { rows } = await db.query(
    `SELECT t.venue_id,
            COUNT(DISTINCT t.hour) AS hours_covered,
            array_agg(DISTINCT t.hour) FILTER (WHERE t.busyness_pct > 0) AS busy_hours`
    // Not DISTINCT: a slot written twice sets the same bit twice, and the
    // sort DISTINCT needs is time the sweep does not get back.
    + (weekDays ? `,
            array_agg(t.day_of_week * 24 + t.hour) FILTER (WHERE t.busyness_pct > 0) AS busy_slots` : '')
    + `
       FROM ml_training_data t
       JOIN ml_venues v ON v.id = t.venue_id
      WHERE t.collection_mode = 'weekly'
        AND t.hour_axis = $1
        AND v.is_active = true
        AND v.besttime_venue_id IS NOT NULL`
    + (cityScope ? ' AND v.city = ANY($2)' : '')
    + ' GROUP BY t.venue_id',
    params
  );
  const masks = new Map();
  for (const row of rows) {
    if (Number(row.hours_covered) !== 24) continue;
    masks.set(row.venue_id, buildOpenHourMask(row.busy_hours || []));
    if (weekDays) weekDays.set(row.venue_id, weekDayMasks(row.busy_slots || []));
  }
  return masks;
}

const NARROWER_OPEN_HOUR_RULES = [
  { label: 'same weekday +/-1h', sameDay: true, pad: 1 },
  { label: 'same weekday +/-2h', sameDay: true, pad: 2 },
  { label: 'week-wide +/-1h', sameDay: false, pad: 1 },
];

// A venue's busy hours as seven 24-bit masks, indexed by config.getLocalTime's
// dayOfWeek (Sunday 0), from weekly slots numbered day_of_week * 24 + hour.
function weekDayMasks(slots) {
  const days = [0, 0, 0, 0, 0, 0, 0];
  for (const raw of slots || []) {
    // array_agg keeps a NULL (a row with no day or hour), and Number(null) is 0.
    if (raw === null || raw === undefined) continue;
    const slot = Number(raw);
    if (!Number.isInteger(slot) || slot < 0 || slot >= 168) continue;
    days[Math.floor(slot / 24)] |= 1 << (slot % 24);
  }
  return days;
}

// Would `rule` call a venue with these day masks at local (dayOfWeek, hour)?
function narrowRuleCalls(days, dayOfWeek, hour, { sameDay, pad }) {
  const anyDay = sameDay ? 0 : days.reduce((all, mask) => all | mask, 0);
  for (let d = -pad; d <= pad; d++) {
    const slot = (((dayOfWeek * 24 + hour + d) % 168) + 168) % 168;
    const bit = 1 << (slot % 24);
    if ((sameDay ? days[Math.floor(slot / 24)] : anyDay) & bit) return true;
  }
  return false;
}

function createNarrowRuleTally(weekDays, fillCities = new Set(), rules = NARROWER_OPEN_HOUR_RULES) {
  const blank = () => ({ calls: 0, live: 0, rules: rules.map(() => ({ calls: 0, live: 0 })) });
  const scopes = { main: blank(), fill: blank() };
  const count = (venue, obs, key) => {
    const days = weekDays.get(venue.id);
    if (!days || !obs) return;
    const scope = fillCities.has(venue.city) ? scopes.fill : scopes.main;
    scope[key]++;
    rules.forEach((rule, i) => {
      if (!narrowRuleCalls(days, obs.dayOfWeek, obs.hour, rule)) scope.rules[i][key]++;
    });
  };
  const part = (name, s) => `${name}, ${s.calls} calls (${s.live} live): `
    + rules.map((rule, i) => `${rule.label} ${s.rules[i].calls} (${s.rules[i].live} live)`).join(', ');
  return {
    scopes,
    onCall: (venue, obs) => count(venue, obs, 'calls'),
    onLive: (venue, obs) => count(venue, obs, 'live'),
    line() {
      const parts = [];
      if (scopes.main.calls) parts.push(part('main scope', scopes.main));
      if (scopes.fill.calls) parts.push(part('fill', scopes.fill));
      return parts.length
        ? '[ML:Realtime] Narrower open-hours rules on this run\'s calls to venues with a full curve '
          + `(calls each would not have made, live readings among them): ${parts.join('; ')}.`
        : null;
    },
  };
}

// One call STARTED per second, a fifth of BestTime's stated 300 a minute.
const START_INTERVAL_MS = 1000;

// How many calls may be waiting on BestTime at once.
const DEFAULT_MAX_IN_FLIGHT = 8;
const MAX_IN_FLIGHT_CEILING = 10;

// 667 ms fits every venue in the budget. Go to 500 only when runs at 667 show no 503s.
const MIN_START_INTERVAL_MS = 500;
const MAX_START_INTERVAL_MS = 60000;

// A fill stops this long before the budget, for a baseline rebuild at the tail, or less when none
// is due.
const FILL_EARLY_STOP_MS = 6 * 60 * 1000;

const FILL_EARLY_STOP_NO_REBUILD_MS = 3 * 60 * 1000;

const TRIGGER_MINUTE = 7;
const LATEST_START_MINUTE = 12;

// The price is readings: a due run (the daily hour's, and the one after a weekly write)
// sweeps up to four and a half minutes less.
const TARGETED_REBUILD_BUDGET_MS = 4 * 60 * 1000;

function runTimeBudgetMs(startedAt, budgetMs) {
  const intoHour = startedAt % (60 * 60 * 1000);
  const earlyByMs = LATEST_START_MINUTE * 60 * 1000 - intoHour;
  return intoHour >= TRIGGER_MINUTE * 60 * 1000 && earlyByMs > 0 ? budgetMs + earlyByMs : budgetMs;
}

// What --fill-cities asks for, checked.
function parseFillCities(argv, { cityScope, allCities, holdout = {} }) {
  const arg = argv.find((a) => a.startsWith('--fill-cities='));
  const asked = arg
    ? [...new Set(arg.split('=')[1].split(',').map((c) => c.trim()).filter(Boolean))]
    : [];
  if (asked.length === 0) {
    return {
      fillCities: [], refusal: null,
      note: arg ? 'none (the flag named no city)' : 'none (no --fill-cities flag reached this process)',
    };
  }
  if (allCities) {
    return { fillCities: [], refusal: '--fill-cities cannot be combined with --all-cities, which already sweeps every city.' };
  }
  const unknown = asked.filter((c) => !Object.prototype.hasOwnProperty.call(CITIES, c));
  if (unknown.length > 0) {
    return {
      fillCities: [],
      refusal: `--fill-cities names ${unknown.join(', ')}, not ${unknown.length === 1 ? 'a city' : 'cities'} in scripts/ml/config.js.`,
    };
  }
  if (holdout.city && asked.includes(holdout.city)) {
    return {
      fillCities: [],
      refusal: `--fill-cities includes the holdout city ${holdout.city}, which is collected only in its holdout hours.`,
    };
  }
  const fillCities = asked.filter((c) => !(cityScope || []).includes(c));
  return {
    fillCities, refusal: null,
    note: fillCities.length ? null : 'none (every city named is already in the main scope)',
  };
}

// The budget cuts the fill after a few cities, so which cities come first decides how
// many live rows the hour yields.
const FILL_SHARE_SPREAD = 0.05;

// The order the city blocks are swept in.
function orderCityBlocks(byCity, fillCities = [], random = Math.random, fillShares = null) {
  const fill = new Set(fillCities);
  const order = Object.entries(byCity).filter(([city]) => !fill.has(city));
  if (order.length > 1 && random() < 0.5) order.reverse();
  const fillOrder = Object.entries(byCity).filter(([city]) => fill.has(city));
  const known = fillShares
    ? fillOrder.map(([city]) => fillShares.get(city)).filter((share) => Number.isFinite(share))
    : [];
  if (known.length) {
    const mean = known.reduce((sum, share) => sum + share, 0) / known.length;
    const keyed = fillOrder.map((entry) => {
      const share = fillShares.get(entry[0]);
      const u = Math.min(Math.max(random(), 1e-12), 1 - 1e-12);
      return { entry, key: (Number.isFinite(share) ? share : mean) / FILL_SHARE_SPREAD - Math.log(-Math.log(u)) };
    });
    keyed.sort((a, b) => b.key - a.key);
    return order.concat(keyed.map(({ entry }) => entry));
  }
  if (fillOrder.length > 1) fillOrder.push(...fillOrder.splice(0, Math.floor(random() * fillOrder.length)));
  return order.concat(fillOrder);
}

function holdoutFirst(cityOrder, city) {
  const at = city ? cityOrder.findIndex(([c]) => c === city) : -1;
  return at > 0 ? [cityOrder[at], ...cityOrder.slice(0, at), ...cityOrder.slice(at + 1)] : cityOrder;
}

// Each fill city's open share at `at` (see FILL_SHARE_SPREAD): of its venues the
// open-hours skip would call at the city's local hour, the share in `busyNow`.
function fillOpenShares(byCity, fillCities, openHourMasks, busyNow, at = new Date()) {
  const shares = new Map();
  for (const city of fillCities) {
    let open = 0;
    let busy = 0;
    if (CITIES[city]) {
      const { hour } = getLocalTime(CITIES[city].tz, at);
      const busyHere = busyNow.get(city) || new Set();
      for (const venue of byCity[city] || []) {
        const mask = openHourMasks.get(venue.id);
        if (mask === undefined || !isOpenAtHour(mask, hour)) continue;
        open++;
        if (busyHere.has(venue.id)) busy++;
      }
    }
    shares.set(city, open ? busy / open : null);
  }
  return shares;
}

async function loadRecordedThisHour(venueIds, local, { db = pool } = {}) {
  if (!venueIds.length) return new Set();
  const { rows } = await db.query(
    `SELECT DISTINCT venue_id
       FROM ml_training_data
      WHERE collection_mode = 'realtime'
        AND observed_date = $1::date
        AND day_of_week = $2
        AND hour = $3
        AND venue_id = ANY($4::int[])`,
    [local.dateStr, local.dayOfWeek, local.hour, venueIds]
  );
  return new Set(rows.map((row) => row.venue_id));
}

// The venues of each fill city whose weekly curve is above zero at the city's local day
// and hour at `at`, as city -> Set of ml_venues ids.
async function loadBusyNow(fillCities, { at = new Date(), db = pool } = {}) {
  const cities = [];
  const days = [];
  const hours = [];
  for (const city of fillCities) {
    if (!CITIES[city]) continue;
    const { dayOfWeek, hour } = getLocalTime(CITIES[city].tz, at);
    cities.push(city);
    days.push(dayOfWeek);
    hours.push(hour);
  }
  const busy = new Map(cities.map((city) => [city, new Set()]));
  if (!cities.length) return busy;
  const { rows } = await db.query(
    `SELECT v.city, t.venue_id
       FROM unnest($2::text[], $3::int[], $4::int[]) AS s(city, day_of_week, hour)
       JOIN ml_venues v ON v.city = s.city
       JOIN ml_training_data t ON t.venue_id = v.id
                              AND t.day_of_week = s.day_of_week
                              AND t.hour = s.hour
      WHERE t.collection_mode = 'weekly'
        AND t.hour_axis = $1
        AND t.busyness_pct > 0
        AND v.is_active = true
        AND v.besttime_venue_id IS NOT NULL`,
    [HOUR_AXIS_VENUE_LOCAL, cities, days, hours]
  );
  for (const row of rows) busy.get(row.city).add(row.venue_id);
  return busy;
}

// The gate every call starts through.
function createCallGate({
  maxInFlight = DEFAULT_MAX_IN_FLIGHT,
  intervalMs = START_INTERVAL_MS,
  now = Date.now,
  pause = sleep,
} = {}) {
  const inFlight = new Set();
  let lastStartAt = null;
  let paceOwed = false;
  let notBefore = -Infinity;
  let holdOwed = false;
  let stopped = false;
  let failure = null;
  let wake = null;
  let peak = 0;

  // Resolves when `promise` settles or stop() is called, whichever is first.
  const waitFor = (promise) => new Promise((resolve) => {
    wake = resolve;
    promise.then(resolve, resolve);
  }).then(() => { wake = null; });

  const stop = () => {
    stopped = true;
    if (wake) wake();
  };

  return {
    // 'late' never starts a call; the caller's budget check acts on it.
    async ready(deadline = Infinity) {
      // The deadline cuts one wait, once.
      let cut = false;
      const napToward = (until) => {
        const wait = until - now();
        const toDeadline = deadline + 1 - now();
        if (!cut && toDeadline < wait) {
          cut = true;
          return { nap: toDeadline, served: false };
        }
        return { nap: wait, served: true };
      };
      for (;;) {
        if (stopped) return false;
        if (now() > deadline) return 'late';
        if (inFlight.size >= maxInFlight) {
          await waitFor(Promise.race(inFlight));
          continue;
        }
        if (paceOwed) {
          if (lastStartAt + intervalMs > now()) {
            const { nap, served } = napToward(lastStartAt + intervalMs);
            if (served) paceOwed = false;
            await waitFor(pause(nap));
            continue;
          }
          paceOwed = false;
        }
        if (holdOwed) {
          if (notBefore > now()) {
            const { nap, served } = napToward(notBefore);
            if (served) holdOwed = false;
            await waitFor(pause(nap));
            continue;
          }
          holdOwed = false;
        }
        return true;
      }
    },
    // Starts `task` now. Call only after ready() answered true, with nothing
    // awaited in between.
    start(task) {
      if (stopped) throw new Error('createCallGate: start() after stop()');
      lastStartAt = now();
      paceOwed = true;
      const tracked = (async () => {
        try {
          await task();
        } catch (err) {
          if (!failure) failure = err;
          stop();
        }
      })().then(() => { inFlight.delete(tracked); });
      inFlight.add(tracked);
      if (inFlight.size > peak) peak = inFlight.size;
      return tracked;
    },
    // No new start for `ms` from now. Never shortens a hold already set.
    holdOff(ms) {
      notBefore = Math.max(notBefore, now() + ms);
      holdOwed = true;
    },
    stop,
    // Waits for every call in flight, then rethrows the first task failure.
    async drain() {
      while (inFlight.size > 0) await Promise.race(inFlight);
      if (failure) throw failure;
    },
    get inFlight() { return inFlight.size; },
    get peak() { return peak; },
    get stopped() { return stopped; },
  };
}

async function sweepVenues(cityOrder, {
  store,
  openHourMasks = new Map(),
  maxInFlight = DEFAULT_MAX_IN_FLIGHT,
  startIntervalMs = START_INTERVAL_MS,
  fillCities = new Set(),
  fillEarlyStopMs = FILL_EARLY_STOP_MS,
  beforeSweepMs = 0,
  recordedThisHour = null,
  fetchLive = fetchLiveBusyness,
  weatherFor = getWeather,
  now = Date.now,
  pause = sleep,
} = {}) {
  if (typeof store !== 'function') throw new TypeError('sweepVenues needs a store(venue, at, live) function');
  let totalRows = 0;
  let skipped = 0;
  // Not called: shut at their own local hour.
  let closedSkips = 0;
  // Not called: their row for this local hour is already in the table.
  let recordedSkips = 0;
  let called = 0;
  let liveRows = 0;
  let forecastRows = 0;
  let duplicateRows = 0;
  // Retired or unmapped by the venue repair after this run listed them.
  let vanished = 0;
  // Three counts, because a throttle and our own timeout are not venue errors and get a longer
  // run.
  let consecutiveErrors = 0;
  let consecutiveThrottles = 0;
  let consecutiveNetwork = 0;
  let aborted = false;
  let abortReason = null;

  const gate = createCallGate({ maxInFlight, intervalMs: startIntervalMs, now, pause });
  // The FIRST breaker to trip names the abort and stops new starts.
  function abortRun(reason) {
    if (aborted) return;
    aborted = true;
    abortReason = reason;
    gate.stop();
  }

  // A sweep that outlives the hour forfeits the next one: Railway skips a cron trigger while the
  // last run is still going. What is not reached is counted and reported.
  const RUN_TIME_BUDGET_MS = 50 * 60 * 1000;
  const runClockStart = now();
  // Plus the minutes this sweep started before :12 (the budget runs from :12),
  // and less any minutes spent before it on a baseline rebuild.
  const beforeMs = Math.max(0, beforeSweepMs);
  const runBudgetMs = runTimeBudgetMs(runClockStart - beforeMs, RUN_TIME_BUDGET_MS) - beforeMs;
  if (beforeMs >= 10 * 1000) {
    console.log(`[ML:Realtime] Time budget ${(runBudgetMs / 60000).toFixed(1)} minutes: the `
      + `${((runBudgetMs + beforeMs) / 60000).toFixed(1)} this run had, less the ${(beforeMs / 60000).toFixed(1)} `
      + 'the baseline rebuild took before the sweep.');
  } else if (runBudgetMs + beforeMs !== RUN_TIME_BUDGET_MS) {
    console.log(`[ML:Realtime] Time budget ${(runBudgetMs / 60000).toFixed(1)} minutes: the fifty, plus the `
      + `${((runBudgetMs + beforeMs - RUN_TIME_BUDGET_MS) / 60000).toFixed(1)} this sweep started before :12.`);
  }
  let budgetHit = false;
  let leftForNextRun = 0;

  // One venue's call, from the request to the counted outcome.
  async function callVenue(venue, at) {
    let live;
    try {
      live = await fetchLive(venue.besttime_venue_id);
      consecutiveErrors = 0;
      consecutiveThrottles = 0;
      consecutiveNetwork = 0;
    } catch (err) {
      // A call that was already in flight when a breaker tripped. The run is
      // stopping; the failure is logged and counts toward nothing.
      if (aborted) {
        console.error(`[ML:Realtime] In-flight call for ${venue.name} failed after the run stopped: ${describeError(err)}`);
        return;
      }
      if (err.fatal) {
        console.error(`[ML:Realtime] FATAL: ${describeError(err)} — aborting run`);
        abortRun('fatal');
        return;
      }
      const throttled = err && /503/.test(String(err.message || ''));
      if (throttled) {
        consecutiveThrottles++;
        console.error(`[ML:Realtime] Throttled ${consecutiveThrottles}/40 at ${venue.name}, holding new calls for 60s`);
        if (consecutiveThrottles >= 40) {
          console.error('[ML:Realtime] 40 consecutive throttles, BestTime is not letting us in, aborting run');
          abortRun('throttled');
          return;
        }
        gate.holdOff(60000);
        return;
      }
      // OUR clock, not their answer.
      const networkish = err && NETWORK_ERR_RE.test(String(err.message || ''));
      if (networkish) {
        consecutiveNetwork++;
        console.error(`[ML:Realtime] Slow or unreachable ${consecutiveNetwork}/25 for ${venue.name}: ${describeError(err)}`);
        if (consecutiveNetwork >= 25) {
          console.error('[ML:Realtime] 25 calls in a row timed out or could not connect, aborting run');
          abortRun('network');
          return;
        }
        gate.holdOff(2000);
        return;
      }
      consecutiveErrors++;
      console.error(`[ML:Realtime] Transient error ${consecutiveErrors}/10 for ${venue.name}: ${describeError(err)}`);
      if (consecutiveErrors >= 10) {
        console.error('[ML:Realtime] 10 consecutive errors, BestTime looks down, aborting run');
        abortRun('upstream');
        return;
      }
      gate.holdOff(2000);
      return;
    }
    if (!live) {
      skipped++;
      return;
    }

    const outcome = await store(venue, at, live);
    if (outcome === 'skipped') {
      skipped++;
    } else if (outcome === 'vanished') {
      vanished++;
    } else if (outcome === 'duplicate') {
      duplicateRows++;
    } else if (outcome === LABEL_LIVE || outcome === LABEL_FORECAST) {
      totalRows++;
      if (outcome === LABEL_LIVE) liveRows++; else forecastRows++;
    }
    // 'failed' is an insert that threw, logged by storeReading.
  }

  let sweepError = null;
  try {
    for (const [cityKey, cityVenues] of cityOrder) {
      if (aborted || gate.stopped) break;
      const cityConfig = CITIES[cityKey];
      if (!cityConfig) continue;
      const fillBlock = fillCities.has(cityKey);
      const blockBudgetMs = fillBlock ? runBudgetMs - fillEarlyStopMs : runBudgetMs;
      // A fill block reached after its time is counted whole and skipped,
      // weather call and all: none of its venues could start.
      if (fillBlock && (budgetHit || now() - runClockStart > blockBudgetMs)) {
        if (!budgetHit) {
          console.warn(`[ML:Realtime] Fill time reached after ${called} calls (fill cities stop `
            + `${fillEarlyStopMs / 60000} minutes before the budget); the rest of the fill is left for the next run.`);
        }
        budgetHit = true;
        leftForNextRun += cityVenues.length;
        continue;
      }

      // One weather call per city, refreshed when the hour turns.
      let weather = await weatherFor(cityConfig.lat, cityConfig.lon);
      let weatherHour = new Date(now()).getUTCHours();
      const local = getLocalTime(cityConfig.tz, now());
      const special = specialNightFor(cityKey, local.dateStr);
      const holidayEve = isHolidayEve(cityKey, local.dateStr);

      console.log(`\n[ML:Realtime] ${cityConfig.name} (${local.dateStr} ${local.hour}:00 local)`
        + (special ? ` [${special.name}: ${special.effect}]` : '') + (holidayEve ? ' [holiday eve]' : ''));

      let recorded = null;
      if (recordedThisHour) {
        try {
          recorded = await recordedThisHour(cityKey, cityVenues, local);
        } catch (err) {
          recorded = null;
          console.error(`[ML:Realtime] Rows already recorded this hour could not be read for ${cityConfig.name} `
            + `(${describeError(err)}); calling every venue.`);
        }
      }
      const sameSlot = (obs) => obs.dateStr === local.dateStr && obs.dayOfWeek === local.dayOfWeek
        && obs.hour === local.hour;

      // Waits until the gate lets one more call start, refreshing this city's weather
      // first when the hour has turned.
      const readyToCall = async (deadline) => {
        for (;;) {
          const verdict = await gate.ready(deadline);
          if (verdict !== true) return verdict;
          // Only on an hour boundary, and only replaced if the refetch answered -
          // a transient failure must not blank the reading we already have.
          const nowHour = new Date(now()).getUTCHours();
          if (nowHour === weatherHour) return true;
          const fresher = await weatherFor(cityConfig.lat, cityConfig.lon);
          if (fresher) { weather = fresher; }
          weatherHour = nowHour;
        }
      };

      for (const venue of cityVenues) {
        if (aborted) break;
        // The gate first, so the budget, the skip and the row's clock below are all read
        // at the moment the call would start.
        if (!budgetHit && (await readyToCall(runClockStart + blockBudgetMs)) === false) break;
        if (fillBlock && !budgetHit && now() - runClockStart > blockBudgetMs) {
          console.warn(`[ML:Realtime] Fill time reached after ${called} calls (fill cities stop `
            + `${fillEarlyStopMs / 60000} minutes before the budget); the rest of the fill is left for the next run.`);
          budgetHit = true;
        }
        if (budgetHit || now() - runClockStart > runBudgetMs) {
          if (!budgetHit) console.warn(`[ML:Realtime] Time budget reached after ${called} calls; the rest of this sweep is left for the next run.`);
          budgetHit = true;
          leftForNextRun++;
          continue;
        }
        // `local` is the same clock the row's `hour` is written from, so the decision and
        // the row can never disagree about what time it is.
        const mask = openHourMasks.get(venue.id);
        // One instant for the row's clock and its event lookup, which can land in the next hour.
        const startedAt = new Date(now());
        const obs = getLocalTime(venue.timezone || cityConfig.tz, startedAt);
        const venueHour = obs.hour;
        const obsSpecial = specialNightFor(cityKey, obs.dateStr);
        const obsHolidayEve = isHolidayEve(cityKey, obs.dateStr);
        if (!isOpenAtHour(mask, local.hour) && !isOpenAtHour(mask, venueHour)) {
          closedSkips++;
          continue;
        }
        if (recorded && recorded.has(venue.id) && sameSlot(obs)) {
          recordedSkips++;
          continue;
        }

        called++;
        gate.start(() => callVenue(venue, { obs, weather, obsSpecial, obsHolidayEve, startedAt }));
      }
    }
  } catch (err) {
    sweepError = err;
    gate.stop();
  }

  // When the sweep itself has already failed, that is the error to surface.
  try {
    await gate.drain();
  } catch (callError) {
    if (!sweepError) throw callError;
    console.error(`[ML:Realtime] A call also failed while the sweep was stopping: ${describeError(callError)}`);
  }
  if (sweepError) throw sweepError;

  return {
    totalRows, skipped, closedSkips, recordedSkips, called, liveRows, forecastRows, duplicateRows, vanished,
    aborted, abortReason, budgetHit, leftForNextRun, peakInFlight: gate.peak,
  };
}

const EVENT_CELL_DEG = 0.01;
const EVENT_EDGE_MARGIN_KM = 0.1;
const EVENT_SHARED_PAGE = 100;

// The app's own ledgers leave this collector about 1,300 of Ticketmaster's 5,000 calls a day
// (TM_APP_RESERVE in eventService), so venues share one list per city and hour, or per cell and
// hour where that list is incomplete.
const EVENT_CITY_PAGE = 200;
const EVENT_CITY_MAX_PAGES = 5;
const EVENT_CITY_MAX_REACH_KM = 60;
// eventService.distanceKm's earth (R = 6371 km), per degree of arc.
const KM_PER_DEGREE = (6371 * Math.PI) / 180;
const HOUR_MS = 60 * 60 * 1000;

// Centre to corner of a cell, at the equator where a cell is widest.
function cellHalfDiagonalKm(cellDeg) {
  return 0.5 * Math.hypot(cellDeg, cellDeg) * KM_PER_DEGREE;
}

// The radius a cell's shared query needs so that its disk holds every
// member's own disk, in the whole km Discovery accepts.
function sharedEventRadiusKm(nearbyKm, cellDeg = EVENT_CELL_DEG, marginKm = EVENT_EDGE_MARGIN_KM) {
  return Math.ceil(nearbyKm + cellHalfDiagonalKm(cellDeg) + marginKm);
}

function cityEventDisks(venues, {
  cities = CITIES, distance = distanceKm, nearbyKm = NEARBY_KM,
  marginKm = EVENT_EDGE_MARGIN_KM, maxReachKm = EVENT_CITY_MAX_REACH_KM,
} = {}) {
  if (typeof distance !== 'function') return new Map();
  const reach = new Map();
  for (const v of venues) {
    const c = cities[v.city];
    const lat = Number(v.latitude);
    const lon = Number(v.longitude);
    if (!c || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const d = distance(c.lat, c.lon, lat, lon);
    if (!(d <= maxReachKm)) continue;
    reach.set(v.city, Math.max(reach.get(v.city) || 0, d));
  }
  const disks = new Map();
  for (const [city, d] of reach) {
    disks.set(city, { lat: cities[city].lat, lon: cities[city].lon, radiusKm: Math.ceil(nearbyKm + d + marginKm) });
  }
  return disks;
}

// Built once per sweep. lookup(lat, lon, at) answers what getNearestEvent(lat, lon, NEARBY_KM, at)
// would, sharing the Ticketmaster request where it can. `at` is when the BestTime call started,
// never when its answer landed. An event module without the shared-query parts is asked per venue.
function createEventLookup({
  perVenue = getNearestEvent,
  fetchPage = fetchTicketmasterPage,
  fetchSeatGeek = fetchSeatGeekEvents,
  answerFor = nearestEventFromAnswers,
  distance = distanceKm,
  nearbyKm = NEARBY_KM,
  perVenuePage = TM_PAGE_SIZE,
  cellDeg = EVENT_CELL_DEG,
  sharedPage = EVENT_SHARED_PAGE,
  // One list per city and hour: city key -> { lat, lon, radiusKm }, from
  // cityEventDisks. Empty, every lookup takes the cell path as before.
  cityDisks = new Map(),
  cityPage = EVENT_CITY_PAGE,
  cityMaxPages = EVENT_CITY_MAX_PAGES,
  now = Date.now,
} = {}) {
  const stats = { lookups: 0, sharedCalls: 0, perVenueCalls: 0, failedSharedCalls: 0 };
  const cityStats = { lists: 0, calls: 0, answered: 0, failed: 0, unusable: 0 };
  const canShare = [fetchPage, fetchSeatGeek, answerFor, distance].every((f) => typeof f === 'function')
    && Number.isFinite(nearbyKm) && Number.isInteger(perVenuePage);
  const askPerVenue = (lat, lon, at) => {
    stats.perVenueCalls++;
    return perVenue(lat, lon, NEARBY_KM, at);
  };
  if (!canShare) {
    return {
      shared: false,
      stats,
      cityStats,
      lookup(lat, lon, at) {
        stats.lookups++;
        return askPerVenue(lat, lon, at);
      },
    };
  }
  const radiusKm = sharedEventRadiusKm(nearbyKm, cellDeg);
  const cells = new Map();

  // One promise per cell and hour, shared by every venue that asks while it is pending or
  // after it answered.
  function cellAnswer(cellLat, cellLon, hour, at) {
    const key = `${hour}:${cellLat}:${cellLon}`;
    const known = cells.get(key);
    if (known) return known;
    stats.sharedCalls++;
    const failed = () => {
      stats.failedSharedCalls++;
      return { perVenue: true };
    };
    const pending = Promise.resolve()
      .then(() => fetchPage((cellLat + 0.5) * cellDeg, (cellLon + 0.5) * cellDeg, radiusKm, at, sharedPage))
      .then((page) => {
        if (!page || !Array.isArray(page.events)) return failed();
        const complete = Number.isInteger(page.total) && page.total <= page.events.length;
        const placeable = page.events.every((e) => e.lat && e.lon);
        return complete && placeable ? { events: page.events } : { perVenue: true };
      }, failed);
    cells.set(key, pending);
    return pending;
  }

  // One promise per city and hour, like a cell's: { events } when the whole
  // list arrived and may be cut for each venue, { toCells: true } otherwise.
  const cityLists = new Map();
  function cityAnswer(city, disk, hour, at) {
    const key = `${hour}:${city}`;
    const known = cityLists.get(key);
    if (known) return known;
    cityStats.lists++;
    const pending = (async () => {
      const listed = [];
      let total = null;
      for (let page = 0; page < cityMaxPages; page++) {
        cityStats.calls++;
        const got = await fetchPage(disk.lat, disk.lon, disk.radiusKm, at, cityPage, page);
        if (!got || !Array.isArray(got.events) || !Number.isInteger(got.total)) {
          cityStats.failed++;
          return { toCells: true };
        }
        // Past what paging can reach, the list can never be complete: stop
        // at the first page rather than spend four more requests learning it.
        if (got.total > cityPage * cityMaxPages) {
          cityStats.unusable++;
          return { toCells: true };
        }
        listed.push(...got.events);
        total = got.total;
        if (listed.length >= total || got.events.length < cityPage) break;
      }
      if (total <= listed.length && listed.every((e) => e.lat && e.lon)) return { events: listed };
      cityStats.unusable++;
      return { toCells: true };
    })().catch(() => {
      cityStats.failed++;
      return { toCells: true };
    });
    cityLists.set(key, pending);
    return pending;
  }

  async function ticketmasterFor(lat, lon, at, city) {
    const hour = Math.floor(at.getTime() / HOUR_MS);
    const disk = city ? cityDisks.get(city) : null;
    if (disk && distance(disk.lat, disk.lon, lat, lon) + nearbyKm + EVENT_EDGE_MARGIN_KM <= disk.radiusKm) {
      const listed = await cityAnswer(city, disk, hour, at);
      if (!listed.toCells) {
        cityStats.answered++;
        return listed.events
          .filter((e) => distance(lat, lon, e.lat, e.lon) <= nearbyKm)
          .slice(0, perVenuePage);
      }
    }
    const shared = await cellAnswer(Math.floor(lat / cellDeg), Math.floor(lon / cellDeg), hour, at);
    if (shared.perVenue) {
      stats.perVenueCalls++;
      const own = await fetchPage(lat, lon, nearbyKm, at);
      return own ? own.events : null;
    }
    return shared.events
      .filter((e) => distance(lat, lon, e.lat, e.lon) <= nearbyKm)
      .slice(0, perVenuePage);
  }

  return {
    shared: true,
    stats,
    cityStats,
    radiusKm,
    // `city` is the venue's city key, which picks its city's list; without
    // one, or for a city with no disk, the lookup takes the cell path.
    async lookup(lat, lon, observedAt, city) {
      stats.lookups++;
      const at = observedAt instanceof Date && Number.isFinite(observedAt.getTime())
        ? observedAt
        : new Date(now());
      // A venue with no usable position has no cell; it is asked as before.
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return askPerVenue(lat, lon, at);
      const [tmEvents, sgEvents] = await Promise.all([
        ticketmasterFor(lat, lon, at, city),
        fetchSeatGeek(lat, lon, nearbyKm),
      ]);
      return answerFor(tmEvents, sgEvents, lat, lon, at);
    },
  };
}

// One venue's answer into one row.
async function storeReading(venue, at, live,
  lookupEvents = (lat, lon, observedAt) => getNearestEvent(lat, lon, NEARBY_KM, observedAt)) {
  const { obs, weather, obsSpecial, obsHolidayEve, startedAt } = at;
  // Use live busyness if available, else forecasted — and record WHICH, so training can
  // stop treating a vendor forecast as ground truth.
  const reading = classifyReading(live);
  if (!reading) return 'skipped';
  const { source: labelSource, busyness } = reading;
  if (labelSource !== LABEL_LIVE && labelSource !== LABEL_FORECAST) {
    throw new Error(`[ML:Realtime] classifyReading returned an unknown label_source: ${labelSource}`);
  }

  // An undeclared corpus now yields NULL — an honest "no baseline" — rather than a
  // confident wrong number.
  let baseline = null;
  try {
    const { rows: baselineRows } = await pool.query(
      `SELECT ROUND(AVG(busyness_pct)) AS avg
       FROM ml_training_data
       WHERE venue_id = $1 AND collection_mode = 'weekly'
         AND hour_axis = $4
         AND day_of_week = $2 AND hour = $3 AND busyness_pct IS NOT NULL`,
      [venue.id, obs.dayOfWeek, obs.hour, HOUR_AXIS_VENUE_LOCAL]
    );
    baseline = baselineRows[0]?.avg ?? null;
  } catch (_) {}

  let eventData = { event_nearby: null, event_distance_km: null, event_size: null, event_type: null, event_hours_until: null, observed: false, reason: 'lookup_failed' };
  try {
    eventData = await lookupEvents(venue.latitude, venue.longitude, startedAt, venue.city);
  } catch (err) {
    console.error(`  Event fetch error for ${venue.name}: ${describeError(err)}`);
  }

  // One value per column, in the column list's order, with the placeholder string
  // generated from it.
  const columns = [
    ['venue_id', venue.id],
    ['hour_axis', HOUR_AXIS_VENUE_LOCAL],
    ['day_of_week', obs.dayOfWeek],
    ['hour', obs.hour],
    ['month', obs.month],
    ['season', obs.season],
    ['is_holiday', isHoliday(obs.dateStr)],
    ['is_school_break', isSchoolBreak(obs.dateStr)],
    ['venue_category', venue.venue_category],
    ['price_level', venue.price_level],
    ['rating', venue.rating],
    ['review_count', venue.review_count],
    ['temperature', weather?.temp ?? null],
    ['humidity', weather?.humidity ?? null],
    ['wind_speed', weather?.windSpeed ?? null],
    ['weather_condition', weather?.conditions ?? null],
    ['weather_condition_code', weather?.conditionId ?? null],
    ['is_raining', weather?.isRaining ?? null],
    ['event_nearby', eventData.event_nearby],
    ['event_distance_km', eventData.event_distance_km],
    ['event_size', eventData.event_size],
    ['event_type', eventData.event_type],
    ['event_hours_until', eventData.event_hours_until],
    ['events_observed', eventData.observed === true],
    // The SEVEN enrichment columns are written EXPLICITLY: their defaults (false, false, 0, 0)
    // would record a measured absence beside an events_observed of false.
    ...eventFeatureColumns(eventData),
    // Three states, not two (the fallback's size columns).
    ['events_unavailable_reason', eventData.observed === true ? null : (eventData.reason || 'lookup_failed')],
    ['baseline_busyness', baseline],
    ['busyness_pct', clampPct(busyness)],
    ['observed_date', obs.dateStr],
    ['is_holiday_eve', obsHolidayEve],
    ['special_night', obsSpecial?.name ?? null],
    ['special_night_effect', obsSpecial?.effect ?? null],
    ['special_night_conf', obsSpecial?.conf ?? null],
    ['label_source', labelSource],
    ['vendor_forecast_pct', clampPct(reading.vendorForecast)],
    // Migration 094: the answer's own hour, open state and clock.
    ...liveAnswerColumns(live),
  ];

  try {
    // One row per venue, venue-local hour and date (migration 024); a second pull in the hour is
    // the same observation. The venue is read again inside the write's transaction, under the lock
    // repairBestTimeDiscoveredVenues.js takes: a venue it retires or unmaps mid-sweep would lose
    // this row or file it under another name.
    const result = await withCorpusWriteLock(pool, async (client) => {
      const { rows: still } = await client.query(
        'SELECT review_count FROM ml_venues WHERE id = $1 AND besttime_venue_id = $2',
        [venue.id, venue.besttime_venue_id]
      );
      if (still.length === 0) return null;
      const rc = columns.find(([c]) => c === 'review_count');
      if (rc) rc[1] = still[0].review_count;
      return client.query(
        `INSERT INTO ml_training_data (collection_mode, ${columns.map(([c]) => c).join(', ')})
         VALUES ('realtime', ${columns.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (venue_id, day_of_week, hour, observed_date)
           WHERE collection_mode = 'realtime' AND observed_date IS NOT NULL
         DO NOTHING`,
        columns.map(([, v]) => v)
      );
    });
    if (!result) {
      console.warn(`[ML:Realtime] ${venue.name}: ml_venues ${venue.id} no longer holds ${venue.besttime_venue_id} `
        + '(retired or unmapped by the venue repair mid-sweep); reading not stored');
      return 'vanished';
    }
    if (result.rowCount === 0) return 'duplicate';
    return labelSource;
  } catch (err) {
    console.error(`  Insert error for ${venue.name}: ${describeDbError(err)}`);
    return 'failed';
  }
}

async function collectRealtime({ beforeSweepMs = 0 } = {}) {
  await ensureHolidayColumns();
  await requireSlotIndex(pool, REALTIME_SLOT_INDEX);
  const { rows: [{ started_at: runStartedAt }] } = await pool.query('SELECT NOW() AS started_at');
  const citiesArg = process.argv.find((a) => a.startsWith('--cities='));
  const cityArg = process.argv.find((a) => a.startsWith('--city='));
  const allCities = process.argv.includes('--all-cities');
  if (HOLDOUT.misconfigured) {
    await pool.end();
    throw new Error(
      'REFUSED: --holdout-city needs --holdout-utc-hours=<0-23,...> with at least one valid hour. '
      + 'Without it the holdout city would either never run, or silently take every hour away from '
      + 'the training cities. Exiting non-zero rather than guessing which was meant.');
  }
  const trainingScope = citiesArg ? citiesArg.split('=')[1].split(',').map((c) => c.trim()).filter(Boolean)
    : cityArg ? [cityArg.split('=')[1].trim()]
    : ['philly', 'lehigh'];
  // A holdout hour collects the holdout city first and the training cities
  // after it.
  const cityScope = allCities
    ? null
    : (HOLDOUT.active ? [HOLDOUT.city, ...trainingScope.filter((c) => c !== HOLDOUT.city)] : trainingScope);
  /* The holdout config is logged every run, not only on the hours it fires. */
  console.log(`[ML:Realtime] Holdout config: ${HOLDOUT.city
    ? `city=${HOLDOUT.city} hours=${HOLDOUT.hours.join(',')} activeThisRun=${HOLDOUT.active}`
    : 'none (no --holdout-city flag reached this process)'}`);
  if (HOLDOUT.active) {
    console.log(`[ML:Realtime] Holdout hour: this run collects ${HOLDOUT.city} first, then the training cities.`);
  }
  const fill = parseFillCities(process.argv, { cityScope, allCities, holdout: HOLDOUT });
  if (fill.refusal) {
    await pool.end();
    throw new Error(`REFUSED: ${fill.refusal} Exiting non-zero so the scheduler records a failure rather than guessing.`);
  }
  const { fillCities } = fill;
  const fillSet = new Set(fillCities);
  // What the run reads: the main scope and the fill, or every city.
  const queryScope = cityScope ? cityScope.concat(fillCities) : null;
  // `demand_serves` is how many times a REAL USER has been shown a crowd card for this
  // venue.
  const { rows: venues } = await pool.query(
    `SELECT v.*, COALESCE(d.serves, 0)::int AS demand_serves
       FROM ml_venues v
       LEFT JOIN (
         SELECT venue_place_id, COUNT(*)::int AS serves
           FROM served_predictions
          GROUP BY venue_place_id
       ) d ON d.venue_place_id = v.google_place_id
      WHERE v.is_active = true AND v.besttime_venue_id IS NOT NULL`
    + (queryScope ? ' AND v.city = ANY($1)' : '')
    + ' ORDER BY v.city, v.id',
    queryScope ? [queryScope] : []
  );
  console.log(`[ML:Realtime] City scope: ${cityScope ? cityScope.join(', ') : 'ALL CITIES (explicit --all-cities)'}`);
  // Stated every run, like the holdout config, with each fill city's venue
  // count, so "did the flag arrive, and what did it bring" is one line.
  const mainVenues = fillSet.size ? venues.filter((v) => !fillSet.has(v.city)) : venues;
  console.log(`[ML:Realtime] Fill cities: ${fillCities.length
    ? `${fillCities.map((c) => `${c} ${venues.filter((v) => v.city === c).length}`).join(', ')} `
      + `(${venues.length - mainVenues.length} venues), swept after the main scope in the time it leaves`
    : fill.note}.`);
  const demandedCount = mainVenues.filter((v) => v.demand_serves > 0).length;
  console.log(`[ML:Realtime] ${demandedCount} of ${mainVenues.length} venues have been served to a real user; `
    + `those are collected first every run, so the time budget cannot cut them.`);

  // Every run therefore refuses above a per-run credit ceiling unless the caller raises
  // it on purpose: one venue here is one credit, so the ceiling is a venue count.
  const maxCreditsArg = process.argv.find((a) => a.startsWith('--max-credits='));
  const maxCredits = maxCreditsArg ? parseInt(maxCreditsArg.split('=')[1], 10) : 2500;
  if (!Number.isInteger(maxCredits) || maxCredits <= 0) {
    await pool.end();
    throw new Error('REFUSED: --max-credits must be a positive integer. Exiting non-zero so the scheduler records a failure.');
  }
  if (venues.length > maxCredits) {
    await pool.end();
    throw new Error(
      `REFUSED: this run would spend ~${venues.length} live credits `
      + `against a ceiling of ${maxCredits}. On a metered plan that is about `
      + `$${(venues.length * 0.009).toFixed(2)} on Pro, and it is free on a package `
      + `subscription. Narrow the scope (--cities=...) or raise the ceiling on `
      + `purpose with --max-credits=${venues.length}. Exiting non-zero so the `
      + `scheduler records a failure rather than a green run that collected nothing.`);
  }
  console.log(`[ML:Realtime] Credit budget: ~${venues.length} of ${maxCredits} allowed this run.`);

  // The MAIN scope must hold venues: fill cities alone are not the run asked for.
  if (mainVenues.length === 0) {
    await pool.end();
    // A mistyped --cities=maimi would otherwise log one line, exit 0, and paint a green
    // cron every hour for as long as nobody looked.
    throw new Error(
      `REFUSED: no active venues with a besttime_venue_id in scope (${cityScope ? cityScope.join(', ') : 'all cities'}). `
      + 'Either the city name is wrong or weekly collection has not run for it. '
      + 'Exiting non-zero so the scheduler records a failure rather than a green run that collected nothing.');
  }

  const maxInFlightArg = process.argv.find((a) => a.startsWith('--max-in-flight='));
  const maxInFlight = maxInFlightArg ? Number(maxInFlightArg.split('=')[1]) : DEFAULT_MAX_IN_FLIGHT;
  if (!Number.isInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > MAX_IN_FLIGHT_CEILING) {
    await pool.end();
    throw new Error(
      `REFUSED: --max-in-flight must be a whole number from 1 to ${MAX_IN_FLIGHT_CEILING}. `
      + 'Exiting non-zero so the scheduler records a failure rather than guessing.');
  }

  const intervalArg = process.argv.find((a) => a.startsWith('--start-interval-ms='));
  const startIntervalMs = intervalArg ? Number(intervalArg.split('=')[1]) : START_INTERVAL_MS;
  if (!Number.isInteger(startIntervalMs) || startIntervalMs < MIN_START_INTERVAL_MS
      || startIntervalMs > MAX_START_INTERVAL_MS) {
    await pool.end();
    throw new Error(
      `REFUSED: --start-interval-ms must be a whole number from ${MIN_START_INTERVAL_MS} to ${MAX_START_INTERVAL_MS}. `
      + 'Exiting non-zero so the scheduler records a failure rather than guessing.');
  }

  console.log(`[ML:Realtime] Starting real-time collection for ${venues.length} venues...`);
  console.log(`[ML:Realtime] Pacing: at most one call started every ${startIntervalMs} ms, `
    + `up to ${maxInFlight} in flight at once.`);

  // The open-hours evidence, loaded once.
  const openHoursFilter = !process.argv.includes('--no-open-hours');
  let openHourMasks = new Map();
  // Busy hours by weekday, for the counts of NARROWER_OPEN_HOUR_RULES.
  const weekDays = new Map();
  if (openHoursFilter) {
    try {
      openHourMasks = await loadOpenHourMasks(queryScope, { weekDays });
      console.log(`[ML:Realtime] Open hours: ${openHourMasks.size} of ${venues.length} venues have a `
        + `weekly curve to judge by (+/-${OPEN_HOUR_PAD}h); the rest are called unconditionally.`);
    } catch (err) {
      openHourMasks = new Map();
      weekDays.clear();
      console.error(`[ML:Realtime] Open-hours lookup failed (${describeDbError(err)}) — calling every venue.`);
    }
  } else {
    console.log('[ML:Realtime] Open-hours filter DISABLED by --no-open-hours; every venue will be called.');
  }

  // Group venues by city to share weather calls
  const byCity = {};
  for (const venue of venues) {
    if (!byCity[venue.city]) byCity[venue.city] = [];
    byCity[venue.city].push(venue);
  }

  // Venues shown to real users first, then the rest from a random start.
  for (const k of Object.keys(byCity)) {
    const arr = byCity[k];
    const demanded = arr.filter((v) => v.demand_serves > 0)
      .sort((a, b) => b.demand_serves - a.demand_serves);
    const rest = arr.filter((v) => v.demand_serves === 0);
    const off = rest.length ? Math.floor(Math.random() * rest.length) : 0;
    byCity[k] = demanded.concat(rest.slice(off), rest.slice(0, off));
  }
  let fillShares = null;
  if (fillCities.length && openHourMasks.size) {
    try {
      const at = new Date();
      fillShares = fillOpenShares(byCity, fillCities, openHourMasks, await loadBusyNow(fillCities, { at }), at);
    } catch (err) {
      console.error(`[ML:Realtime] Fill open shares could not be read (${describeDbError(err)}); `
        + 'the fill starts from a random city.');
    }
  }
  const cityOrder = holdoutFirst(orderCityBlocks(byCity, fillCities, Math.random, fillShares),
    HOLDOUT.active ? HOLDOUT.city : null);
  if (fillShares) {
    const shareOf = (city) => (Number.isFinite(fillShares.get(city))
      ? `${Math.round(fillShares.get(city) * 100)}%` : 'no curve');
    console.log(`[ML:Realtime] Fill order by open share this hour: ${cityOrder
      .filter(([city]) => fillSet.has(city)).map(([city]) => `${city} ${shareOf(city)}`).join(', ')}.`);
  }

  // One per sweep, so a city's or a cell's Ticketmaster list is shared within
  // this run and never outlives it.
  const events = createEventLookup({ cityDisks: cityEventDisks(venues) });
  // Calls and live rows per city, for the line after the summary: what each city gives
  // back for the calls spent on it.
  const perCity = new Map();
  const tally = (city, key) => {
    const row = perCity.get(city) || { calls: 0, live: 0 };
    row[key]++;
    perCity.set(city, row);
  };
  const cityOfVendorId = new Map(venues.map((v) => [v.besttime_venue_id, v.city]));
  const narrowTally = createNarrowRuleTally(weekDays, fillSet);
  const venueOfVendorId = new Map(venues.map((v) => [v.besttime_venue_id, v]));
  const countNarrow = (fn) => { try { fn(); } catch (_) { /* a count, nothing more */ } };
  let fillEarlyStopMs = FILL_EARLY_STOP_MS;
  if (process.argv.includes('--no-baseline-refresh')) {
    fillEarlyStopMs = FILL_EARLY_STOP_NO_REBUILD_MS;
  } else {
    try {
      const rebuildAtTail = await collectedBaselinesDue(pool);
      if (!(rebuildAtTail.due && rebuildAtTail.full === true)) fillEarlyStopMs = FILL_EARLY_STOP_NO_REBUILD_MS;
    } catch (err) {
      console.error(`[ML:Realtime] Baseline stamps could not be read (${describeDbError(err)}); `
        + 'the fill stops early for a rebuild.');
    }
  }
  if (fillSet.size) {
    console.log(`[ML:Realtime] Fill stops ${fillEarlyStopMs / 60000} minutes before the budget this run `
      + `(${fillEarlyStopMs === FILL_EARLY_STOP_MS ? 'a full baseline rebuild is due' : 'no baseline rebuild at the tail'}).`);
  }
  const {
    totalRows, skipped, closedSkips, recordedSkips, called, liveRows, forecastRows, duplicateRows, vanished,
    aborted, abortReason, budgetHit, leftForNextRun, peakInFlight,
  } = await sweepVenues(cityOrder, {
    openHourMasks, maxInFlight, startIntervalMs, store: async (venue, at, live) => {
      const outcome = await storeReading(venue, at, live, events.lookup);
      if (outcome === LABEL_LIVE) {
        tally(venue.city, 'live');
        countNarrow(() => narrowTally.onLive(venue, at.obs));
      }
      return outcome;
    },
    fetchLive: (vendorId) => {
      tally(cityOfVendorId.get(vendorId), 'calls');
      countNarrow(() => {
        const venue = venueOfVendorId.get(vendorId);
        if (venue) narrowTally.onCall(venue, getLocalTime(venue.timezone || CITIES[venue.city].tz, new Date()));
      });
      return fetchLiveBusyness(vendorId);
    },
    recordedThisHour: (cityKey, cityVenues, local) => loadRecordedThisHour(cityVenues.map((v) => v.id), local),
    fillCities: fillSet,
    fillEarlyStopMs,
    beforeSweepMs,
  });

  // Their own lines, so the summary below keeps the exact shape monitoring reads.
  console.log(`[ML:Realtime] Calls in flight at once: peak ${peakInFlight} of ${maxInFlight} allowed.`);
  const ev = events.stats;
  console.log(events.shared
    ? `[ML:Realtime] Event lookups: ${ev.lookups} for stored readings took ${ev.sharedCalls + ev.perVenueCalls} `
      + `Ticketmaster calls (${ev.sharedCalls} shared by ${EVENT_CELL_DEG} degree cell and hour, `
      + `${ev.perVenueCalls} per venue where a cell's list could not be shared, `
      + `${ev.failedSharedCalls} shared calls failed and were not reused).`
    : `[ML:Realtime] Event lookups: ${ev.lookups} for stored readings, each asked per venue.`);
  const cs = events.cityStats;
  if (cs && cs.lists > 0) {
    console.log(`[ML:Realtime] Ticketmaster city lists: ${cs.lists} asked for in ${cs.calls} requests answered `
      + `${cs.answered} lookups; ${cs.failed} failed and ${cs.unusable} were incomplete or unplaced, so their `
      + `venues used the cells above for that hour.`);
  }
  const tm = typeof ticketmasterQuota === 'function' ? ticketmasterQuota() : null;
  if (tm && tm.held > 0) {
    console.log(`[ML:Realtime] Ticketmaster: ${tm.held} requests not sent, leaving the app ${tm.reserve} `
      + `of the day's calls (${tm.available} left; Ticketmaster resets `
      + `${tm.resetAt ? new Date(tm.resetAt).toISOString() : 'at a time it did not say'}).`);
  }

  console.log(`\n[ML:Realtime] ${aborted ? 'ABORTED EARLY' : 'Done'}. ${totalRows} rows inserted `
    + `(${liveRows} live-observed, ${forecastRows} vendor-forecast). ${skipped} venues skipped`
    + `, ${closedSkips} venues not called (closed at their local hour)`
    + `${recordedSkips > 0 ? `, ${recordedSkips} not called (already recorded this local hour)` : ''}`
    + `, ${called} calls spent of ${venues.length} venues in scope`
    + `${duplicateRows > 0 ? `, ${duplicateRows} already recorded for this venue-hour-date` : ''}`
    + `${vanished > 0 ? `, ${vanished} venues retired or unmapped by the venue repair mid-sweep` : ''}`
    + `${budgetHit ? `, ${leftForNextRun} venues left for the next run (time budget)` : ''}.`);
  const cityTally = (keys) => keys.map((c) => {
    const row = perCity.get(c) || { calls: 0, live: 0 };
    return `${c} ${row.live}/${row.calls}`;
  }).join(', ');
  console.log(`[ML:Realtime] Live rows / calls by city: ${cityTally(cityScope || [...perCity.keys()].sort())}`
    + `${fillCities.length ? `; fill: ${cityTally(fillCities)}` : ''}.`);
  const narrowLine = narrowTally.line();
  if (narrowLine) console.log(narrowLine);

  await auditProvenance(runStartedAt, liveRows + forecastRows);

  if (aborted) {
    const why = {
      fatal: 'A 403 on every BestTime endpoint (live, forecasts-by-id, venues) is an '
        + 'account-level rejection rather than a spent quota, which returns 402 — check the '
        + 'BestTime subscription state before replacing the key, because a new key on a '
        + 'lapsed account fails identically.',
      throttled: 'Forty 503s in a row: BestTime is refusing the pace, not the account. The '
        + 'pacing constant is what to look at, not the key.',
      network: 'Twenty-five calls in a row timed out on OUR clock or could not connect. That '
        + 'is a slow or unreachable upstream, not a rejected account, and the live timeout in '
        + 'scripts/ml/bestTimeService.js is the number that decides it.',
      upstream: 'Ten upstream errors in a row that were not throttles and not timeouts. Read '
        + 'the status codes above; a 5xx run is BestTime, a 4xx run is us.',
    }[abortReason] || 'The reason was not recorded, which is itself a bug worth fixing.';
    throw new Error(
      `REFUSED: the run aborted after ${totalRows} rows. Exiting non-zero so the scheduler `
      + `records a failure. ${why}`);
  }
  // duplicateRows > 0 is the one benign way to write nothing: a re-run inside the same
  // venue-hour-date, which migration 024's unique index correctly drops.
  if (totalRows === 0 && duplicateRows === 0 && skipped + closedSkips + recordedSkips + vanished < venues.length) {
    throw new Error(
      `REFUSED: the run completed without aborting and wrote 0 rows, having skipped ${skipped} `
      + `of the ${called} venues it called (and left ${closedSkips} of ${venues.length} uncalled as `
      + `closed and ${recordedSkips} as already recorded this local hour). That is not a plausible outcome `
      + 'of a healthy run. If every venue was genuinely already recorded for this venue-hour-date, the '
      + 'duplicate counter or the already-recorded count would cover them all; together they do not.');
  }
}

// Everything above intends to write a label on every row.
const PROVENANCE_REFUSAL =
  'REFUSED: rows this run wrote have no label_source. Nothing can tell afterwards whether they '
  + 'hold observed foot traffic or BestTime\'s own forecast of it, which is exactly how the '
  + '457,402 rows collected before 2026-05-18 became permanently unusable for that question. '
  + 'Apply migration 025_ml_label_provenance.sql, confirm ml_training_data.label_source exists, '
  + 'and re-run.';

async function auditProvenance(runStartedAt, expected) {
  const { rows: [audit] } = await pool.query(
    `SELECT COUNT(*)::int                                                   AS written,
            COUNT(*) FILTER (WHERE label_source IS NULL)::int               AS unlabelled,
            COUNT(*) FILTER (WHERE label_source = 'live')::int              AS live,
            COUNT(*) FILTER (WHERE label_source = 'forecast')::int          AS forecast
       FROM ml_training_data
      WHERE collection_mode = 'realtime' AND collected_at >= $1`,
    [runStartedAt]
  );

  if (audit.unlabelled > 0) {
    console.error(`[ML:Realtime] ${PROVENANCE_REFUSAL}`);
    throw new Error(`[ML:Realtime] ${audit.unlabelled} of ${audit.written} rows written this run have label_source IS NULL`);
  }
  if (audit.written !== expected) {
    console.error(`[ML:Realtime] WARNING: counted ${expected} inserts but the database holds `
      + `${audit.written} realtime rows from this run.`);
  }
  console.log(`[ML:Realtime] Provenance audit: ${audit.written} rows written, `
    + `${audit.live} live, ${audit.forecast} forecast, 0 unlabelled.`);
}

const HOLDOUT = (() => {
  const cityArg = process.argv.find((a) => a.startsWith('--holdout-city='));
  const hoursArg = process.argv.find((a) => a.startsWith('--holdout-utc-hours='));
  const city = cityArg ? cityArg.split('=')[1].trim() : null;
  const hours = hoursArg
    ? hoursArg.split('=')[1].split(',')
      .map((h) => parseInt(h.trim(), 10))
      .filter((h) => Number.isInteger(h) && h >= 0 && h <= 23)
    : [];
  const misconfigured = Boolean(cityArg) && (!city || hours.length === 0);
  return { city, hours, misconfigured, active: Boolean(city) && hours.includes(new Date().getUTCHours()) };
})();

// The time budget bounds the calls, not the process, and a run that never exits stops every later
// cron run. Everything written so far is committed per venue.
const MAX_RUN_MS = 3 * 60 * 60 * 1000;
const WATCHDOG_EXIT_CODE = 3;

// Never throws; a failure costs the rebuild, not the sweep.
async function rebuildBeforeSweep(runStartedAt) {
  const startedAt = Date.now();
  let rebuild;
  try {
    rebuild = await collectedBaselinesDue(pool, { at: runStartedAt });
  } catch (err) {
    console.error(`[ML:Realtime] Baseline stamps could not be read before the sweep (${describeDbError(err)}); no targeted rebuild.`);
    return Date.now() - startedAt;
  }
  if (!rebuild.due || rebuild.full === true) return Date.now() - startedAt;
  console.log(`[ML:Realtime] Baseline rebuild due: ${rebuild.reason}. Targeted, before the sweep, `
    + `for up to ${TARGETED_REBUILD_BUDGET_MS / 60000} minutes.`);
  try {
    // Harvested venues wait for the ship step (buildBaselines).
    const result = await refreshCollectedBaselines(pool, { targeted: true, deadline: startedAt + TARGETED_REBUILD_BUDGET_MS, includeHarvested: false });
    if (!result.ok) {
      console.error(`[ML:Realtime] Baseline refresh ${REFUSAL_MESSAGE}`);
    } else {
      console.log(`[ML:Realtime] Baselines refreshed (${result.upserted} changed, ${result.deleted} stale removed; `
        + `targeted: ${result.places} places averaged, ${result.left == null ? 'none read' : result.left} left for the next run`
        + `${result.timedOut ? ', stopped at its time limit' : ''}${result.marked ? '' : ', mark not moved'}).`);
    }
  } catch (err) {
    console.error(`[ML:Realtime] Baseline refresh failed: ${describeDbError(err)}`);
  }
  return Date.now() - startedAt;
}

async function run() {
  const watchdog = setTimeout(() => {
    console.error(`[ML:Realtime] Watchdog: still running after ${Math.round(MAX_RUN_MS / 60000)} minutes; exiting so the next scheduled run can start.`);
    process.exit(WATCHDOG_EXIT_CODE);
  }, MAX_RUN_MS);
  watchdog.unref();
  try {
    // This service runs every hour and is not the API process, so it is what can say the API is
    // down. Never throws. Required here so the collector's own tests never load the email stack.
    await require('../../services/apiUptimeCheck').runApiUptimeCheck({ db: pool });
    // The daily rebuild belongs to the run that STARTS in its hour; both asks use this
    // instant (buildBaselines, the daily hour is the hour the run started).
    const runStartedAt = new Date();
    const skipBaselines = process.argv.includes('--no-baseline-refresh');
    const beforeSweepMs = skipBaselines ? 0 : await rebuildBeforeSweep(runStartedAt);
    await collectRealtime({ beforeSweepMs });
    if (skipBaselines) {
      console.log('[ML:Realtime] Skipping the baseline refresh (--no-baseline-refresh); another collector owns it.');
    }
    if (!skipBaselines) {
      // Asked again, so a repair that landed during the sweep is rebuilt now. Unreadable stamps
      // mean rebuild.
      let rebuild;
      try {
        rebuild = await collectedBaselinesDue(pool, { at: runStartedAt });
      } catch (err) {
        rebuild = { due: true, full: true, reason: `the stamps could not be read (${describeDbError(err)})` };
      }
      if (rebuild.due && rebuild.full === true) {
        console.log(`[ML:Realtime] Baseline rebuild due: ${rebuild.reason}.`);
        try {
          console.log('[ML:Realtime] Refreshing venue baselines...');
          const result = await refreshCollectedBaselines(pool, { includeHarvested: false });
          if (!result.ok) {
            console.error(`[ML:Realtime] Baseline refresh ${REFUSAL_MESSAGE}`);
          } else {
            console.log(`[ML:Realtime] Baselines refreshed (${result.upserted} changed, ${result.deleted} stale removed; full)`);
          }
        } catch (err) {
          console.error(`[ML:Realtime] Baseline refresh failed: ${describeDbError(err)}`);
        }
      } else {
        console.log(`[ML:Realtime] Baselines current, rebuild skipped: ${rebuild.due
          ? `the targeted rebuild is due (${rebuild.reason}) and runs before a sweep, not after one`
          : rebuild.reason}.`);
      }

      // The trailing offset, refreshed after the baselines and not before.
      try {
        // Once a day the three statements run under EXPLAIN and say where
        // their time went (buildRecentDeviation.js, planDue).
        const dev = await buildRecentDeviation({ plan: planDue() });
        console.log(`[ML:Realtime] Recent-deviation offsets rebuilt `
          + `(${dev.written} venues written, ${dev.pruned} stale rows pruned, in ${dev.seconds.toFixed(1)}s: `
          + `${describeStatementSeconds(dev.statementSeconds)}).`);
        for (const [statement, line] of Object.entries(dev.plans || {})) {
          if (line) console.log(`[ML:Realtime] Recent-deviation plan, ${statement}: ${line}.`);
        }
      } catch (err) {
        console.error(`[ML:Realtime] Recent-deviation refresh failed: ${describeDbError(err)}`);
      }
    }

    // The game schedule, refreshed about once a day from here because nothing else runs
    // collectSportsSchedules.js, and serving and training both read ml_sports_events.
    await refreshSportsIfDue(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

module.exports = {
  run, classifyReading, liveAnswerColumns, LIVE_LOCAL_TIME_MAX, eventFeatureColumns, LABEL_LIVE, LABEL_FORECAST, PROVENANCE_REFUSAL,
  buildOpenHourMask, isOpenAtHour, OPEN_HOUR_PAD, loadOpenHourMasks,
  NARROWER_OPEN_HOUR_RULES, weekDayMasks, narrowRuleCalls, createNarrowRuleTally,
  createCallGate, sweepVenues, START_INTERVAL_MS, DEFAULT_MAX_IN_FLIGHT, MAX_IN_FLIGHT_CEILING,
  MIN_START_INTERVAL_MS, MAX_START_INTERVAL_MS,
  FILL_EARLY_STOP_MS, FILL_EARLY_STOP_NO_REBUILD_MS, TARGETED_REBUILD_BUDGET_MS,
  runTimeBudgetMs, parseFillCities, orderCityBlocks,
  FILL_SHARE_SPREAD, fillOpenShares, loadBusyNow, loadRecordedThisHour, holdoutFirst,
  createEventLookup, sharedEventRadiusKm, cellHalfDiagonalKm, EVENT_CELL_DEG, EVENT_SHARED_PAGE,
  cityEventDisks, EVENT_CITY_PAGE, EVENT_CITY_MAX_PAGES, EVENT_CITY_MAX_REACH_KM,
  storeReading,
};

if (require.main === module) {
  run().catch(err => {
    console.error(`[ML:Realtime] Fatal error: ${describeError(err)}`);
    pool.end();
    process.exit(1);
  });
}
