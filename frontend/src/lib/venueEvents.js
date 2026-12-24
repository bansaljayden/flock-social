// A venue's own events, as the venue card and the owner's dashboard print them.
import { choiceOfClock } from './planTime';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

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

// "Today", "Tomorrow", a weekday inside the coming week, or "Sat, Nov 1".
export const eventDayLabel = (text, now = new Date(), { nights = true } = {}) => {
  const day = parseEventDay(text);
  if (!day) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((day - today) / DAY_MS);
  if (days === -1) return nights ? 'Last night' : 'Yesterday';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days < 7) return day.toLocaleDateString('en-US', { weekday: 'long' });
  return day.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(day.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
};

// One line for when an event is: the day as above with the owner's time after
// it, or, for an older event with no calendar date, the words as typed.
export const eventWhenLine = (date, time, now = new Date(), kind) => {
  const label = eventDayLabel(date, now, kind);
  const typed = typeof time === 'string' ? time.trim() : '';
  // "20:00" reads "8 PM", like every other time in the app.
  const t = (/^\d{2}:\d{2}$/.test(typed) && choiceOfClock(typed)) || typed;
  if (label) return t ? `${label} · ${t}` : label;
  return [typeof date === 'string' ? date.trim() : '', t].filter(Boolean).join(' · ');
};

// What the owner's list says under each event, keyed by the public_status the server
// works out by the card's own rules (GET /api/venue-dashboard/events).
export const EVENT_STATUS_LINE = {
  shown: 'Showing on your venue page in Flock.',
  needs_date: 'Not shown: it has no calendar date. Edit it and pick one.',
  past: 'Not shown: this date has passed.',
  other_place: 'Not shown: it was written for the place this account was linked to before.',
};
