// A venue's own events, as the venue card and the owner's dashboard print them.
import { choiceOfClock, hourGoneAt, nextHourChoice } from './planTime';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Local midnight of a 'YYYY-MM-DD' that names a real day, otherwise null.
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

// The picker's own format for a local date.
export const localDayString = (d) => (
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
);

// What the date picker offers: today on the owner's calendar through a year on.
export const eventPickerBounds = (now = new Date()) => ({
  min: localDayString(now),
  max: localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 365)),
});

const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (from, to) => Math.round((midnight(to) - midnight(from)) / DAY_MS);
const weekdayName = (day) => day.toLocaleDateString('en-US', { weekday: 'long' });
// "Every Tuesday", and from when while the next one is a week off or more.
const everyWeek = (day, now) => `Every ${weekdayName(day)}${daysBetween(now, day) >= 7
  ? ` from ${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}`;

// "Today", "Tomorrow", a weekday inside the coming week, or "Sat, Nov 1". A weekly event is
// "Every Tuesday" on any day but its own and the one before.
export const eventDayLabel = (text, now = new Date(), { nights = true, weekly = false } = {}) => {
  const day = parseEventDay(text);
  if (!day) return null;
  const today = midnight(now);
  const days = daysBetween(now, day);
  if (weekly && days !== 0 && days !== 1) return everyWeek(day, now);
  if (days === -1) return nights ? 'Last night' : 'Yesterday';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days < 7) return weekdayName(day);
  return day.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(day.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
};

// "20:00" reads "8 PM", like every other time in the app.
export const timeShown = (time) => {
  const typed = typeof time === 'string' ? time.trim() : '';
  return (/^\d{2}:\d{2}$/.test(typed) && choiceOfClock(typed)) || typed;
};

// One line for when an event is: the day as above with the owner's time after
// it, or, for an older event with no calendar date, the words as typed.
export const eventWhenLine = (date, time, now = new Date(), kind) => {
  const label = eventDayLabel(date, now, kind);
  const t = timeShown(time);
  if (label) return t ? `${label} · ${t}` : label;
  return [typeof date === 'string' ? date.trim() : '', t].filter(Boolean).join(' · ');
};

// A weekly event as its owner sees it, by its first date: never "Today".
export const weeklyWhenLine = (firstDate, time, now = new Date()) => {
  const day = parseEventDay(firstDate);
  if (!day) return eventWhenLine(firstDate, time, now);
  return [everyWeek(day, now), timeShown(time)].filter(Boolean).join(' · ');
};

// The day and hour a plan made from an event on a card starts with: { day: 'YYYY-MM-DD', time: '7 PM'
// or null }, or null once there is none left to go to. A single one that began under two hours ago is
// planned for the next full hour, and a weekly one that has begun for its next date. The server keeps
// an event until the morning after it, so its date can be yesterday here.
export const eventPlanWhen = (e, now = new Date()) => {
  const day = parseEventDay(e && e.event_date);
  if (!day) return null;
  const time = choiceOfClock(e.starts_at);
  const today = localDayString(now);
  const started = (key) => key === today && !!time && hourGoneAt(time, now);
  const key = localDayString(day);
  if (e.repeats_weekly !== true) {
    if (key < today) return null;
    if (!started(key)) return { day: key, time };
    return hourGoneAt(time, new Date(now.getTime() - 2 * HOUR_MS)) ? null : { day: key, time: nextHourChoice(now) };
  }
  let next = day;
  while (localDayString(next) < today || started(localDayString(next))) {
    // A listed night says its following date where that is not simply a week later.
    next = next === day && e.next_date !== undefined
      ? parseEventDay(e.next_date)
      : new Date(next.getFullYear(), next.getMonth(), next.getDate() + 7);
    if (!next) return null;
  }
  return { day: localDayString(next), time };
};

// That day as the create form's own choices name it.
export const planDayChoice = (key, now = new Date()) => {
  const days = daysBetween(now, parseEventDay(key));
  return days === 0 ? 'Tonight' : days === 1 ? 'Tomorrow' : key;
};

// What the owner's list says under each event, keyed by the public_status the server
// works out by the card's own rules (GET /api/venue-dashboard/events).
export const EVENT_STATUS_LINE = {
  shown: 'Showing on your venue page in Flock.',
  needs_date: 'Not shown: it has no calendar date. Edit it and pick one.',
  past: 'Not shown: this date has passed.',
  other_place: 'Not shown: it was written for the place this account was linked to before.',
};
