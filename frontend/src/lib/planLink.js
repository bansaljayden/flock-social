/**
 * A venue's link for planning a night there: https://flockcorp.com/plan/<Google place id>.
 * Signed in, it opens Start a flock with that place set. Signed out on the website, its page
 * (website/PlanLink.js) keeps the place for this tab through the sign-in.
 */

export const PLAN_LINK_BASE = 'https://flockcorp.com';

// The shape the server checks before any Places read (backend/utils/places.js).
const PLACE_ID = /^[A-Za-z0-9_-]{6,128}$/;

export const isPlaceId = (id) => typeof id === 'string' && PLACE_ID.test(id);

/** The link for a place, or '' when the id is not a place id. */
export function planLinkFor(placeId, base = PLAN_LINK_BASE) {
  if (!isPlaceId(placeId)) return '';
  return `${String(base || PLAN_LINK_BASE).replace(/\/+$/, '')}/plan/${placeId}`;
}

/**
 * null for a path that is not a /plan/ link, and otherwise { placeId }, where placeId is null
 * when the link's id is missing or is not a place id.
 */
export function planFromPath(pathname) {
  const m = /^\/plan\/(.*)$/i.exec(String(pathname || ''));
  if (!m) return null;
  let id = m[1].replace(/\/$/, '');
  try { id = decodeURIComponent(id); } catch { /* a broken escape is not a place id either */ }
  return { placeId: isPlaceId(id) ? id : null };
}

// The place kept for this tab alone. The app reads it back at boot into the queue a /plan/
// universal link waits in (services/pushNavigation.js), and forgets it once it is used.
export const KEPT_PLAN_KEY = 'flock_plan_place';
const KEPT_TTL_MS = 24 * 60 * 60 * 1000;

export function keepPlanPlace(placeId) {
  if (!isPlaceId(placeId)) return false;
  try {
    window.sessionStorage.setItem(KEPT_PLAN_KEY, JSON.stringify({ placeId, at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

export function forgetPlanPlace() {
  try { window.sessionStorage.removeItem(KEPT_PLAN_KEY); } catch { /* storage blocked */ }
}

/** The kept place id, or null. An expired or unreadable entry goes on the way out. */
export function keptPlanPlace() {
  let saved = null;
  try {
    const raw = window.sessionStorage.getItem(KEPT_PLAN_KEY);
    if (raw === null) return null;
    saved = JSON.parse(raw);
  } catch {
    saved = null;
  }
  const at = Number(saved && saved.at);
  // A missing or future time reads as expired, never as kept for ever.
  if (!saved || !isPlaceId(saved.placeId) || !Number.isFinite(at) || Date.now() - at > KEPT_TTL_MS || at > Date.now() + 60000) {
    forgetPlanPlace();
    return null;
  }
  return saved.placeId;
}
