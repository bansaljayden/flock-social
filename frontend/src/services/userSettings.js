import { getUserSettings, updateUserSettings, isLoggedIn } from './api';

// Map of synced setting keys → localStorage keys
// Keep this list in sync with the state initializers that read from localStorage.
const SYNCED_KEYS = {
  theme: 'flock-theme',
  themeMode: 'flock-theme-mode',
  mapType: 'flock_map_type',
  birdieCorner: 'flock_birdie_corner',
  sosCorner: 'flock_sos_corner',
  pinnedFlockIds: 'flock_pinned',
  flockOrder: 'flock_order',
  // Dropped rather than repointed at flockVenueOnboardingComplete, which is the key that
  // is really used.
  userMode: 'flockUserMode',
  locationEnabled: 'flock_location_enabled',
  safetyOn: 'flock_safety_on',
  userInterests: 'flock_interests',
  // Crowd alerts opt-out (the pre-peak push).
  crowdAlerts: 'flock_crowd_alerts',
};

const JSON_KEYS = new Set(['pinnedFlockIds', 'flockOrder', 'userInterests']);

// THE String() LANDMINE — read before adding a synced key.

let pending = {};
let timer = null;

// A flush now waits for the write on the wire to settle, and what queued meanwhile goes
// next, merged, newest value winning.
let writing = false;
let retryTimer = null;
let retryDelay = 0;

let session = 0;

// pullSettings leaves those keys out of what it writes and hands on, so the screen keeps
// the change and the account gets it.
const queuedAt = {};
const settledAt = {};
const inFlight = {};
// Pulls are ordered by a count, not the clock: two asked in one millisecond
// tied, and the older answer could land last and be applied.
let askCount = 0;
let appliedAsk = 0;

// A pull reads it as it starts (takeOwed).
const OWED_KEY = 'flock_settings_owed';
function readOwed() {
  try {
    const saved = JSON.parse(localStorage.getItem(OWED_KEY) || 'null');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch (_) {
    return {};
  }
}
function writeOwed(record) {
  try {
    if (Object.keys(record).length > 0) localStorage.setItem(OWED_KEY, JSON.stringify(record));
    else localStorage.removeItem(OWED_KEY);
    return true;
  } catch (_) {
    return false; // storage blocked: the queue still holds it for this load
  }
}
function oweKeys(partial) {
  writeOwed({ ...readOwed(), ...partial });
}
function forgetOwed(key, value) {
  const record = readOwed();
  if (JSON.stringify(record[key]) !== JSON.stringify(value)) return;
  delete record[key];
  writeOwed(record);
}

// What this does not cover: two tabs that each send an edit of the SAME key with both
// requests on the wire at once can commit in either order on the server.
const unverifiable = {};
function localForm(key, value) {
  if (value === null || value === undefined) return null;
  return JSON_KEYS.has(key) ? JSON.stringify(value) : String(value);
}
function holdLocally(partial) {
  Object.keys(partial).forEach((key) => {
    const lsKey = SYNCED_KEYS[key];
    if (!lsKey) return;
    const form = localForm(key, partial[key]);
    try {
      if (form === null) localStorage.removeItem(lsKey);
      else localStorage.setItem(lsKey, form);
      delete unverifiable[key];
    } catch (_) {
      unverifiable[key] = true;
    }
  });
}
function stillHeld(key, value) {
  const lsKey = SYNCED_KEYS[key];
  if (!lsKey || unverifiable[key]) return true;
  try {
    return localStorage.getItem(lsKey) === localForm(key, value);
  } catch (_) {
    return true; // cannot read it either: send as queued
  }
}
function dropReplaced() {
  Object.keys(pending).forEach((key) => {
    if (stillHeld(key, pending[key])) return;
    forgetOwed(key, pending[key]);
    delete pending[key];
  });
}
// A newer value, from this tab or another, stays owed.
function settleOwed(payload) {
  const record = readOwed();
  Object.keys(payload).forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(pending, key)) return;
    if (JSON.stringify(record[key]) === JSON.stringify(payload[key])) delete record[key];
  });
  writeOwed(record);
}
// At a pull's start: what the record says is owed and this tab has nothing
// newer for goes into the queue, counted as newer than the pull's answer.
function takeOwed() {
  const record = readOwed();
  const now = Date.now();
  let took = false;
  Object.keys(record).forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(pending, key) || inFlight[key]) return;
    pending[key] = record[key];
    queuedAt[key] = now;
    took = true;
  });
  return took;
}

// latestPull() hands that answer over when the listener attaches, numbered so it is taken
// once, and checked again against anything this device changed since.
let pullSeq = 0;
let lastPull = null;

export function latestPull() {
  if (!lastPull || lastPull.session !== session) return null;
  const values = {};
  Object.keys(lastPull.values).forEach((key) => {
    if (!newerHere(key, lastPull.askedAt)) values[key] = lastPull.values[key];
  });
  return { seq: lastPull.seq, values };
}

function newerHere(key, askedAt) {
  if (Object.prototype.hasOwnProperty.call(pending, key)) return true;
  if (inFlight[key]) return true;
  if (queuedAt[key] !== undefined && queuedAt[key] >= askedAt) return true;
  return settledAt[key] !== undefined && settledAt[key] >= askedAt;
}

// When it is not, it is recorded as held, because the caller is about to send it.
export function sameAsAccount(held, key, value) {
  const json = JSON.stringify(value);
  if (held[key] === json) return true;
  held[key] = json;
  return false;
}

export function queueSync(partial) {
  const now = Date.now();
  Object.keys(partial).forEach((key) => { queuedAt[key] = now; });
  pending = { ...pending, ...partial };
  if (Object.keys(partial).length > 0) {
    holdLocally(partial);
    oweKeys(partial);
  }
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, 600);
}

// Lost on the way, or a server that could not take it just then (a deploy, a busy minute).
const worthAnotherTry = (err) => Boolean(err) && (err.isNetworkError || err.status === 429 || err.status >= 500);

// Sends what is queued, unless a write is already on the wire (it sends
// this when it settles). Returns the write, which never rejects, or null.
function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (writing) return null;
  dropReplaced();
  if (Object.keys(pending).length === 0) return null;
  const payload = pending;
  pending = {};
  if (!isLoggedIn()) return null;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  const mine = session;
  const keys = Object.keys(payload);
  keys.forEach((key) => { inFlight[key] = (inFlight[key] || 0) + 1; });
  writing = true;
  const settle = () => {
    writing = false;
    if (mine !== session) return;
    const at = Date.now();
    keys.forEach((key) => {
      inFlight[key] -= 1;
      if (!inFlight[key]) delete inFlight[key];
      settledAt[key] = at;
    });
  };
  // What queued while this was on the wire goes next, unless its own
  // debounce is still running, whichever session it belongs to.
  const next = () => { if (!timer && Object.keys(pending).length > 0) flush(); };
  return updateUserSettings(payload).then(() => {
    settle();
    if (mine === session) {
      retryDelay = 0;
      settleOwed(payload);
    }
    next();
  }, (err) => {
    settle();
    // A write for a session that has ended: its settings are not the next
    // account's, so it is neither re-queued nor announced.
    if (mine !== session) { next(); return; }
    console.warn('[settings] sync failed:', err.message);
    // Dropped, it would also be undone: the next launch takes the account's older value.
    const retryable = worthAnotherTry(err);
    if (retryable) {
      pending = { ...payload, ...pending };
      retryLater();
    } else if (typeof window !== 'undefined') {
      settleOwed(payload); // dropped, so not owed any more either
      window.dispatchEvent(new CustomEvent('flock-toast', {
        detail: { message: 'That setting did not save to your account. It still applies on this device.', type: 'error' },
      }));
    }
    if (!retryable) next();
  });
}

function retryLater() {
  if (retryTimer) return;
  // Armed whatever the device says about being online.
  retryDelay = Math.min(retryDelay ? retryDelay * 2 : 5000, 5 * 60 * 1000);
  retryTimer = setTimeout(() => { retryTimer = null; flush(); }, retryDelay);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    // Flush anything a dead spot stranded. queueSync({}) merges nothing and
    // arms the normal debounce timer over the surviving pending payload.
    if (Object.keys(pending).length > 0) queueSync({});
  });
  window.addEventListener('flock-session-cleared', () => {
    session += 1;
    pending = {};
    if (timer) { clearTimeout(timer); timer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    retryDelay = 0;
    lastPull = null;
    writeOwed({});
    Object.keys(unverifiable).forEach((key) => { delete unverifiable[key]; });
    [queuedAt, settledAt, inFlight].forEach((record) => {
      Object.keys(record).forEach((key) => { delete record[key]; });
    });
  });
}

function readLocalSettings() {
  const out = {};
  for (const [key, lsKey] of Object.entries(SYNCED_KEYS)) {
    const raw = localStorage.getItem(lsKey);
    if (raw === null || raw === undefined) continue;
    if (JSON_KEYS.has(key)) {
      try { out[key] = JSON.parse(raw); } catch { /* ignore malformed JSON */ }
    } else {
      out[key] = raw;
    }
  }
  return out;
}

export async function pullSettings() {
  if (!isLoggedIn()) return null;
  // A session is live: what is still owed (by an earlier load, or by another
  // tab that has not sent it yet) goes up, and outranks this pull's answer.
  if (takeOwed() || (Object.keys(pending).length > 0 && !timer)) queueSync({});
  const askedAt = Date.now();
  const ask = ++askCount;
  const mine = session;
  // The part of `values` this device holds nothing newer for.
  const takeable = (values) => {
    const out = {};
    Object.keys(values).forEach((key) => { if (!newerHere(key, askedAt)) out[key] = values[key]; });
    return out;
  };
  try {
    const { settings } = await getUserSettings();
    if (mine !== session || ask < appliedAsk) return null;
    appliedAsk = ask;
    const serverHasSettings = settings && typeof settings === 'object' && Object.keys(settings).length > 0;

    if (!serverHasSettings) {
      // First-time sync: this account has nothing saved, so this device's values become
      // the account's.
      const local = takeable(readLocalSettings());
      if (Object.keys(local).length > 0) {
        queueSync(local);
        const sending = flush();
        if (sending) await sending;
      }
      window.dispatchEvent(new CustomEvent('flock-settings-loaded', { detail: {} }));
      return local;
    }

    // Only what this device holds nothing newer for is written and handed on.
    const taken = takeable(settings);
    for (const [key, lsKey] of Object.entries(SYNCED_KEYS)) {
      if (taken[key] === undefined) continue;
      // A null is a value the account cleared (Switch mode sends userMode: null).
      try {
        if (taken[key] === null) { localStorage.removeItem(lsKey); continue; }
        const value = JSON_KEYS.has(key) ? JSON.stringify(taken[key]) : String(taken[key]);
        localStorage.setItem(lsKey, value);
      } catch (_) { /* storage full or blocked */ }
    }
    pullSeq += 1;
    lastPull = { seq: pullSeq, askedAt, session: mine, values: taken };
    const loaded = new CustomEvent('flock-settings-loaded', { detail: taken });
    loaded.pullSeq = pullSeq;
    window.dispatchEvent(loaded);
    return settings;
  } catch (err) {
    console.warn('[settings] pull failed:', err.message);
    return null;
  }
}
