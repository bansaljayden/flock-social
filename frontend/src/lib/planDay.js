/** A row is { date: 'YYYY-MM-DD', time: '8:00 PM' | 'TBD' | '', minutes? */

import { parseEventDay } from './venueEvents';

/** Minutes after midnight, or null when the row has no time. */
export const minutesOf = (event) => {
  if (Number.isFinite(event?.minutes)) return event.minutes;
  const m = /^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i.exec(String(event?.time || '').trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return null;
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  } else if (hour > 23) return null;
  return hour * 60 + minute;
};

/** The row's time as a time field holds it, or '' when there is none to show. */
export const clockOf = (event) => {
  const at = minutesOf(event);
  if (at === null) return '';
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
};

/** The day a date field names, from the year the calendar route takes. A year typed one digit
 *  at a time passes through 0202. */
export const typedDay = (text) => {
  const day = parseEventDay(text);
  return day && day.getFullYear() >= 1000 ? day : null;
};

/** Clock order, then whatever has no time, each keeping the order it came in. */
export const inDayOrder = (events) => [...events].sort((a, b) => {
  const ta = minutesOf(a);
  const tb = minutesOf(b);
  if (ta === null || tb === null) return (ta === null) - (tb === null);
  return ta - tb;
});

/** Whether one of TODAY's rows has already started. No time is never past. */
export const hasStarted = (event, now) => {
  const at = minutesOf(event);
  return at !== null && at < now.getHours() * 60 + now.getMinutes();
};

/** "Today at 8:00 PM", or the day alone when no time was given. */
export const dayAndTime = (dayLabel, event) => {
  const time = String(event?.time || '').trim();
  return time && time !== 'TBD' ? `${dayLabel} at ${time}` : dayLabel;
};
