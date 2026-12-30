// The places added on the lists, kept for the tab: one made on a New Year's Eve page is still there
// on the next of them. /start empties the shelves once it has made a plan.
import { hourOn, NEW_YEARS_DAY, NEW_YEARS_EVE, nightNow } from './tonightNow';

/** The start form's own limit (StartPlan.js). */
export const PICKS_MAX = 4;
const KEYS = { eve: 'flock_picks_eve', day: 'flock_picks_day', things: 'flock_picks_things', winter: 'flock_picks_winter', weekend: 'flock_picks_weekend' };
const DATES = { eve: NEW_YEARS_EVE, day: NEW_YEARS_DAY };
const isPlace = (p) => !!p && typeof p.n === 'string' && typeof p.t === 'string';

export function keptPicks(shelf) {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEYS[shelf]));
    const over = (p) => (DATES[shelf] ? p.e <= hourOn(DATES[shelf]) : shelf === 'weekend' && p.e < nightNow().date);
    return Array.isArray(kept) ? kept.filter((p) => isPlace(p) && !over(p)).slice(0, PICKS_MAX) : [];
  } catch {
    return [];
  }
}

export function keepPicks(shelf, picks) {
  try {
    if (picks.length > 0) window.sessionStorage.setItem(KEYS[shelf], JSON.stringify(picks));
    else window.sessionStorage.removeItem(KEYS[shelf]);
  } catch { /* the page itself still holds them */ }
}

export const forgetPicks = () => Object.keys(KEYS).forEach((shelf) => keepPicks(shelf, []));
