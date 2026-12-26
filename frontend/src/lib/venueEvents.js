import { choiceOfClock, dateKeyOf, hourGoneAt, isSmallHour, nextHourChoice, nightOf, onNightOf, timeOfChoice, todayAt } from './planTime';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Null when it does not name a real day.
export const parseEventDay = (text) => {
  if (typeof text !== 'string') return null;
  const m = ISO_DAY.exec(text.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const day = new Date(y, mo, d);
  if (day.getFullYear() !== y || day.getMonth() !== mo || day.getDate() !== d) return null;
  return day;
};

// Today through a year on.
export const eventPickerBounds = (now = new Date()) => ({
  min: dateKeyOf(now),
  max: dateKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 365)),
});

const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (from, to) => Math.round((midnight(to) - midnight(from)) / DAY_MS);
const weekdayName = (day) => day.toLocaleDateString('en-US', { weekday: 'long' });
// And from when, while the next one is a week off or more.
const everyWeek = (day, now) => `Every ${weekdayName(day)}${daysBetween(now, day) >= 7
  ? ` from ${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}`;

// A weekly event is "Every Tuesday" on any day but its own and the one before. `at` is its hour:
// 12:30 AM ends the night of its day.
export const eventDayLabel = (text, now = new Date(), { nights = true, weekly = false, at = null } = {}) => {
  const day = parseEventDay(text);
  if (!day) return null;
  const today = midnight(todayAt(at, now));
  const days = daysBetween(today, day);
  if (weekly && days !== 0 && days !== 1) return everyWeek(day, today);
  if (days === -1) return nights ? 'Last night' : 'Yesterday';
  if (days === 0) return isSmallHour(at) ? 'Tonight' : 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days < 7) return weekdayName(day);
  return day.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(day.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
};

// "20:00" reads "8 PM".
export const timeShown = (time) => {
  const typed = typeof time === 'string' ? time.trim() : '';
  return (/^\d{2}:\d{2}$/.test(typed) && choiceOfClock(typed)) || typed;
};

// An older event with no calendar date keeps the words as typed.
export const eventWhenLine = (date, time, now = new Date(), kind) => {
  const t = timeShown(time);
  const label = eventDayLabel(date, now, { ...kind, at: t });
  if (label) return t ? `${label} · ${t}` : label;
  return [typeof date === 'string' ? date.trim() : '', t].filter(Boolean).join(' · ');
};

// By its first date: never "Today".
export const weeklyWhenLine = (firstDate, time, now = new Date()) => {
  const day = parseEventDay(firstDate);
  if (!day) return eventWhenLine(firstDate, time, now);
  return [everyWeek(day, now), timeShown(time)].filter(Boolean).join(' · ');
};

// { day, time } a plan made from an event starts with, or null once none is left to go to. A single
// event that began under two hours ago is planned for the next full hour, a weekly one that has begun
// for its next date. The server keeps an event until the morning after it, so its date can be
// yesterday here.
export const eventPlanWhen = (e, now = new Date()) => {
  const day = parseEventDay(e && e.event_date);
  if (!day) return null;
  const time = choiceOfClock(e.starts_at);
  const { h, min } = timeOfChoice(time);
  const today = dateKeyOf(todayAt(time, now));
  const startedBy = (key, at) => key === today && !!time
    && (isSmallHour(time) ? onNightOf(parseEventDay(key), h, min) <= at : hourGoneAt(time, at));
  const started = (key) => startedBy(key, now);
  const key = dateKeyOf(day);
  if (e.repeats_weekly !== true) {
    if (key < today) return null;
    if (!started(key)) return { day: key, time };
    if (startedBy(key, new Date(now.getTime() - 2 * HOUR_MS))) return null;
    return { day: dateKeyOf(nightOf(new Date(now.getTime() + HOUR_MS))), time: nextHourChoice(now) };
  }
  let next = day;
  while (dateKeyOf(next) < today || started(dateKeyOf(next))) {
    // A listed night says its following date where that is not simply a week later.
    next = next === day && e.next_date !== undefined
      ? parseEventDay(e.next_date)
      : new Date(next.getFullYear(), next.getMonth(), next.getDate() + 7);
    if (!next) return null;
  }
  return { day: dateKeyOf(next), time };
};

export const planDayChoice = (key, now = new Date()) => {
  const days = daysBetween(now, parseEventDay(key));
  return days === 0 || key === dateKeyOf(nightOf(now)) ? 'Tonight' : days === 1 ? 'Tomorrow' : key;
};

// Keyed by the public_status of GET /api/venue-dashboard/events.
export const EVENT_STATUS_LINE = {
  shown: 'Showing on your venue page in Flock.',
  shown_over21: 'Showing on your venue page to people we know are 21 or older.',
  needs_date: 'Not shown: it has no calendar date. Edit it and pick one.',
  past: 'Not shown: this date has passed.',
  other_place: 'Not shown: it was written for the place this account was linked to before.',
};
