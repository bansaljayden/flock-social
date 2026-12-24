/** '9 PM', or '5:30 PM' for a time picked from the clock. */
import { NIGHT_ROLL_HOUR } from './nestTime';

const CHOICE_RE = /^\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*$/i;

export const timeOfChoice = (label) => {
  const m = CHOICE_RE.exec(String(label || ''));
  if (!m) return { h: 21, min: 0 };
  const h = parseInt(m[1], 10) % 12;
  return { h: /pm/i.test(m[3]) ? h + 12 : h, min: m[2] ? Math.min(59, parseInt(m[2], 10)) : 0 };
};

export const timeChoiceOf = (d) => {
  const h = d.getHours();
  const min = d.getMinutes();
  return `${((h + 11) % 12) + 1}${min ? `:${String(min).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

// An hour before 4 AM ends the day it is picked with: December 31 at 12 AM is the midnight that
// ends it.
const daysLate = (h) => (h < NIGHT_ROLL_HOUR ? 1 : 0);

export const onNightOf = (day, h, min = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + daysLate(h), h, min, 0, 0);

export const nightOf = (at) => new Date(at.getFullYear(), at.getMonth(), at.getDate() - daysLate(at.getHours()));

export const hourGoneAt = (label, now) => {
  const { h, min } = timeOfChoice(label);
  return !daysLate(h) && new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, min) <= now;
};

/** The next full hour as a choice. After 11 PM it is the midnight that ends the night. */
export const nextHourChoice = (now) => timeChoiceOf(new Date(2000, 0, 1, now.getHours() + 1));

// The small hours come after 11 PM.
const chipOrder = (label) => {
  const { h, min } = timeOfChoice(label);
  return (h + 24 * daysLate(h)) * 60 + min;
};

export const hourChoicesWith = (choices, own) => (
  own && !choices.includes(own) ? [...choices, own].sort((a, b) => chipOrder(a) - chipOrder(b)) : choices
);

/** '17:30' to '5:30 PM', or null. */
export const choiceOfClock = (value) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(value || ''));
  return m ? timeChoiceOf(new Date(2000, 0, 1, Number(m[1]), Number(m[2]))) : null;
};

/** '' for anything that is not a choice. */
export const clockOfChoice = (label) => {
  if (!CHOICE_RE.test(String(label || ''))) return '';
  const { h, min } = timeOfChoice(label);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
};

/* Turns a day chip ("Tonight", "This Weekend") and an hour into the time the server stores. */

const parseHourChoice = (label) => {
  const m = /^\s*(\d{1,2})(?::[0-5]\d)?\s*(AM|PM)\s*$/i.exec(String(label || ''));
  if (!m) return 21;
  const h = parseInt(m[1], 10) % 12;
  return /pm/i.test(m[2]) ? h + 12 : h;
};

export const resolveEventTime = (dayLabel, hourLabel, now = new Date()) => {
  // Only a time from the clock carries minutes.
  const minute = Number((/^\s*\d{1,2}:([0-5]\d)\s*(?:AM|PM)\s*$/i.exec(String(hourLabel || '')) || [])[1] || 0);
  const hour = parseHourChoice(hourLabel);
  const on = (daysAhead) => onNightOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead), hour, minute);
  // '2026-12-25' rather than a word.
  const dateKey = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayLabel || ''));
  if (dateKey) {
    const day = new Date(Number(dateKey[1]), Number(dateKey[2]) - 1, Number(dateKey[3]));
    // A picked day that has come round is Tonight.
    return day > now ? onNightOf(day, hour, minute) : resolveEventTime('Tonight', hourLabel, now);
  }
  switch (dayLabel) {
    case 'Tomorrow':
      return on(1);
    case 'This Weekend': {
      const day = now.getDay(); // 0 Sun to 6 Sat
      if (day !== 6 && day !== 0) return on(6 - day);
      // Keep today unless that hour is behind us: then Sunday from a Saturday, and next Saturday
      // from a Sunday.
      return on(0) > now ? on(0) : on(day === 6 ? 1 : 6);
    }
    case 'Next Week':
      return on(7);
    case 'Tonight':
    default:
      // After midnight the small hours still ahead are this night's own. A slot already gone means
      // tomorrow night.
      return [on(-1), on(0)].find((at) => at > now) || on(1);
  }
};
