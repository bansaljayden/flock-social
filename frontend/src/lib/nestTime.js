/** Which night it is, and how the home tab says a time. */
import { useEffect, useState } from 'react';
import { localeDate, localeTime } from './localeFormat';

/** The hour the Nest's day begins. The Tonight answer clears at the same hour. */
export const NIGHT_ROLL_HOUR = 4;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const asDate = (value) => {
  if (value instanceof Date) return value;
  if (value == null || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * The night a moment belongs to, as local [year, month, day], or null for a value that is
 * not a date.
 */
function nightParts(value) {
  const d = asDate(value);
  if (!d || Number.isNaN(d.getTime())) return null;
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (d.getHours() < NIGHT_ROLL_HOUR) day.setDate(day.getDate() - 1);
  return [day.getFullYear(), day.getMonth(), day.getDate()];
}

/** The night key, 'YYYY-MM-DD', or null. Sorts as a string. */
export function nightKey(value) {
  const p = nightParts(value);
  if (!p) return null;
  const [y, m, d] = p;
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Whole nights from the night of `from` to the night of `to`: 0 for the same night, 1 for
 * the next, -1 for the one before.
 */
export function nightsBetween(from, to) {
  const a = nightParts(from);
  const b = nightParts(to);
  if (!a || !b) return null;
  return Math.round((Date.UTC(b[0], b[1], b[2]) - Date.UTC(a[0], a[1], a[2])) / 86400000);
}

/** The weekday of a moment's night, in the app's own words. */
export function nightWeekday(value) {
  const p = nightParts(value);
  if (!p) return '';
  return WEEKDAYS[new Date(p[0], p[1], p[2]).getDay()];
}

/** The budget question for a plan on a later night; null for tonight's, which keeps the usual line. */
export function budgetQuestionFor(eventTime, now = new Date()) {
  const nights = eventTime ? nightsBetween(now, eventTime) : null;
  if (nights == null || nights <= 0) return null;
  if (nights === 1) return "What's your budget tomorrow?";
  if (nights <= 6) return `What's your budget for ${nightWeekday(eventTime)}?`;
  return "What's your budget for this plan?";
}

/**
 * The one line over "Hey, {name}": the day and the part of it, which never changes while
 * it is true.
 */
export function dayLine(now = new Date()) {
  const d = asDate(now);
  if (!d) return '';
  const h = d.getHours();
  const part = h >= NIGHT_ROLL_HOUR && h < 12 ? 'morning'
    : h >= 12 && h < 17 ? 'afternoon'
      : h >= 17 && h < 22 ? 'evening'
        : 'night';
  return `${nightWeekday(d)} ${part}`;
}

/* A time never breaks from its AM or PM: every time the Nest writes joins them with U+202F, the
   narrow no-break space iOS's clock uses, and a month keeps its day with U+00A0. Chromium's Intl
   writes an ordinary space there. */
const NARROW_NBSP = '\u202f';
const NBSP = '\u00a0';
const timeOf = (d) => localeTime(d, 'en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, NARROW_NBSP);
const monthDay = (d) => localeDate(d, 'en-US', { month: 'short', day: 'numeric' }).replace(/\s+/g, NBSP);
const shortWeekday = (d) => WEEKDAYS[d.getDay()].slice(0, 3);
const isEveningHour = (h) => h >= 17 || h < NIGHT_ROLL_HOUR;

/** A clock time that does not break: "11:33 PM" with a narrow no-break space. '' for no date. */
export function clockTime(value) {
  const d = asDate(value);
  return d ? timeOf(d) : '';
}

/** When a plan is, in the words a person uses for it, from the night it falls on. */
export function whenLine(eventTime, now = new Date()) {
  const t = asDate(eventTime);
  const n = asDate(now);
  if (!t || !n) return '';
  const nights = nightsBetween(n, t);
  const at = timeOf(t);
  if (nights === 0) {
    if (t.getTime() <= n.getTime()) return `Started at ${at}`;
    return isEveningHour(t.getHours()) ? `Tonight at ${at}` : `Today at ${at}`;
  }
  if (nights === 1) return `Tomorrow at ${at}`;
  if (nights >= 2 && nights <= 6) return `${WEEKDAYS[t.getDay()]} at ${at}`;
  if (nights === -1) return isEveningHour(t.getHours()) ? `Last night at ${at}` : `Yesterday at ${at}`;
  return `${monthDay(t)} at ${at}`;
}

/** '' for a plan with no readable time. */
export function shortWhen(eventTime, now = new Date()) {
  const t = asDate(eventTime);
  const n = asDate(now);
  if (!t || !n) return '';
  const nights = nightsBetween(n, t);
  const at = timeOf(t);
  if (nights === 0) {
    if (t.getTime() <= n.getTime()) return `Started ${at}`;
    return isEveningHour(t.getHours()) ? `Tonight ${at}` : `Today ${at}`;
  }
  if (nights === 1) return `Tomorrow ${at}`;
  if (nights >= 2 && nights <= 6) return `${shortWeekday(t)}${NBSP}${at}`;
  if (nights === -1) return isEveningHour(t.getHours()) ? `Last night ${at}` : `Yesterday ${at}`;
  return `${monthDay(t)}, ${at}`;
}

export function alsoLine(eventTime, now = new Date()) {
  const w = whenLine(eventTime, now);
  if (!w || w.startsWith('Started')) return w;
  if (/^(Tonight|Today|Tomorrow) /.test(w)) return `Also ${w.charAt(0).toLowerCase()}${w.slice(1)}`;
  return `Also ${w}`;
}

/** Which plan leads the Nest. */
export const HERO_NEAR_NIGHTS = 1;

export function pickHero(liveFlocks, now = new Date(), { hasAsk } = {}) {
  const list = Array.isArray(liveFlocks) ? liveFlocks : [];
  const nowKey = nightKey(now);
  const candidates = list.filter((f) => f
    && f.status !== 'completed' && f.status !== 'cancelled'
    && !f.timePassed
    && asDate(f.eventTime)
    && nightKey(f.eventTime) >= nowKey);
  if (candidates.length === 0) return { hero: null, sameNight: [] };
  const night = candidates.reduce((min, f) => (nightKey(f.eventTime) < min ? nightKey(f.eventTime) : min), nightKey(candidates[0].eventTime));
  const onNight = candidates.filter((f) => nightKey(f.eventTime) === night);
  const locked = (f) => (f.status === 'confirmed' || f.status === 'locked' ? 0 : 1);
  const best = (list) => list.reduce((top, f) => {
    if (!top) return f;
    if (locked(f) !== locked(top)) return locked(f) < locked(top) ? f : top;
    return asDate(f.eventTime).getTime() < asDate(top.eventTime).getTime() ? f : top;
  }, null);
  const near = nightsBetween(now, onNight[0].eventTime) <= HERO_NEAR_NIGHTS;
  const hero = near ? best(onNight) : best(onNight.filter((f) => typeof hasAsk === 'function' && hasAsk(f)));
  if (!hero) return { hero: null, sameNight: [] };
  return { hero, sameNight: onNight.filter((f) => f !== hero) };
}

/** The plans after the hero's night, in bands of when. */
export const COMING_GROUPS = ['Tonight', 'Tomorrow', 'This week', 'Later', 'No date yet'];

export function comingGroupOf(f, now = new Date()) {
  if (!f) return null;
  if (f.timePassed) return 'Earlier';
  const t = asDate(f.eventTime);
  if (!t) return 'No date yet';
  const nights = nightsBetween(now, t);
  if (nights < 0) return 'Earlier';
  if (nights === 0) return 'Tonight';
  if (nights === 1) return 'Tomorrow';
  if (nights <= 6) return 'This week';
  return 'Later';
}

export function comingGroups(rest, now = new Date()) {
  const list = Array.isArray(rest) ? rest : [];
  return COMING_GROUPS
    .map((label) => ({ label, flocks: list.filter((f) => comingGroupOf(f, now) === label) }))
    .filter((g) => g.flocks.length > 0);
}

/** STILL OPEN: the plans whose night has gone by and that are not finished, in the list's order. */
export function stillOpen(rest, now = new Date()) {
  const list = Array.isArray(rest) ? rest : [];
  return list.filter((f) => comingGroupOf(f, now) === 'Earlier');
}

/** Whether Coming up names its bands. */
export function showComingLabels(groups) {
  const list = Array.isArray(groups) ? groups : [];
  const count = (g) => (g.flocks || g.cards || []).length;
  return list.some((g) => count(g) >= 2) || list.reduce((n, g) => n + count(g), 0) >= 4;
}

/** `labelled` is false when Coming up shows no band labels (showComingLabels). */
export function cardTime(eventTime, group, now = new Date(), { labelled = true } = {}) {
  const t = asDate(eventTime);
  if (!t) return '';
  if (labelled && (group === 'Tomorrow' || group === 'Tonight')) return timeOf(t);
  return shortWhen(t, now);
}

/**
 * A line of text that follows the clock: `read(new Date())`, read again every `everyMs`,
 * with state set only when the words change.
 */
export function useNow(everyMs = 60000, read = dayLine) {
  const [text, setText] = useState(() => read(new Date()));
  useEffect(() => {
    const tick = () => {
      const next = read(new Date());
      setText((prev) => (prev === next ? prev : next));
    };
    tick();
    const id = setInterval(tick, everyMs);
    return () => clearInterval(id);
  }, [everyMs, read]);
  return text;
}
