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

export const isSmallHour = (label) => daysLate(timeOfChoice(label).h) === 1;

/** The day that hour is today's on. Before 4 AM a small hour is still last night's. */
export const todayAt = (label, now) => (isSmallHour(label) ? nightOf(now) : now);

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

// A chosen hour in words. Not everybody reads "12 AM" the same way.
export const hourSaid = (choice) => ({ '12 PM': 'Noon', '12 AM': 'Midnight' }[choice] || choice);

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

// Not toISOString, which shifts the day for anyone away from UTC.
export const dateKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** The next such day: today until the night's own hour has gone. */
export const nextWeekday = (n, hour, now) => {
  const ahead = (n - now.getDay() + 7) % 7;
  return dateKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (ahead === 0 && hour && hourGoneAt(hour, now) ? 7 : ahead)));
};

const DAY_WORDS = { today: 'Tonight', tonight: 'Tonight', tomorrow: 'Tomorrow', 'this weekend': 'This Weekend', 'next week': 'Next Week' };
const DAY = `${Object.keys(DAY_WORDS).join('|')}|${WEEKDAYS.join('|')}`;
// Not "Fridays" or "Friday's", and "next Friday" is two days to different people.
const DAY_SAID = new RegExp(`\\b(next |last |ruby )?(${DAY})\\b(?!['\u2019]s)`, 'i');
const EVE_SAID = /\b(?:nye|new year(?:['\u2019]?s(?! day)| eve))\b/i;
const FIRST_DAY_SAID = /\bnew year['\u2019]?s day\b/i;
const HOUR_SAID = /\b(1[0-2]|[1-9])(?::([0-5]\d))? ?([ap])\.?m\b/i;
// "9-2am" and "7 to 9pm" say when it starts first. "Party of 8 - 9pm" and "Dec 5 - 9pm" do not.
const RANGE_SAID = /(?:^|([a-z]+)\.? |[^\w/:])(1[0-2]|[1-9])(?::([0-5]\d))? ?(?:[-\u2013\u2014]|to|until|'?till?) ?(1[0-2]|[1-9])(?::([0-5]\d))? ?([ap])\.?m\b/i;
const COUNT_OR_DATE = /^(?:for|of|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)$/i;
// "till 2am" says only when it ends.
const END_SAID = /(?:\b(?:to|until|till?)|'till?) ?(?:1[0-2]|[1-9])(?::[0-5]\d)? ?[ap]\.?m\b/gi;
// "at 7" before a day or at the end, so not "at 5 Guys".
const AT_SAID = new RegExp(`(?:\\bat |@ ?)(1[0-2]|[1-9])(?::([0-5]\\d))?(?=\\W*$|,? (?:on |this )?(?:${DAY})\\b)`, 'i');

export const isDinnerPlan = (name) => /\b(?:dinner|supper)\b/i.test(name);
export const isDaytimePlan = (name) => /\b(?:breakfast|brunch|lunch|coffee|hike|morning)\b/i.test(name);

// A bare "at 7" is the evening's, or a daytime plan's own side of noon. "At 12" is noon or midnight.
const halfOf = (h, daytime) => (daytime ? (h > 6 && h < 12 ? 'a' : 'p') : (h < 12 ? 'p' : ''));

// The start of a range is the last such hour before its end: 9 to 2 AM is from 9 PM.
const startOf = (h, min, endH, endMin, half) => {
  const minutes = (hour, m) => (Number(hour) % 12) * 60 + Number(m || 0);
  const same = minutes(h, min) < minutes(endH, endMin);
  return [h, min, same ? half : half.toLowerCase() === 'a' ? 'p' : 'a'];
};

const hourSaidIn = (name) => {
  const hour = HOUR_SAID.exec(name);
  const range = RANGE_SAID.exec(name);
  if (range && !COUNT_OR_DATE.test(range[1] || '') && !(hour && hour.index < range.index)) return startOf(...range.slice(2));
  const rest = name.replace(END_SAID, '');
  return (HOUR_SAID.exec(rest) || AT_SAID.exec(rest) || []).slice(1);
};

/** The day and hour a plan's name says, as "Dinner Friday at 7" does. '' for one it leaves out. */
export const whenSaidIn = (name, now) => {
  const [h, min, half] = hourSaidIn(name);
  const side = h ? half || halfOf(Number(h), isDaytimePlan(name)) : '';
  const hour = side ? `${h}${min && min !== '00' ? `:${min}` : ''} ${side.toUpperCase()}M` : '';
  const [, before, word = ''] = DAY_SAID.exec(name) || [];
  const said = before ? '' : word.toLowerCase();
  if (said) return { day: DAY_WORDS[said] || nextWeekday(WEEKDAYS.indexOf(said), hour, now), hour };
  const ahead = now.getMonth() === 11;
  if (!before && ahead && EVE_SAID.test(name)) return { day: `${now.getFullYear()}-12-31`, hour };
  if (!before && (ahead || dateKeyOf(now).endsWith('-01-01')) && FIRST_DAY_SAID.test(name)) return { day: `${now.getFullYear() + (ahead ? 1 : 0)}-01-01`, hour };
  return { day: !before && hour && hourGoneAt(hour, now) ? 'Tomorrow' : '', hour };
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
