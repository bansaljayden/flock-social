// The offset in force at each hour comes from the zone's rules, and Google names the
// zone: Places API (New) `timeZone`, `{ id: "America/New_York" }`.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// The zone a venue's days are read in when nothing names its own: New York, where both
// live markets are, and the Monday digest's default (services/venueDigest.js).
const DEFAULT_VENUE_TIMEZONE = 'America/New_York';

// Anything else is not a zone and never reaches Intl.
const ZONE_NAME_RE = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

// ONE formatter, for the last zone asked about.
let memoZone = null;
let memoFormatter = null;

function formatterFor(zone) {
  if (zone === memoZone && memoFormatter) return memoFormatter;
  // Throws a RangeError for a name ICU does not know. Callers catch it.
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  memoZone = zone;
  memoFormatter = f;
  return f;
}

/** The zone name when this runtime can use it, else null. */
function validTimeZone(zone) {
  if (typeof zone !== 'string' || !ZONE_NAME_RE.test(zone)) return null;
  try {
    formatterFor(zone);
    return zone;
  } catch {
    return null;
  }
}

/** Google's `timeZone` off a Places payload, as a usable IANA name or null. */
function placeTimeZone(place) {
  const tz = place ? place.timeZone : null;
  if (typeof tz === 'string') return validTimeZone(tz);
  if (tz && typeof tz === 'object' && typeof tz.id === 'string') return validTimeZone(tz.id);
  return null;
}

/**
 * The wall clock in `zone` at instant `ms`: { year, month (1-12), day, hour (0-23),
 * minute, second }, or null for an unusable zone or instant.
 */
function civilTime(ms, zone) {
  if (!Number.isFinite(ms)) return null;
  let parts;
  try {
    parts = formatterFor(zone).formatToParts(ms);
  } catch {
    return null;
  }
  const f = {};
  for (const p of parts) f[p.type] = p.value;
  const out = {
    year: Number(f.year),
    month: Number(f.month),
    day: Number(f.day),
    // hourCycle h23 prints midnight as 00; the modulo is for an ICU that
    // still says 24.
    hour: Number(f.hour) % 24,
    minute: Number(f.minute),
    second: Number(f.second),
  };
  for (const k of Object.keys(out)) {
    if (!Number.isInteger(out[k])) return null;
  }
  return out;
}

/** Weekday (0 = Sunday) of a civil date. */
function civilWeekday(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Minutes east of UTC in force in `zone` at instant `ms` (Google's sign: -240 is New York
 * in summer), or null.
 */
function zoneOffsetMinutes(ms, zone) {
  const c = civilTime(ms, zone);
  if (!c) return null;
  const wall = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second);
  const whole = ms - (((ms % 1000) + 1000) % 1000);
  return Math.round((wall - whole) / 60000);
}

// Wall-clock fields as the epoch number they would be if they were UTC. Two
// wall times compare equal exactly when these numbers do.
function wallNumber(year, month, day, hour, minute) {
  return Date.UTC(year, month - 1, day, hour, minute || 0);
}

function wallClockInstants(year, month, day, hour, minute, zone) {
  const wall = wallNumber(year, month, day, hour, minute);
  if (!Number.isFinite(wall)) return [];
  const found = new Set();
  // The offsets in force a day before, at, and a day after the wall time cover every
  // offset that could apply: no zone changes its clock twice inside two days.
  for (const probe of [wall - DAY_MS, wall, wall + DAY_MS]) {
    const off = zoneOffsetMinutes(probe, zone);
    if (off == null) continue;
    const t = wall - off * 60000;
    const back = civilTime(t, zone);
    if (back && wallNumber(back.year, back.month, back.day, back.hour, back.minute) === wall) {
      found.add(t);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** The one instant a wall-clock time stands for in `zone`. */
function instantForWallClock(wall, zone, nowMs = Date.now()) {
  const { year, month, day, hour } = wall || {};
  const minute = (wall && wall.minute) || 0;
  const found = wallClockInstants(year, month, day, hour, minute, zone);
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    // A showing's hour is the clock hour it falls in, from its top.
    const unfinished = found.find((t) => t - minute * 60000 + HOUR_MS > nowMs);
    return unfinished != null ? unfinished : found[0];
  }
  const w = wallNumber(year, month, day, hour, minute);
  if (!Number.isFinite(w)) return null;
  const before = zoneOffsetMinutes(w - DAY_MS, zone);
  return before == null ? null : w - before * 60000;
}

/**
 * The venue's hour and weekday at instant `ms`, plus the offset in force, or null for an
 * unusable zone.
 */
function clockInZone(ms, zone) {
  const c = civilTime(ms, zone);
  if (!c) return null;
  const offset = zoneOffsetMinutes(ms, zone);
  return {
    hour: c.hour,
    day: civilWeekday(c.year, c.month, c.day),
    utcOffsetMinutes: offset,
  };
}

/** Null for an unusable zone. */
function nextHourStart(ms, zone) {
  const from = civilTime(ms, zone);
  if (!from) return null;
  const fromHour = wallNumber(from.year, from.month, from.day, from.hour, 0);
  let at = ms - (((ms % 1000) + 1000) % 1000);
  let c = from;
  // A step that lands on the same hour again (a clock set back) or on an earlier one is
  // the only reason to take another.
  for (let i = 0; i < 4; i += 1) {
    at += ((60 - c.minute) * 60 - c.second) * 1000;
    c = civilTime(at, zone);
    if (!c) return null;
    if (wallNumber(c.year, c.month, c.day, c.hour, 0) > fromHour) return at;
  }
  return null;
}

/**
 * Null when this process's own clock has no such local time, which only happens inside a
 * daylight-saving gap in the SERVER's zone.
 */
function serverWallDate(year, month, day, hour) {
  const ts = new Date(year, month - 1, day, hour, 0, 0, 0);
  return (ts.getFullYear() === year && ts.getMonth() === month - 1
    && ts.getDate() === day && ts.getHours() === hour) ? ts : null;
}

/** An hour this process cannot represent (a gap in the server's own zone) is skipped. */
function zoneHourSlots(base, count, zone, nowMs = Date.now()) {
  const slots = [];
  if (!(base instanceof Date) || Number.isNaN(base.getTime())) return slots;
  let t = instantForWallClock({
    year: base.getFullYear(),
    month: base.getMonth() + 1,
    day: base.getDate(),
    hour: base.getHours(),
  }, zone, nowMs);
  // Room for the odd hour the server cannot represent; the walk never runs away.
  for (let step = 0; t != null && slots.length < count && step < count + 3; step += 1) {
    const c = civilTime(t, zone);
    if (!c) break;
    const ts = serverWallDate(c.year, c.month, c.day, c.hour);
    if (ts) slots.push({ ts, instantMs: t });
    t = nextHourStart(t, zone);
  }
  return slots;
}

module.exports = {
  validTimeZone,
  placeTimeZone,
  civilTime,
  civilWeekday,
  zoneOffsetMinutes,
  wallClockInstants,
  instantForWallClock,
  clockInZone,
  nextHourStart,
  serverWallDate,
  zoneHourSlots,
  HOUR_MS,
  DEFAULT_VENUE_TIMEZONE,
};
