/** 'completed' comes from the host's slide or from services/flockSweep.js, 12 hours after its
 *  time. */
import { nightsBetween, nightKey } from './nestTime';

export const NIGHT_OVER_AFTER_MS = 60 * 60 * 1000;

/** At least an hour gone. */
export const isNightOver = (flock, now = Date.now()) => {
  if (!flock || (flock.status !== 'confirmed' && flock.status !== 'locked')) return false;
  if (!flock.eventTime) return false;
  const at = new Date(flock.eventTime).getTime();
  if (!Number.isFinite(at)) return false;
  return now >= at + NIGHT_OVER_AFTER_MS;
};

/** The night-of question stands while the plan is locked in and its time is still ahead. */
export const stillInAsked = (flock, now = Date.now()) => {
  if (!flock || !flock.reconfirm?.open || flock.status !== 'confirmed') return false;
  return !(new Date(flock.reconfirm.deadline || flock.eventTime).getTime() <= now);
};

/** services/flockSweep.js closes a plan nobody locked in as 'cancelled' this long after its time,
 *  so from then on that word says only that it is over. */
const SWEPT_AFTER_MS = 12 * 60 * 60 * 1000;

export const wasCalledOff = (status, eventTime, now = Date.now()) => {
  if (status !== 'cancelled') return false;
  const at = eventTime ? new Date(eventTime).getTime() : NaN;
  return !(at + SWEPT_AFTER_MS < now);
};

/** The night came and went with nobody tapping lock in, before the sweep closes it or after. */
export const endedUnlocked = (flock, now = Date.now()) => {
  if (!flock || !flock.eventTime) return false;
  if (flock.status === 'cancelled') return !wasCalledOff(flock.status, flock.eventTime, now);
  return (flock.status === 'voting' || flock.status === 'planning')
    && now >= new Date(flock.eventTime).getTime() + NIGHT_OVER_AFTER_MS;
};

/** A plan between midnight and 4 AM belongs to the night before: a 1 AM plan counts until 1 PM. */
export const HOW_WAS_IT_CLOSE_HOUR = 12;
export const HOW_WAS_IT_FLOOR_MS = 12 * 60 * 60 * 1000;

export const howWasItClosesAt = (eventTime) => {
  const night = nightKey(eventTime);
  if (!night) return null;
  const [y, m, d] = night.split('-').map(Number);
  const noonAfter = new Date(y, m - 1, d + 1, HOW_WAS_IT_CLOSE_HOUR).getTime();
  return Math.max(noonAfter, new Date(eventTime).getTime() + HOW_WAS_IT_FLOOR_MS);
};

/** From an hour in (isNightOver), for whoever opens the plan. */
export const nestAsksHowItWas = (flock, now = new Date()) => {
  if (!flock || !flock.venueId || !flock.venue || flock.venue === 'TBD') return false;
  const n = now instanceof Date ? now : new Date(now);
  const ended = flock.status === 'completed' || isNightOver(flock, n.getTime());
  if (!ended) return false;
  if (nightsBetween(flock.eventTime, n) !== 1) return false;
  const closesAt = howWasItClosesAt(flock.eventTime);
  return closesAt != null && n.getTime() < closesAt;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Null for a moment that cannot be read. */
export const reportWindowWords = (closesAt, now = new Date()) => {
  if (closesAt == null || closesAt === '') return null;
  const t = new Date(closesAt);
  if (!Number.isFinite(t.getTime())) return null;
  const n = now instanceof Date ? now : new Date(now);
  const h = t.getHours();
  const m = t.getMinutes();
  const time = h === 12 && m === 0
    ? 'noon'
    : `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysBack = Math.round((dayStart(n) - dayStart(t)) / DAY_MS);
  let day;
  if (daysBack === 0) day = 'today';
  else if (daysBack === 1) day = 'yesterday';
  else if (daysBack > 1 && daysBack < 7) day = t.toLocaleDateString('en-US', { weekday: 'long' });
  else day = t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${time} ${day}`;
};
