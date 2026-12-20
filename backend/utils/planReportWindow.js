'use strict';
// An answer given after 9 AM the next morning could not count.

const { civilTime, instantForWallClock, validTimeZone, clockInZone, zoneOffsetMinutes } = require('./venueZone');

const HOUR_MS = 60 * 60 * 1000;
// The hour a night ends: a Tonight answer runs until 4 AM the next day
// (routes/availability.js, frontend lib/pulse.js).
const NIGHT_ROLL_HOUR = 4;
// Noon on the venue's clock, the day after the plan's night.
const REPORT_CLOSE_HOUR = 12;
// The window before this rule, kept as the floor.
const PLAN_REPORT_FLOOR_MS = 12 * HOUR_MS;
// A plan needs a second accepted member, as VERIFIED_PRESENCE_SQL does: one account can
// make a plan at any place id, so a solo plan certifies itself.
const MIN_ACCEPTED_MEMBERS = 2;
// How long after a plan began its lock-in and its members' yeses still count for this
// window.
const PLAN_JOIN_GRACE_MS = HOUR_MS;
// How far a device zone's offset may sit from the plan venue's solar time
// (longitude / 15) and still be taken as the venue's zone.
const DEVICE_ZONE_TOLERANCE_HOURS = 3;

/**
 * Noon on the venue's clock on the day after the plan's night, as an instant, or null
 * when the zone or the time cannot be read.
 */
function noonAfterNightMs(eventMs, zone) {
  const z = validTimeZone(zone);
  if (!z || !Number.isFinite(eventMs)) return null;
  const c = civilTime(eventMs, z);
  if (!c) return null;
  const nightShift = c.hour < NIGHT_ROLL_HOUR ? -1 : 0;
  const after = new Date(Date.UTC(c.year, c.month - 1, c.day + nightShift + 1));
  return instantForWallClock({
    year: after.getUTCFullYear(),
    month: after.getUTCMonth() + 1,
    day: after.getUTCDate(),
    hour: REPORT_CLOSE_HOUR,
    minute: 0,
  }, z);
}

/**
 * When a plan member's report stops counting: the later of noon after the night (venue
 * clock) and 12 hours after the start.
 */
function planReportClosesAtMs(eventMs, zone) {
  if (!Number.isFinite(eventMs)) return null;
  const floor = eventMs + PLAN_REPORT_FLOOR_MS;
  const noon = noonAfterNightMs(eventMs, zone);
  return noon == null ? floor : Math.max(floor, noon);
}

const asNumber = (v) => {
  if (v == null || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Null otherwise, including a plan with no readable time or longitude, and the window is
 * then the 12-hour floor.
 */
function deviceZoneForPlan(zone, plan) {
  const z = validTimeZone(zone);
  if (!z || !plan || typeof plan !== 'object') return null;
  const eventMs = asNumber(plan.event_ms);
  const longitude = asNumber(plan.venue_longitude);
  if (!Number.isFinite(eventMs) || !Number.isFinite(longitude)) return null;
  if (longitude < -180 || longitude > 180) return null;
  const offsetMinutes = zoneOffsetMinutes(eventMs, z);
  if (offsetMinutes == null) return null;
  return Math.abs(offsetMinutes / 60 - longitude / 15) <= DEVICE_ZONE_TOLERANCE_HOURS ? z : null;
}

/** Where one member's report on one plan stands against this window. */
function planReportStanding(plan, { venuePlaceId, nowMs, zone }) {
  if (!plan || typeof plan !== 'object') return null;
  const eventMs = asNumber(plan.event_ms);
  if (!Number.isFinite(eventMs) || !Number.isFinite(nowMs)) return null;
  const members = asNumber(plan.members_in_time);
  const eligible = plan.locked_in === true
    && plan.joined_in_time === true
    && plan.not_marked_absent === true
    && typeof plan.venue_id === 'string' && plan.venue_id === venuePlaceId
    && Number.isFinite(members) && members >= MIN_ACCEPTED_MEMBERS;
  const closesAtMs = planReportClosesAtMs(eventMs, zone);
  const started = nowMs >= eventMs;
  const open = closesAtMs != null && nowMs < closesAtMs;
  return {
    eventMs,
    eligible,
    started,
    closesAtMs,
    counts: eligible && started && open,
    windowClosed: eligible && closesAtMs != null && nowMs >= closesAtMs,
  };
}

/**
 * The plan's start on the venue's clock, { day (0 = Sunday), hour }, for the bucket keys
 * a report inside the plan's window is filed under.
 */
function planClock(eventMs, zone) {
  const z = validTimeZone(zone);
  if (!z || !Number.isFinite(eventMs)) return null;
  const c = clockInZone(eventMs, z);
  return c ? { day: c.day, hour: c.hour } : null;
}

module.exports = {
  NIGHT_ROLL_HOUR,
  REPORT_CLOSE_HOUR,
  PLAN_REPORT_FLOOR_MS,
  MIN_ACCEPTED_MEMBERS,
  PLAN_JOIN_GRACE_MS,
  DEVICE_ZONE_TOLERANCE_HOURS,
  noonAfterNightMs,
  planReportClosesAtMs,
  deviceZoneForPlan,
  planReportStanding,
  planClock,
};
