/**
 * A DAY ON PLANS, IN THE ORDER IT HAPPENS.
 *
 * The server sorts the saved events of a day by their clock time, but Plans
 * shows more than those: the person's flocks are added on this side, and an
 * event typed a second ago sits at the end of the list. A 6 PM flock was drawn
 * under an 8 PM event, and "Coming up" offered a brunch at ten in the evening.
 *
 * A row is { date: 'YYYY-MM-DD', time: '8:00 PM' | 'TBD' | '', minutes? }.
 * A flock carries `minutes` (its own clock time), because its label is written
 * in the phone's language and cannot be read back in general. A saved event has
 * only its label, which this app writes as "8:00 PM".
 */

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
