// A venue's link for planning a night there: https://flockcorp.com/plan/<Google place id>.

export const PLAN_LINK_BASE = 'https://flockcorp.com';

// The shape the server checks before any Places read (backend/utils/places.js).
const PLACE_ID = /^[A-Za-z0-9_-]{6,128}$/;

export const isPlaceId = (id) => typeof id === 'string' && PLACE_ID.test(id);

/** The link for a place, or '' when the id is not a place id. */
export function planLinkFor(placeId, base = PLAN_LINK_BASE) {
  if (!isPlaceId(placeId)) return '';
  return `${String(base || PLAN_LINK_BASE).replace(/\/+$/, '')}/plan/${placeId}`;
}

// null for any other path; placeId is null when the id is missing or not a place id.
export function planFromPath(pathname) {
  const m = /^\/plan\/(.*)$/i.exec(String(pathname || ''));
  if (!m) return null;
  let id = m[1].replace(/\/$/, '');
  try { id = decodeURIComponent(id); } catch { /* a broken escape is not a place id either */ }
  return { placeId: isPlaceId(id) ? id : null };
}

// The place kept on this browser for a day, so it outlives the sign-up and the email confirm,
// whose link can open in another tab (the pending invite does the same, services/inviteHandoff.js).
// The app reads it back at boot into the queue a /plan/ universal link waits in
// (services/pushNavigation.js), and forgets it once it is used. Outside the tab that kept it, it
// opens only for an account made after it was kept, so a sign-up left half done on a shared
// browser never lands in someone else's plan.
export const KEPT_PLAN_KEY = 'flock_plan_place';
const KEPT_TAB_KEY = 'flock_plan_tab';
const KEPT_TTL_MS = 24 * 60 * 60 * 1000;
// The phone's clock and the server's disagree; an account this much older still counts as new.
const CLOCK_SLACK_MS = 30 * 60 * 1000;

export function keepPlanPlace(placeId) {
  if (!isPlaceId(placeId)) return false;
  const tab = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  try {
    window.localStorage.setItem(KEPT_PLAN_KEY, JSON.stringify({ placeId, at: Date.now(), tab }));
  } catch {
    return false;
  }
  try { window.sessionStorage.setItem(KEPT_TAB_KEY, tab); } catch { /* then only a new account takes it */ }
  return true;
}

/** Forgets the kept place; given a place id, only while that place is the one kept. */
export function forgetPlanPlace(...only) {
  try {
    if (only.length) {
      const saved = JSON.parse(window.localStorage.getItem(KEPT_PLAN_KEY) || 'null');
      if (!saved || saved.placeId !== only[0]) return;
    }
    window.localStorage.removeItem(KEPT_PLAN_KEY);
  } catch { /* storage blocked, or nothing readable kept */ }
}

// A missing or future time reads as expired, never as kept for ever.
const keptFresh = (at) => Number.isFinite(at) && Date.now() - at <= KEPT_TTL_MS && at <= Date.now() + 60000;

/** The kept place as { placeId, at, sameTab }, or null. An expired or unreadable entry goes on the way out. */
export function keptPlanEntry() {
  let saved = null;
  try {
    const raw = window.localStorage.getItem(KEPT_PLAN_KEY);
    if (raw === null) return null;
    saved = JSON.parse(raw);
  } catch {
    saved = null;
  }
  const at = Number(saved && saved.at);
  if (!saved || !isPlaceId(saved.placeId) || !keptFresh(at)) {
    forgetPlanPlace();
    return null;
  }
  let tab = null;
  try { tab = window.sessionStorage.getItem(KEPT_TAB_KEY); } catch { tab = null; }
  return { placeId: saved.placeId, at, sameTab: typeof saved.tab === 'string' && saved.tab !== '' && saved.tab === tab };
}

/** The kept place id, or null. */
export function keptPlanPlace() {
  const kept = keptPlanEntry();
  return kept ? kept.placeId : null;
}

/** Whether a place kept at boot ({ at, sameTab }) may open now for this signed-in user. */
export function keptPlanFits(kept, user) {
  if (!kept || !keptFresh(Number(kept.at))) return false;
  if (kept.sameTab === true) return true;
  const made = Date.parse(user && user.created_at);
  return Number.isFinite(made) && made >= Number(kept.at) - CLOCK_SLACK_MS;
}
