// This file is apart from lib/venueTables.js on purpose.

import { lsGet, lsRemove, lsSet } from './storage';

// How long after one answer the next read goes out.
export const TABLES_READ_EVERY_MS = 15 * 1000;

// Cosmetic only, like every gate on this side: the tab's body is still what the server
// answers, and the first answer corrects the memory.
const TABLES_SEEN_KEY = 'flock_venue_tables_place';

export const tablesRemembered = (placeId) => {
  const stored = lsGet(TABLES_SEEN_KEY);
  if (!stored) return false;
  return placeId === null || placeId === undefined || stored === String(placeId);
};

export const rememberTables = (placeId) => {
  if (placeId === null || placeId === undefined || placeId === '') return;
  lsSet(TABLES_SEEN_KEY, String(placeId));
};

// Forgets `placeId`, and leaves a memory of another place alone.
export const forgetTables = (placeId) => {
  const stored = lsGet(TABLES_SEEN_KEY);
  if (stored && (placeId === null || placeId === undefined || stored === String(placeId))) lsRemove(TABLES_SEEN_KEY);
};

const TABLES_REFUSALS = [401, 403, 404];

// The plan refusal, for a venue that does have tables.
export const planLockedWithTables = (err) => !!err
  && err.status === 403
  && err.code === 'UPGRADE_REQUIRED'
  && !!err.data
  && err.data.has_tables === true;

// The 403 that asking again can change.
export const planCheckFailed = (err) => !!err
  && err.status === 403
  && !!err.data
  && (err.data.reason === 'ENTITLEMENT_UNAVAILABLE' || err.data.retryable === true);

// Reads now and again `everyMs` after each answer, until the function it returns is
// called.
function startLoop(read, good, onData, everyMs) {
  let stopped = false;
  let timer = null;
  const turn = () => {
    new Promise((resolve) => resolve(read()))
      .then(
        (data) => ({ data: good(data) ? data : null, refused: false, planLocked: false }),
        (err) => ({
          data: null,
          refused: TABLES_REFUSALS.includes(err && err.status) && !planCheckFailed(err),
          planLocked: planLockedWithTables(err),
        }),
      )
      .then(({ data, refused, planLocked }) => {
        if (stopped) return;
        onData(data, { planLocked, refused });
        if (!refused) timer = setTimeout(turn, everyMs);
      });
  };
  turn();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// An answer with a list under `key`, which is what every list route here answers with;
// anything else (a body with no list, null, a string) is a failure to ask again.
const hasList = (key) => (data) => !!data && Array.isArray(data[key]);

// The tables, every 15 seconds while the dashboard is open.
export function startTablesReading(read, onData, everyMs = TABLES_READ_EVERY_MS) {
  return startLoop(read, hasList('tables'), onData, everyMs);
}

export function startTableWaitsReading(read, onData, everyMs = TABLES_READ_EVERY_MS) {
  return startLoop(read, hasList('by_party'), onData, everyMs);
}

// GET .../tables/incoming: { flocks: [{ id, event_time, status, party, suggestion }] },
// the flocks with a plan here and the table that could seat each.
export const TABLE_INCOMING_READ_EVERY_MS = 60 * 1000;

export function startTableIncomingReading(read, onData, everyMs = TABLE_INCOMING_READ_EVERY_MS) {
  return startLoop(read, hasList('flocks'), onData, everyMs);
}

// What the dashboard holds after each answer, from what it held before.
function nextKeptState(prev, data, refused, key, nowMs) {
  if (data) return { ...data, readAt: nowMs };
  if (refused || !prev || !Array.isArray(prev[key])) return null;
  return prev.unrefreshed === true ? prev : { ...prev, unrefreshed: true };
}

export function nextTablesState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'tables', nowMs);
}

// The same rule for the waits (kept, dimmed, under "Couldn't refresh") and
// for the incoming flocks (kept, with the age of the list).
export function nextWaitsState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'by_party', nowMs);
}

export function nextIncomingState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'flocks', nowMs);
}

// The hours list out of GET .../tables/hours, or null for anything else.
export const tableHoursFrom = (data) => (data && Array.isArray(data.hours) ? data.hours : null);

// How many tables answers go by before a failed hours read is asked again:
// 20 turns of 15 seconds, about five minutes.
export const TABLE_HOURS_RETRY_EVERY_TURNS = 20;

// The venue's IANA zone off an hours answer, when the server sends one, or null.
export const tableHoursZoneFrom = (data) => (
  data && typeof data.timeZone === 'string' && data.timeZone && !/^(utc|etc\/utc)$/i.test(data.timeZone.trim())
    ? data.timeZone
    : null
);

// stop() drops a late answer.
function startOnceReading(read, parse, onAnswer, everyTurns) {
  let stopped = false;
  let out = false;
  let failed = false;
  let turns = 0;
  const go = () => {
    out = true;
    turns = 0;
    new Promise((resolve) => resolve(read()))
      .then((data) => parse(data), () => parse(undefined))
      .then((args) => {
        out = false;
        if (stopped) return;
        failed = args[0] === null;
        onAnswer(...args);
      });
  };
  go();
  return {
    turn: () => {
      turns += 1;
      if (failed && !out && turns >= everyTurns) go();
    },
    stop: () => { stopped = true; },
  };
}

export function startTableHoursReading(read, onHours, everyTurns = TABLE_HOURS_RETRY_EVERY_TURNS) {
  return startOnceReading(read, (data) => [tableHoursFrom(data), tableHoursZoneFrom(data)], onHours, everyTurns);
}

// The answer is the object itself when it has that shape, so a section can read its
// nulls; anything else is a failure.
export const tableStatsFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && (Object.prototype.hasOwnProperty.call(data, 'turn_minutes') || Object.prototype.hasOwnProperty.call(data, 'seatings'))
    ? data
    : null
);

export function startTableStatsReading(read, onStats, everyTurns = TABLE_HOURS_RETRY_EVERY_TURNS) {
  return startOnceReading(read, (data) => [tableStatsFrom(data)], onStats, everyTurns);
}

// GET .../tables/settings answers { show_in_app, alerts }, both true unless the owner has
// turned one off.
export const tableSettingsFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && (Object.prototype.hasOwnProperty.call(data, 'show_in_app') || Object.prototype.hasOwnProperty.call(data, 'alerts'))
    ? { show_in_app: data.show_in_app !== false, alerts: data.alerts !== false }
    : null
);

export function startTableSettingsReading(read, onSettings) {
  return startOnceReading(read, (data) => [tableSettingsFrom(data)], onSettings, Infinity);
}

// GET .../tables/camera-looks answers { day, timeZone, count, looks }.
export const tableCameraLooksFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && Number.isFinite(data.count) && Array.isArray(data.looks)
    ? data
    : null
);

export function startTableCameraLooksReading(read, onLooks, everyTurns = TABLE_HOURS_RETRY_EVERY_TURNS) {
  return startOnceReading(read, (data) => [tableCameraLooksFrom(data)], onLooks, everyTurns);
}
