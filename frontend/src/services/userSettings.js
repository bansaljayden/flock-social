import { getUserSettings, updateUserSettings, isLoggedIn } from './api';

// Synced setting -> localStorage key. Keep in sync with the state initializers that read them.
const SYNCED_KEYS = {
  theme: 'flock-theme',
  themeMode: 'flock-theme-mode',
  mapType: 'flock_map_type',
  birdieCorner: 'flock_birdie_corner',
  sosCorner: 'flock_sos_corner',
  pinnedFlockIds: 'flock_pinned',
  flockOrder: 'flock_order',
  // Venue onboarding is not synced (flockVenueOnboardingComplete).
  userMode: 'flockUserMode',
  locationEnabled: 'flock_location_enabled',
  safetyOn: 'flock_safety_on',
  userInterests: 'flock_interests',
  // The pre-peak push.
  crowdAlerts: 'flock_crowd_alerts',
};

const JSON_KEYS = new Set(['pinnedFlockIds', 'flockOrder', 'userInterests']);

// READ BEFORE ADDING A SYNCED KEY: everything not in JSON_KEYS is stored with String(), so an array
// or an object must be listed there.

let pending = {};
let timer = null;

// One write on the wire at a time; what queues meanwhile goes next, merged.
let writing = false;
let retryTimer = null;
let retryDelay = 0;

let session = 0;

// pullSettings leaves these keys alone, so the screen keeps the change and the account gets it.
const queuedAt = {};
const settledAt = {};
const inFlight = {};
// A count, not the clock: two asked in one millisecond tied.
let askCount = 0;
let appliedAsk = 0;

// Edits not yet confirmed by the server, kept across a reload (takeOwed).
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

// Not covered: two tabs sending the same key at once can commit in either order.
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
// At a pull's start: what is owed goes into the queue, counted as newer than the pull's answer.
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

// latestPull() hands the answer to a listener that attached late, numbered so it is taken once.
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

// Recorded as held when it is not the same, because the caller is about to send it.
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

const worthAnotherTry = (err) => Boolean(err) && (err.isNetworkError || err.status === 429 || err.status >= 500);

// Returns the write, which never rejects, or null.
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
  // Unless its own debounce is still running.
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
    // The session has ended: neither re-queued nor announced.
    if (mine !== session) { next(); return; }
    console.warn('[settings] sync failed:', err.message);
    // Dropped, the next launch would take the account's older value.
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
  // Whatever the device says about being online.
  retryDelay = Math.min(retryDelay ? retryDelay * 2 : 5000, 5 * 60 * 1000);
  retryTimer = setTimeout(() => { retryTimer = null; flush(); }, retryDelay);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    // Arms the debounce over what a dead spot stranded.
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
  // What is still owed goes up, and outranks this pull's answer.
  if (takeOwed() || (Object.keys(pending).length > 0 && !timer)) queueSync({});
  const askedAt = Date.now();
  const ask = ++askCount;
  const mine = session;
  // What this device holds nothing newer for.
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
      // The account has nothing saved, so this device's values become the account's.
      const local = takeable(readLocalSettings());
      if (Object.keys(local).length > 0) {
        queueSync(local);
        const sending = flush();
        if (sending) await sending;
      }
      window.dispatchEvent(new CustomEvent('flock-settings-loaded', { detail: {} }));
      return local;
    }

    const taken = takeable(settings);
    for (const [key, lsKey] of Object.entries(SYNCED_KEYS)) {
      if (taken[key] === undefined) continue;
      // A value the account cleared.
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
