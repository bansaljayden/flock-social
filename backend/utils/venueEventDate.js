// A card that shows events to people has to know which ones have already happened, and
// free text cannot say.
const { instantForWallClock } = require('./venueZone');

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const GRACE_MS = 12 * 60 * 60 * 1000;
// A year ahead. A typo that dates an event 2062 would never show and never end.
const MAX_AHEAD_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

// True when the text is shaped like what the date picker sends, whether or not it names a
// real day.
function looksLikeEventDay(text) {
  return typeof text === 'string' && ISO_DAY.test(text.trim());
}

// 'YYYY-MM-DD' when the text is exactly a real calendar date, otherwise null.
function eventDay(text) {
  if (!looksLikeEventDay(text)) return null;
  const m = ISO_DAY.exec(text.trim());
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// The earliest date that still counts as upcoming, as 'YYYY-MM-DD'.
function firstUpcomingDay(now = new Date()) {
  return new Date(now.getTime() - GRACE_MS).toISOString().slice(0, 10);
}

// The latest date an owner may give an event, as 'YYYY-MM-DD'.
function lastAllowedDay(now = new Date()) {
  return new Date(now.getTime() + MAX_AHEAD_DAYS * DAY_MS).toISOString().slice(0, 10);
}

function isUpcoming(day, now = new Date()) {
  return typeof day === 'string' && day >= firstUpcomingDay(now);
}

// The next date of an event that is on every week: its first date, or the first one after it that
// still counts as upcoming.
function nextWeeklyDay(day, now = new Date()) {
  const from = firstUpcomingDay(now);
  if (day >= from) return day;
  const start = Date.parse(day);
  const weeks = Math.ceil((Date.parse(from) - start) / (7 * DAY_MS));
  return new Date(start + weeks * 7 * DAY_MS).toISOString().slice(0, 10);
}

const weekFrom = (day, weeks) => new Date(Date.parse(day) + weeks * 7 * DAY_MS).toISOString().slice(0, 10);

// The date an event is on, or on next when it repeats, or was last on when its last_date has gone;
// null when it has no calendar date.
function dayOfEvent(e, now = new Date()) {
  const day = eventDay(e && e.event_date);
  if (!day || e.repeats_weekly !== true) return day;
  const next = nextWeeklyDay(day, now);
  return e.last_date && next > e.last_date ? weekFrom(next, -1) : next;
}

// Whether a weekly event that is on that day is not on again.
const endsOn = (e, day) => Boolean(e.last_date) && weekFrom(day, 1) > e.last_date;

// Anything else ("doors at 9", "9:30", "late") is null: a bare "9:30" at a bar is almost
// never the morning, and a guess would put it first.
const TIME_12 = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s*m\.?$/i;
const TIME_24 = /^(\d{2}):(\d{2})$/;
function eventTimeMinutes(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  let m = TIME_12.exec(t);
  if (m) {
    const h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    return ((h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)) * 60 + min;
  }
  m = TIME_24.exec(t);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }
  return null;
}

// An hour before 4 AM belongs to the night it ends.
const NIGHT_ENDS_HOUR = 4;

// When an event with a starts_at begins in that zone, or null without one.
function startOfEvent(e, zone, now = new Date()) {
  if (!e.starts_at) return null;
  const [hour, minute] = e.starts_at.split(':').map(Number);
  const on = new Date(Date.parse(e.event_date) + (hour < NIGHT_ENDS_HOUR ? DAY_MS : 0));
  return instantForWallClock({ year: on.getUTCFullYear(), month: on.getUTCMonth() + 1, day: on.getUTCDate(), hour, minute }, zone, now.getTime());
}

// Minutes into the day an event is on, to sort by: 12:30 AM comes after 11 PM, and no readable hour last.
function minutesInNight(e) {
  const mins = eventTimeMinutes(e.starts_at || e.event_time);
  if (mins == null) return Infinity;
  return mins < NIGHT_ENDS_HOUR * 60 ? mins + 24 * 60 : mins;
}

// Soonest first: by day, then by start time where one can be read, then in the order
// given (the caller's own tie-break).
function soonestFirst(events) {
  const keyed = events.map((e, i) => ({ e, i, day: eventDay(e.event_date) || '', mins: minutesInNight(e) }));
  keyed.sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? -1 : 1;
    if (a.mins !== b.mins) return a.mins - b.mins;
    return a.i - b.i;
  });
  return keyed.map((k) => k.e);
}

// Why a date from the editor cannot be saved, or null when it can.
function eventDayProblem(text, now = new Date()) {
  if (!looksLikeEventDay(text)) return null;
  const day = eventDay(text);
  if (!day) return 'That date does not exist. Pick it again from the calendar.';
  if (day > lastAllowedDay(now)) return 'Pick a date within the next year.';
  return null;
}

module.exports = {
  eventDay,
  firstUpcomingDay,
  isUpcoming,
  nextWeeklyDay,
  dayOfEvent,
  endsOn,
  weekFrom,
  eventTimeMinutes,
  startOfEvent,
  minutesInNight,
  soonestFirst,
  eventDayProblem,
};
