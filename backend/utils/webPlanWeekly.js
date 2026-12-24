'use strict';
// A plan started on the website that is on every week. Its hour is a clock on the wall, so it is
// read in the plan's own zone and 7 PM stays 7 PM when the clocks change.
const { civilTime, civilWeekday, instantForWallClock } = require('./venueZone');

// Hours after its time a weekly plan moves to its next date: before the page calls a plan over
// (OVER_AFTER_MS in frontend/src/website/GuestInvite.js, six hours).
const MOVE_AFTER_HOURS = 5;
// A repeat nobody has answered for this long ends.
const QUIET_DAYS = 28;
// An answer is for one date. A weekly plan its host moves this far is on another week's, which is
// a new question (OTHER_WEEK_MS in frontend/src/website/GuestInvite.js).
const OTHER_WEEK_MS = 4 * 24 * 60 * 60 * 1000;

const two = (n) => String(n).padStart(2, '0');

/** { day: 0-6 (0 = Sunday), time: 'HH:MM' } where the plan is, or null for a plan that is on once. */
function weeklyClock(eventTime, zone) {
  if (!eventTime || !zone) return null;
  const c = civilTime(new Date(eventTime).getTime(), zone);
  if (!c) return null;
  return { day: civilWeekday(c.year, c.month, c.day), time: `${two(c.hour)}:${two(c.minute)}` };
}

/** The same weekday and hour in the first week still ahead of now, or null. */
function nextWeeklyTime(eventTime, zone, nowMs = Date.now()) {
  const from = new Date(eventTime).getTime();
  const c = civilTime(from, zone);
  if (!c) return null;
  const weeksGone = Math.max(0, Math.floor((nowMs - from) / (7 * 24 * 60 * 60 * 1000)));
  for (let week = weeksGone; week <= weeksGone + 2; week += 1) {
    const d = new Date(Date.UTC(c.year, c.month - 1, c.day + 7 * week));
    const at = instantForWallClock({
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: c.hour, minute: c.minute,
    }, zone, nowMs);
    if (at != null && at > nowMs && at > from) return new Date(at);
  }
  return null;
}

module.exports = { weeklyClock, nextWeeklyTime, MOVE_AFTER_HOURS, QUIET_DAYS, OTHER_WEEK_MS };
