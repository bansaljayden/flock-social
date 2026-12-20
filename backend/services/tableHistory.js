'use strict';
// What the seatings say about a venue's tables.

const pool = require('../config/database');
const { validTimeZone, clockInZone } = require('../utils/venueZone');
const {
  STATE_WORDS, TABLES_STALE_AFTER_MINUTES, noteTableClash, wantsTableAlerts,
} = require('./sensorTables');
const { listIncomingFlocks, partyOf } = require('./incomingFlocks');

// The window the turn medians read (likely_free_at, the waits, the public
// summary's busy hours), and the default and bounds of GET /tables/stats.
const TURN_WINDOW_DAYS = 28;
const STATS_DAYS_MIN = 7;
const STATS_DAYS_MAX = 90;
// How far back the largest party seen at a table stands in for its seat count.
const SEATS_WINDOW_DAYS = 30;
const MIN_SEATINGS_FOR_MEDIAN = 20;
// A closed seating longer than this is an outage or a gap, not a turn, and
// is left out of every figure (the header says why).
const MAX_TURN_HOURS = 6;
// A table whose seats nobody has counted (no C from the unit, no party seen) fits a party
// up to this big: the common restaurant table.
const UNKNOWN_SEATS_FIT_UP_TO = 4;
const WAIT_PARTIES = Object.freeze([2, 4, 6, 8]);
const FULL_SHARE_MIN = 0.5;
const FULL_HOURS_MIN_DAYS = 4;
const FULL_HOURS_MIN_READINGS = 10;
// A floor whose newest row is older than this is no table data at all to the
// public summary (the owner's routes still show it, marked stale).
const SUMMARY_MAX_AGE_HOURS = 24;
const PUBLIC_PARTY_DEFAULT = 2;
const PUBLIC_PARTY_MAX = 30;
const SUMMARIES_MAX_PLACES = 50;

// The venue's zone, from the corpus.
const VENUE_ZONES_SQL = 'SELECT google_place_id, timezone FROM ml_venues WHERE google_place_id = ANY($1::varchar[])';

/**
 * The IANA zone of each place the corpus knows, as a Map of place id to zone (absent, or
 * null, when unknown or unusable).
 */
async function venueTimeZones(placeIds) {
  const zones = new Map();
  if (!placeIds.length) return zones;
  try {
    const { rows } = await pool.query(VENUE_ZONES_SQL, [placeIds]);
    for (const r of rows) zones.set(r.google_place_id, validTimeZone(r.timezone));
  } catch (err) {
    console.error('Venue time zone lookup failed; table hours are read in UTC:', err.message);
  }
  return zones;
}

async function venueTimeZone(placeId) {
  return (await venueTimeZones([placeId])).get(placeId) || null;
}

// A zone the SQL below can be handed: the venue's, or UTC.
const zoneOrUtc = (zone) => zone || 'UTC';

// Run a by-place, by-zone statement ($1 place ids, $2 their zones, $3 days, then whatever
// `extra` the statement takes).
async function queryInZones(sql, placeIds, zones, days, extra = []) {
  const named = placeIds.map((id) => zoneOrUtc(zones.get(id)));
  try {
    const { rows } = await pool.query(sql, [placeIds, named, days, ...extra]);
    return { rows, fellBack: false };
  } catch (err) {
    if (err.code !== '22023' || named.every((z) => z === 'UTC')) throw err;
    console.error('Postgres refused a venue time zone; table hours are read in UTC:', err.message);
    const { rows } = await pool.query(sql, [placeIds, placeIds.map(() => 'UTC'), days, ...extra]);
    return { rows, fellBack: true };
  }
}

// The turn medians: how long parties sit, by weekday and hour, per venue.
const TURN_MEDIANS_SQL = `
  SELECT g.venue_place_id, g.dow, g.hour,
         COUNT(*)::int AS seatings,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY g.turn_minutes) AS median,
         AVG(CASE WHEN g.waited THEN 1.0 ELSE 0.0 END) AS waited_share,
         COUNT(g.clear_minutes)::int AS cleared,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY g.clear_minutes) AS clear_median
    FROM (
      SELECT s.venue_place_id,
             EXTRACT(DOW FROM (s.seated_at AT TIME ZONE z.zone))::int AS dow,
             EXTRACT(HOUR FROM (s.seated_at AT TIME ZONE z.zone))::int AS hour,
             (EXTRACT(EPOCH FROM (s.left_at - s.seated_at)) / 60)::float8 AS turn_minutes,
             s.waited,
             (EXTRACT(EPOCH FROM (s.cleared_at - s.left_at)) / 60)::float8 AS clear_minutes
        FROM sensor_table_seatings s
        JOIN unnest($1::varchar[], $2::text[]) AS z(place_id, zone) ON z.place_id = s.venue_place_id
       WHERE s.left_at IS NOT NULL
         AND s.seated_at >= NOW() - ($3::int * INTERVAL '1 day')
         AND s.left_at - s.seated_at <= ($4::int * INTERVAL '1 hour')
    ) g
   GROUP BY GROUPING SETS ((g.venue_place_id, g.dow, g.hour), (g.venue_place_id))`;

const numberOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const cellKey = (dow, hour) => `${dow}:${hour}`;

/**
 * The medians over the last `days` days for every place in `placeIds`, each in its zone:
 * { byVenue: Map<placeId, { overall, cells }>, fellBack }.
 */
async function turnMedians(placeIds, zones, days = TURN_WINDOW_DAYS) {
  const byVenue = new Map();
  if (!placeIds.length) return { byVenue, fellBack: false };
  const { rows, fellBack } = await queryInZones(TURN_MEDIANS_SQL, placeIds, zones, days, [MAX_TURN_HOURS]);
  for (const r of rows) {
    let v = byVenue.get(r.venue_place_id);
    if (!v) {
      v = { overall: { seatings: 0, median: null, waited_share: null, cleared: 0, clear_median: null }, cells: new Map() };
      byVenue.set(r.venue_place_id, v);
    }
    if (r.dow === null || r.dow === undefined) {
      v.overall = {
        seatings: Number(r.seatings),
        median: numberOrNull(r.median),
        waited_share: numberOrNull(r.waited_share),
        cleared: Number(r.cleared),
        clear_median: numberOrNull(r.clear_median),
      };
    } else {
      const dow = Number(r.dow);
      const hour = Number(r.hour);
      v.cells.set(cellKey(dow, hour), { dow, hour, seatings: Number(r.seatings), median: numberOrNull(r.median) });
    }
  }
  return { byVenue, fellBack };
}

// The turn median a seating started at (dow, hour) may be built on: the cell's when it
// has enough seatings, else the venue's overall when that has, else null.
function medianFor(venue, dow, hour) {
  if (!venue) return null;
  const cell = venue.cells.get(cellKey(dow, hour));
  if (cell && cell.seatings >= MIN_SEATINGS_FOR_MEDIAN && cell.median !== null) return cell.median;
  const all = venue.overall;
  if (all && all.seatings >= MIN_SEATINGS_FOR_MEDIAN && all.median !== null) return all.median;
  return null;
}

function likelyFreeAt(since, zone, venue) {
  const ms = new Date(since).getTime();
  if (!Number.isFinite(ms)) return null;
  const clock = clockInZone(ms, zoneOrUtc(zone));
  if (!clock) return null;
  const median = medianFor(venue, clock.day, clock.hour);
  return median === null ? null : new Date(ms + Math.round(median * 60000));
}

// The floor, with the seats fallback joined in.
const TABLE_FLOOR_SQL = `
  SELECT s.venue_place_id, s.sensor_device_id, s.table_no, s.people, s.state, s.state_since, s.seats, s.updated_at,
         s.updated_at < NOW() - $2::int * INTERVAL '1 minute' AS stale,
         m.party_max AS party_max_seen
    FROM sensor_table_states s
    LEFT JOIN (
      SELECT g.venue_place_id, g.sensor_device_id, g.table_no, NULLIF(MAX(g.party_max), 0) AS party_max
        FROM sensor_table_seatings g
       WHERE g.venue_place_id = ANY($1::varchar[])
         AND g.seated_at >= NOW() - ($3::int * INTERVAL '1 day')
       GROUP BY g.venue_place_id, g.sensor_device_id, g.table_no
    ) m ON m.venue_place_id = s.venue_place_id AND m.sensor_device_id = s.sensor_device_id AND m.table_no = s.table_no
   WHERE s.venue_place_id = ANY($1::varchar[])
   ORDER BY s.venue_place_id, s.table_no, s.updated_at DESC, s.sensor_device_id`;

/** Unit ids stay in the rows and never leave this module except in the clash note. */
async function readFloors(placeIds) {
  const floors = new Map();
  if (!placeIds.length) return floors;
  const { rows } = await pool.query(TABLE_FLOOR_SQL, [placeIds, TABLES_STALE_AFTER_MINUTES, SEATS_WINDOW_DAYS]);
  const clashes = new Map();
  for (const r of rows) {
    let f = floors.get(r.venue_place_id);
    if (!f) {
      f = { kept: [], newest: r, stale: r.stale === true };
      floors.set(r.venue_place_id, f);
    }
    if (new Date(r.updated_at) > new Date(f.newest.updated_at)) {
      f.newest = r;
      f.stale = r.stale === true;
    }
    const last = f.kept[f.kept.length - 1];
    if (last && Number(last.table_no) === Number(r.table_no)) {
      // The same number from another unit. The rows arrive newest first, so
      // the row already kept is the newer one; this one is only noted.
      if (!clashes.has(r.venue_place_id)) clashes.set(r.venue_place_id, []);
      clashes.get(r.venue_place_id).push({ table_no: Number(r.table_no), shown: last.sensor_device_id, hidden: r.sensor_device_id });
      continue;
    }
    f.kept.push(r);
  }
  for (const [placeId, list] of clashes) noteTableClash(placeId, list);
  return floors;
}

const hasParty = (r) => r.state === 's' || r.state === 'w';

// Rows a unit refreshed inside TABLES_STALE_AFTER_MINUTES (the per-row stale the floor
// read computes): what "open now", a fit, a wait and a suggestion may be built on.
const liveRows = (kept) => kept.filter((r) => r.stale !== true);

// The seats a fit is judged on (item 3 of the contract): the unit's count,
// else the largest party seen at the table, else unknown.
function seatsOf(r) {
  if (r.seats !== null && r.seats !== undefined) return Number(r.seats);
  if (r.party_max_seen !== null && r.party_max_seen !== undefined) return Number(r.party_max_seen);
  return null;
}

function fits(seats, party) {
  if (seats !== null) return seats >= party;
  return party <= UNKNOWN_SEATS_FIT_UP_TO ? true : null;
}

const fitOf = (r, party) => fits(seatsOf(r), party);

// Each kept row's likely_free_at (a Date or null), once per floor read.
function likelyByTable(kept, zone, venue) {
  const out = new Map();
  for (const r of kept) out.set(Number(r.table_no), hasParty(r) ? likelyFreeAt(r.state_since, zone, venue) : null);
  return out;
}

function openFor(kept, party) {
  let unknown = null;
  for (const r of kept) {
    if (r.state !== 'f') continue;
    const fit = fitOf(r, party);
    if (fit === true) return { fits: true, row: r };
    if (fit === null && unknown === null) unknown = r;
  }
  return unknown ? { fits: null, row: unknown } : { fits: false, row: null };
}

// The seated or waiting table known to fit that is likely free soonest, among
// those with a likely_free_at before `beforeMs` (no bound when null), or null.
function soonestFitting(kept, party, likely, beforeMs = null) {
  let best = null;
  let bestAt = null;
  for (const r of kept) {
    if (!hasParty(r) || fitOf(r, party) !== true) continue;
    const at = likely.get(Number(r.table_no));
    if (!at) continue;
    if (beforeMs !== null && at.getTime() >= beforeMs) continue;
    if (bestAt === null || at.getTime() < bestAt.getTime()) {
      best = r;
      bestAt = at;
    }
  }
  return best ? { row: best, at: bestAt } : null;
}

// Whole minutes from now until `at`, never negative: a table past its likely
// time is "0", not a countdown below zero.
function minutesUntil(at, nowMs) {
  return Math.max(0, Math.ceil((at.getTime() - nowMs) / 60000));
}

// One table as the owner's floor shows it: the unit's seat count and the largest party
// seen apart, each null when there is none.
function tableView(r, likely) {
  const at = likely.get(Number(r.table_no));
  return {
    number: Number(r.table_no),
    people: Number(r.people),
    state: STATE_WORDS[r.state],
    since: new Date(r.state_since).toISOString(),
    updated_at: new Date(r.updated_at).toISOString(),
    stale: r.stale === true,
    seats: r.seats === null || r.seats === undefined ? null : Number(r.seats),
    party_max: r.party_max_seen === null || r.party_max_seen === undefined ? null : Number(r.party_max_seen),
    likely_free_at: at && r.stale !== true ? at.toISOString() : null,
  };
}

// The floor, its medians and its zone for one place, read together: the zone and the
// floor in parallel, the medians once the zone is known.
async function floorContext(placeId) {
  const [zones, floors] = await Promise.all([venueTimeZones([placeId]), readFloors([placeId])]);
  const zone = zones.get(placeId) || null;
  const turns = await turnMedians([placeId], zones);
  const floor = floors.get(placeId) || null;
  const venue = turns.byVenue.get(placeId) || null;
  const likely = likelyByTable(floor ? floor.kept : [], turns.fellBack ? null : zone, venue);
  return { zone, floor, venue, likely };
}

// The floor's clock words, shared by the floor and the waits.
function floorClock(floor) {
  if (!floor) return { updated_at: null, stale: true };
  return { updated_at: new Date(floor.newest.updated_at).toISOString(), stale: floor.stale };
}

/**
 * GET /tables: { tables: [{ number, people, state, since, seats, party_max,
 * likely_free_at, updated_at, stale }], updated_at, stale, next_free }.
 */
async function ownerFloor(placeId) {
  const { floor, likely } = await floorContext(placeId);
  if (!floor) return { tables: [], updated_at: null, stale: true, next_free: null };
  let longestSeated = null;
  for (const r of liveRows(floor.kept)) {
    if (hasParty(r) && (longestSeated === null || new Date(r.state_since) < new Date(longestSeated.state_since))) {
      longestSeated = r;
    }
  }
  return {
    tables: floor.kept.map((r) => tableView(r, likely)),
    ...floorClock(floor),
    next_free: longestSeated ? Number(longestSeated.table_no) : null,
  };
}

/**
 * GET /tables/waits: { updated_at, stale, by_party: [{ party, open_now, minutes, table }]
 * } for parties of 2, 4, 6 and 8, over the live units' rows.
 */
async function tableWaits(placeId, nowMs = Date.now()) {
  const { floor, likely } = await floorContext(placeId);
  const kept = floor ? liveRows(floor.kept) : [];
  return {
    ...floorClock(floor),
    by_party: WAIT_PARTIES.map((party) => waitFor(kept, party, likely, nowMs)),
  };
}

function waitFor(kept, party, likely, nowMs) {
  const open = openFor(kept, party);
  if (open.fits === true) return { party, open_now: true, minutes: 0, table: Number(open.row.table_no) };
  // A free table that might seat the party: no wait is said for a party that
  // may not have to wait at all.
  if (open.fits === null) return { party, open_now: null, minutes: null, table: Number(open.row.table_no) };
  const soon = soonestFitting(kept, party, likely);
  if (!soon) return { party, open_now: false, minutes: null, table: null };
  return { party, open_now: false, minutes: minutesUntil(soon.at, nowMs), table: Number(soon.row.table_no) };
}

/** Over the live units' rows. */
async function tableIncoming(placeId) {
  const [flocks, ctx] = await Promise.all([listIncomingFlocks(placeId), floorContext(placeId)]);
  const kept = ctx.floor ? liveRows(ctx.floor.kept) : [];
  return {
    flocks: flocks.map((f) => {
      const party = partyOf(f);
      return {
        id: f.id,
        // As the feed hands it over, so the two routes agree about a plan.
        event_time: f.event_time,
        status: f.status,
        party,
        suggestion: suggestionFor(kept, party, naiveUtcInstant(f.event_time), ctx.likely),
      };
    }),
  };
}

// The instant is rebuilt from the wall clock the Date carries, so "before the plan's
// time" means the same thing on both.
function naiveUtcInstant(v) {
  if (v instanceof Date) {
    return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds(), v.getMilliseconds());
  }
  return new Date(v).getTime();
}

function suggestionFor(kept, party, eventTimeMs, likely) {
  const open = openFor(kept, party);
  if (open.fits === true) return { table: Number(open.row.table_no), free_now: true, likely_free_at: null };
  const soon = soonestFitting(kept, party, likely, Number.isFinite(eventTimeMs) ? eventTimeMs : null);
  if (!soon) return null;
  return { table: Number(soon.row.table_no), free_now: false, likely_free_at: soon.at.toISOString() };
}

// GET /tables/stats: the turn, wait and clear figures, and the full hours.
const FULL_HOURS_SQL = `
  SELECT v.venue_place_id,
         EXTRACT(DOW FROM (v.recorded_at AT TIME ZONE z.zone))::int AS dow,
         EXTRACT(HOUR FROM (v.recorded_at AT TIME ZONE z.zone))::int AS hour,
         COUNT(*)::int AS readings,
         COUNT(DISTINCT (v.recorded_at AT TIME ZONE z.zone)::date)::int AS days,
         COUNT(*) FILTER (WHERE v.tables_occupied = v.tables_total)::int AS full_readings
    FROM venue_sensor_data v
    JOIN unnest($1::varchar[], $2::text[]) AS z(place_id, zone) ON z.place_id = v.venue_place_id
   WHERE v.tables_total > 0
     AND v.recorded_at >= NOW() - ($3::int * INTERVAL '1 day')
   GROUP BY 1, 2, 3`;

async function fullHours(placeIds, zones, days = TURN_WINDOW_DAYS) {
  const byVenue = new Map();
  if (!placeIds.length) return { byVenue, fellBack: false };
  const { rows, fellBack } = await queryInZones(FULL_HOURS_SQL, placeIds, zones, days);
  for (const r of rows) {
    const readings = Number(r.readings);
    if (!(readings >= FULL_HOURS_MIN_READINGS) || !(Number(r.days) >= FULL_HOURS_MIN_DAYS)) continue;
    const share = Number(r.full_readings) / readings;
    if (share < FULL_SHARE_MIN) continue;
    if (!byVenue.has(r.venue_place_id)) byVenue.set(r.venue_place_id, []);
    byVenue.get(r.venue_place_id).push({ dow: Number(r.dow), hour: Number(r.hour), share: Math.round(share * 100) / 100 });
  }
  for (const list of byVenue.values()) list.sort((a, b) => a.dow - b.dow || a.hour - b.hour);
  return { byVenue, fellBack };
}

async function tableStats(placeId, days = TURN_WINDOW_DAYS) {
  const zones = await venueTimeZones([placeId]);
  const [turns, full] = await Promise.all([
    turnMedians([placeId], zones, days),
    fullHours([placeId], zones, days),
  ]);
  const venue = turns.byVenue.get(placeId) || null;
  const all = venue ? venue.overall : { seatings: 0, median: null, waited_share: null, cleared: 0, clear_median: null };
  const enough = all.seatings >= MIN_SEATINGS_FOR_MEDIAN;
  const byHour = venue ? [...venue.cells.values()] : [];
  byHour.sort((a, b) => a.dow - b.dow || a.hour - b.hour);
  const fellBack = turns.fellBack || full.fellBack;
  return {
    days,
    seatings: all.seatings,
    turn_minutes: {
      median: enough ? round1(all.median) : null,
      by_hour: byHour.map((c) => ({
        dow: c.dow,
        hour: c.hour,
        median: c.seatings >= MIN_SEATINGS_FOR_MEDIAN ? round1(c.median) : null,
        seatings: c.seatings,
      })),
    },
    waited_share: enough && all.waited_share !== null ? Math.round(all.waited_share * 1000) / 1000 : null,
    clear_minutes_median: all.cleared >= MIN_SEATINGS_FOR_MEDIAN ? round1(all.clear_median) : null,
    full_hours: full.byVenue.get(placeId) || [],
    timeZone: fellBack ? null : (zones.get(placeId) || null),
  };
}

// The owner's two switches: GET and PUT /tables/settings.
const TABLE_SETTINGS_READ_SQL = `
  SELECT tables_in_app, notification_prefs
    FROM venue_profiles
   WHERE user_id = $1 AND google_place_id = $2 AND verified = true
   LIMIT 1`;

const TABLE_SETTINGS_WRITE_SQL = `
  UPDATE venue_profiles
     SET tables_in_app = COALESCE($3::boolean, tables_in_app),
         notification_prefs = CASE WHEN $4::boolean IS NULL THEN notification_prefs
                                   ELSE (CASE WHEN jsonb_typeof(notification_prefs) = 'object'
                                              THEN notification_prefs ELSE '{}'::jsonb END)
                                        || jsonb_build_object('tables', $4::boolean) END,
         updated_at = NOW()
   WHERE user_id = $1 AND google_place_id = $2 AND verified = true
   RETURNING tables_in_app, notification_prefs`;

function settingsView(row) {
  return { show_in_app: row.tables_in_app !== false, alerts: wantsTableAlerts(row.notification_prefs) };
}

/** { show_in_app, alerts } for the caller's verified claim on the place, or null. */
async function readTableSettings(callerId, placeId) {
  const { rows } = await pool.query(TABLE_SETTINGS_READ_SQL, [callerId, placeId]);
  return rows.length ? settingsView(rows[0]) : null;
}

async function writeTableSettings(callerId, placeId, { showInApp = null, alerts = null }) {
  const { rows } = await pool.query(TABLE_SETTINGS_WRITE_SQL, [callerId, placeId, showInApp, alerts]);
  return rows.length ? settingsView(rows[0]) : null;
}

// What the Flock app may know about a venue's tables.
const HIDDEN_IN_APP_SQL = `
  SELECT google_place_id
    FROM venue_profiles
   WHERE google_place_id = ANY($1::varchar[])
     AND verified = true
     AND tables_in_app = false`;

async function hiddenInApp(placeIds) {
  const { rows } = await pool.query(HIDDEN_IN_APP_SQL, [placeIds]);
  return new Set(rows.map((r) => r.google_place_id));
}

/** A venue without a fresh floor, or whose owner hides its tables from the app, is absent. */
async function publicSummaries(placeIds, party = PUBLIC_PARTY_DEFAULT, nowMs = Date.now()) {
  const entries = [];
  const ids = [...new Set(placeIds)];
  if (!ids.length) return {};
  const floors = await readFloors(ids);
  const fresh = [...floors.entries()]
    .filter(([, f]) => nowMs - new Date(f.newest.updated_at).getTime() <= SUMMARY_MAX_AGE_HOURS * 3600 * 1000)
    .map(([id]) => id);
  if (!fresh.length) return {};
  const hidden = await hiddenInApp(fresh);
  const shown = fresh.filter((id) => !hidden.has(id));
  if (!shown.length) return {};
  const zones = await venueTimeZones(shown);
  const [turns, full] = await Promise.all([turnMedians(shown, zones), fullHours(shown, zones)]);
  for (const id of shown) {
    const floor = floors.get(id);
    const zone = zones.get(id) || null;
    const kept = liveRows(floor.kept);
    // Each read's cells are looked up in the clock they were folded in: UTC
    // after a 22023 fallback, whatever zone the venue has.
    const likely = likelyByTable(kept, turns.fellBack ? null : zone, turns.byVenue.get(id) || null);
    const wait = waitFor(kept, party, likely, nowMs);
    entries.push([id, {
      open: kept.filter((r) => r.state === 'f').length,
      total: kept.length,
      party,
      fits_now: wait.open_now,
      wait_minutes: wait.minutes,
      busy_hours: (full.byVenue.get(id) || []).map((c) => ({ dow: c.dow, hour: c.hour })),
      timeZone: full.fellBack ? null : zone,
      ...floorClock(floor),
    }]);
  }
  // Place ids are external keys; __proto__ must be an ordinary own property.
  return Object.fromEntries(entries);
}

module.exports = {
  TURN_WINDOW_DAYS,
  STATS_DAYS_MIN,
  STATS_DAYS_MAX,
  SEATS_WINDOW_DAYS,
  MIN_SEATINGS_FOR_MEDIAN,
  MAX_TURN_HOURS,
  UNKNOWN_SEATS_FIT_UP_TO,
  WAIT_PARTIES,
  FULL_SHARE_MIN,
  FULL_HOURS_MIN_DAYS,
  FULL_HOURS_MIN_READINGS,
  SUMMARY_MAX_AGE_HOURS,
  PUBLIC_PARTY_DEFAULT,
  PUBLIC_PARTY_MAX,
  SUMMARIES_MAX_PLACES,
  venueTimeZone,
  venueTimeZones,
  turnMedians,
  medianFor,
  likelyFreeAt,
  readFloors,
  liveRows,
  seatsOf,
  fits,
  ownerFloor,
  tableWaits,
  tableIncoming,
  tableStats,
  fullHours,
  readTableSettings,
  writeTableSettings,
  publicSummaries,
};
