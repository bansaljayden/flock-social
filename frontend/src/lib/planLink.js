// A venue's link for planning a night there: https://flockcorp.com/plan/<Google place id>.

export const PLAN_LINK_BASE = 'https://flockcorp.com';
// How many days ahead a plan made without an account can be (backend/routes/guest.js takes 60).
export const START_DAYS_AHEAD = 59;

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

// The place a /plan/ page keeps for a day, so it outlives the sign-up and the email confirm. It is
// this tab's (sessionStorage) until someone signs in or up here; then a copy names that account
// (localStorage), for the confirm link, which can open in another tab. The app reads it back at boot
// into the queue a /plan/ universal link waits in (services/pushNavigation.js) and forgets it by its
// id once used, so another tab's or another account's place is never touched.
export const KEPT_PLAN_KEY = 'flock_plan_place';
export const PLAN_FOR_KEY = 'flock_plan_place_for';
export const PLAN_USED_KEY = 'flock_plan_place_used';
const KEPT_TTL_MS = 24 * 60 * 60 * 1000;
const USED_KEPT = 12;

const store = (kind) => {
  try { return kind === 'tab' ? window.sessionStorage : window.localStorage; } catch { return null; }
};
const read = (s, key) => {
  try { return s ? JSON.parse(s.getItem(key) || 'null') : null; } catch { return null; }
};
const drop = (s, key) => {
  try { if (s) s.removeItem(key); } catch { /* storage blocked */ }
};
// Whether anything sits under the key, an entry that does not parse included.
const held = (s, key) => {
  try { return Boolean(s) && s.getItem(key) !== null; } catch { return false; }
};
// The ids of the places already opened or put away, newest last. One bare id was kept here before.
const usedIds = (local) => {
  let raw = null;
  try { raw = local ? local.getItem(PLAN_USED_KEY) : null; } catch { /* storage blocked */ }
  if (!raw) return [];
  if (raw[0] !== '[') return [raw];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id) : [];
  } catch {
    return [];
  }
};
// A missing or future time reads as expired, never as kept for ever.
const fresh = (e) => Boolean(e) && isPlaceId(e.placeId) && typeof e.id === 'string' && e.id.length > 0
  && Number.isFinite(Number(e.at)) && Date.now() - Number(e.at) <= KEPT_TTL_MS && Number(e.at) <= Date.now() + 60000;

export function keepPlanPlace(placeId) {
  if (!isPlaceId(placeId)) return false;
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  try {
    store('tab').setItem(KEPT_PLAN_KEY, JSON.stringify({ id, placeId, at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

/** On a sign-in or sign-up in this tab: this tab's kept place is that account's, in any tab. The first account keeps it. */
export function bindPlanPlace(userId) {
  if (userId === null || userId === undefined || userId === '') return;
  const tab = store('tab');
  const mine = read(tab, KEPT_PLAN_KEY);
  if (!fresh(mine) || (mine.userId !== undefined && mine.userId !== String(userId))) return;
  // A copy of this tab can hold the same place unowned after another account took it.
  const taken = read(store('local'), PLAN_FOR_KEY);
  if (taken && taken.id === mine.id && typeof taken.userId === 'string' && taken.userId && taken.userId !== String(userId)) {
    drop(tab, KEPT_PLAN_KEY);
    return;
  }
  const owned = JSON.stringify({ id: mine.id, placeId: mine.placeId, at: Number(mine.at), userId: String(userId) });
  try { tab.setItem(KEPT_PLAN_KEY, owned); } catch { /* the account's copy still names them */ }
  try { store('local').setItem(PLAN_FOR_KEY, owned); } catch { /* then only this tab has it */ }
}

/** This tab's kept place, else one an account here took: { id, placeId, at[, userId] }, or null. Stale entries go. */
export function keptPlanEntry() {
  const tab = store('tab');
  const local = store('local');
  const used = usedIds(local);
  const mine = read(tab, KEPT_PLAN_KEY);
  const mineLive = fresh(mine) && !used.includes(mine.id);
  if (mineLive && mine.userId === undefined) return { id: mine.id, placeId: mine.placeId, at: Number(mine.at) };
  if (mineLive && typeof mine.userId === 'string' && mine.userId) {
    return { id: mine.id, placeId: mine.placeId, at: Number(mine.at), userId: mine.userId };
  }
  if (mine !== null || held(tab, KEPT_PLAN_KEY)) drop(tab, KEPT_PLAN_KEY);
  const theirs = read(local, PLAN_FOR_KEY);
  if (fresh(theirs) && !used.includes(theirs.id) && typeof theirs.userId === 'string' && theirs.userId) {
    return { id: theirs.id, placeId: theirs.placeId, at: Number(theirs.at), userId: theirs.userId };
  }
  if (theirs !== null || held(local, PLAN_FOR_KEY)) drop(local, PLAN_FOR_KEY);
  return null;
}

/** The kept place id, or null. */
export function keptPlanPlace() {
  const kept = keptPlanEntry();
  return kept ? kept.placeId : null;
}

/** Whether a place read at boot may open for this signed-in user: this tab's own, or one that names them. */
export function keptPlanFits(kept, user) {
  if (!fresh(kept)) return false;
  if (kept.userId === undefined) return true;
  return Boolean(user) && user.id !== null && user.id !== undefined && String(user.id) === kept.userId;
}

/** Whether a place queued at boot is still the one kept here, and may open for this signed-in user. */
export function keptPlanStillFits(kept, user) {
  const live = keptPlanEntry();
  return Boolean(kept && live) && live.id === kept.id && keptPlanFits(live, user);
}

/** Forgets the kept place with this id, in every tab of this browser; with no id, this tab's and the account's copy. */
export function forgetPlanPlace(...only) {
  // Another tab's own copy is out of reach, so it learns here that this place was used or put away.
  if (typeof only[0] === 'string' && only[0]) {
    const local = store('local');
    const list = usedIds(local).filter((id) => id !== only[0]).concat(only[0]).slice(-USED_KEPT);
    try { local.setItem(PLAN_USED_KEY, JSON.stringify(list)); } catch { /* storage blocked */ }
  }
  for (const [s, key] of [[store('tab'), KEPT_PLAN_KEY], [store('local'), PLAN_FOR_KEY]]) {
    if (!only.length) {
      drop(s, key);
    } else {
      const e = read(s, key);
      if (e && e.id === only[0]) drop(s, key);
    }
  }
}
