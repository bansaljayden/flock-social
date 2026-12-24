import { lsGet, lsRemove, lsSet } from './storage';

export const TABLES_READ_EVERY_MS = 15 * 1000;

// Cosmetic only: the tab's body is still what the server answers.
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

// Until the function it returns is called.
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

// Anything else is a failure to ask again.
const hasList = (key) => (data) => !!data && Array.isArray(data[key]);

export function startTablesReading(read, onData, everyMs = TABLES_READ_EVERY_MS) {
  return startLoop(read, hasList('tables'), onData, everyMs);
}

export function startTableWaitsReading(read, onData, everyMs = TABLES_READ_EVERY_MS) {
  return startLoop(read, hasList('by_party'), onData, everyMs);
}

// GET .../tables/incoming: { flocks: [{ id, event_time, status, party, suggestion }] }
export const TABLE_INCOMING_READ_EVERY_MS = 60 * 1000;

export function startTableIncomingReading(read, onData, everyMs = TABLE_INCOMING_READ_EVERY_MS) {
  return startLoop(read, hasList('flocks'), onData, everyMs);
}

function nextKeptState(prev, data, refused, key, nowMs) {
  if (data) return { ...data, readAt: nowMs };
  if (refused || !prev || !Array.isArray(prev[key])) return null;
  return prev.unrefreshed === true ? prev : { ...prev, unrefreshed: true };
}

export function nextTablesState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'tables', nowMs);
}

// The last reading is kept, dimmed, under "Couldn't refresh".
export function nextWaitsState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'by_party', nowMs);
}

export function nextIncomingState(prev, data, refused, nowMs = Date.now()) {
  return nextKeptState(prev, data, refused, 'flocks', nowMs);
}

export const tableHoursFrom = (data) => (data && Array.isArray(data.hours) ? data.hours : null);

// 20 turns of 15 seconds: about five minutes before a failed hours read is asked again.
export const TABLE_HOURS_RETRY_EVERY_TURNS = 20;

// The venue's IANA zone, when the server sends one.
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

// The object itself, so a section can read its nulls.
export const tableStatsFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && (Object.prototype.hasOwnProperty.call(data, 'turn_minutes') || Object.prototype.hasOwnProperty.call(data, 'seatings'))
    ? data
    : null
);

export function startTableStatsReading(read, onStats, everyTurns = TABLE_HOURS_RETRY_EVERY_TURNS) {
  return startOnceReading(read, (data) => [tableStatsFrom(data)], onStats, everyTurns);
}

// { show_in_app, alerts }, both true unless the owner turned one off.
export const tableSettingsFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && (Object.prototype.hasOwnProperty.call(data, 'show_in_app') || Object.prototype.hasOwnProperty.call(data, 'alerts'))
    ? { show_in_app: data.show_in_app !== false, alerts: data.alerts !== false }
    : null
);

export function startTableSettingsReading(read, onSettings) {
  return startOnceReading(read, (data) => [tableSettingsFrom(data)], onSettings, Infinity);
}

// { day, timeZone, count, looks }
export const tableCameraLooksFrom = (data) => (
  data && typeof data === 'object' && !Array.isArray(data)
    && Number.isFinite(data.count) && Array.isArray(data.looks)
    ? data
    : null
);

export function startTableCameraLooksReading(read, onLooks, everyTurns = TABLE_HOURS_RETRY_EVERY_TURNS) {
  return startOnceReading(read, (data) => [tableCameraLooksFrom(data)], onLooks, everyTurns);
}
