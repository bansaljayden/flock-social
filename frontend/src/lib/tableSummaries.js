import React from 'react';
import { getTableSummaries, getTableSummary, isLoggedIn } from '../services/api';

// Also how often a mounted surface asks again.
export const TABLE_SUMMARY_FRESH_MS = 60 * 1000;
const DUE_SLACK_MS = 2 * 1000;
// Not shown past this even when no newer one has come: a quiet server.
export const TABLE_SUMMARY_KEEP_MS = 5 * 60 * 1000;
// The POST accepts up to fifty place ids.
export const TABLE_SUMMARY_BATCH_MAX = 50;

// The server accepts 1 to 30.
export const TABLE_PARTY_DEFAULT = 2;
export const TABLE_PARTY_MIN = 1;
export const TABLE_PARTY_MAX = 30;

export function clampParty(n) {
  const v = typeof n === 'string' && n.trim() !== '' ? Number(n) : n;
  if (typeof v !== 'number' || !Number.isFinite(v)) return TABLE_PARTY_DEFAULT;
  return Math.min(TABLE_PARTY_MAX, Math.max(TABLE_PARTY_MIN, Math.round(v)));
}

export function tablePartyFor(flock) {
  const count = flock ? Number(flock.memberCount) : NaN;
  if (!Number.isFinite(count) || count < TABLE_PARTY_DEFAULT) return TABLE_PARTY_DEFAULT;
  return clampParty(count);
}

export function tablePartyForFlockId(flocks, flockId) {
  if (flockId === null || flockId === undefined || !Array.isArray(flocks)) return TABLE_PARTY_DEFAULT;
  const flock = flocks.find((f) => f && String(f.id) === String(flockId));
  return flock ? tablePartyFor(flock) : TABLE_PARTY_DEFAULT;
}

// Google place ids are strings; a numeric local id is not a place.
const usableId = (id) => typeof id === 'string' && id.length > 0;

export function flockTablePlaceIds(flock) {
  if (!flock) return [];
  const fromVotes = (Array.isArray(flock.votes) ? flock.votes : []).map((v) => v && v.place_id);
  const fromCards = (Array.isArray(flock.messages) ? flock.messages : [])
    .filter((m) => m && m.message_type === 'venue_card' && m.venue_data)
    .map((m) => m.venue_data.place_id);
  return distinctPlaceIds([...fromVotes, ...fromCards]);
}

export function distinctPlaceIds(ids) {
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (!usableId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

// Anything without a party and at least one figure is no data.
export function usableSummary(s) {
  return !!s && typeof s === 'object' && !Array.isArray(s)
    && (typeof s.fits_now === 'boolean' || typeof s.open === 'number' || Array.isArray(s.busy_hours));
}

// `${party}|${placeId}` -> { summary: object | null, at: ms }.
const cache = new Map();
// placeId -> ms of the last "no data" answer.
const noData = new Map();
const inFlight = new Set();
// Asked for this tick, per party, sent together on the next flush.
const pending = new Map();
let flushTimer = null;
let flushWaiters = [];
const listeners = new Map();

const keyOf = (placeId, party) => `${party}|${placeId}`;

// Many suites mock services/api.js with factories that do not list these readers.
const canAsk = () => typeof isLoggedIn === 'function' && !!isLoggedIn()
  && typeof getTableSummaries === 'function' && typeof getTableSummary === 'function';

const now = () => Date.now();

function notify(keys) {
  const changed = keys instanceof Set ? keys : new Set(keys);
  if (changed.size === 0) return;
  listeners.forEach((watched, fn) => {
    const [few, many] = changed.size <= watched.size ? [changed, watched] : [watched, changed];
    for (const key of few) {
      if (many.has(key)) {
        try { fn(); } catch { /* a listener's own problem */ }
        break;
      }
    }
  });
}

function write(placeId, party, summary, at = now()) {
  const ok = usableSummary(summary);
  cache.set(keyOf(placeId, party), { summary: ok ? summary : null, at });
  if (ok) noData.delete(placeId);
  else noData.set(placeId, at);
}

// So an evening of panning a city does not keep every place id ever shown.
function sweep() {
  const cutoff = now() - TABLE_SUMMARY_KEEP_MS;
  cache.forEach((entry, key) => { if (entry.at < cutoff) cache.delete(key); });
  noData.forEach((at, placeId) => { if (at < cutoff) noData.delete(placeId); });
}

// Its own party's answer, or a "no data" for the place under any party.
function isFresh(placeId, party, slackMs = 0) {
  const limit = TABLE_SUMMARY_FRESH_MS - slackMs;
  const none = noData.get(placeId);
  if (none !== undefined && now() - none < limit) return true;
  const entry = cache.get(keyOf(placeId, party));
  return !!entry && now() - entry.at < limit;
}

// Returns the unsubscribe.
export function subscribeTableSummaries(fn, placeIds, party = TABLE_PARTY_DEFAULT) {
  const p = clampParty(party);
  listeners.set(fn, new Set(distinctPlaceIds(placeIds).map((id) => keyOf(id, p))));
  return () => { listeners.delete(fn); };
}

export function readTableSummary(placeId, party = TABLE_PARTY_DEFAULT) {
  const entry = cache.get(keyOf(placeId, clampParty(party)));
  if (entry && now() - entry.at <= TABLE_SUMMARY_KEEP_MS) return entry.summary;
  const none = noData.get(placeId);
  if (none !== undefined && now() - none <= TABLE_SUMMARY_KEEP_MS) return null;
  return undefined;
}

export function tableSummaryCacheSizeForTests() {
  return cache.size + noData.size;
}

// { [placeId]: summary } for the places with one.
export function readTableSummaries(placeIds, party = TABLE_PARTY_DEFAULT) {
  const entries = [];
  for (const id of distinctPlaceIds(placeIds)) {
    const s = readTableSummary(id, party);
    if (s) entries.push([id, s]);
  }
  return Object.fromEntries(entries);
}

// One POST per party per fifty ids. Resolves once every POST has settled.
async function flush() {
  flushTimer = null;
  sweep();
  const batches = new Map(pending);
  pending.clear();
  const waiters = flushWaiters;
  flushWaiters = [];
  const sends = [];
  const written = new Set();
  batches.forEach((ids, party) => {
    const list = Array.from(ids);
    for (let i = 0; i < list.length; i += TABLE_SUMMARY_BATCH_MAX) {
      const chunk = list.slice(i, i + TABLE_SUMMARY_BATCH_MAX);
      chunk.forEach((id) => inFlight.add(keyOf(id, party)));
      sends.push(
        Promise.resolve()
          .then(() => getTableSummaries(chunk, party))
          .then((data) => {
            const got = data && typeof data === 'object' && data.summaries && typeof data.summaries === 'object' ? data.summaries : {};
            const at = now();
            // The ids the server did not name are remembered as "no data".
            chunk.forEach((id) => {
              write(id, party, Object.prototype.hasOwnProperty.call(got, id) ? got[id] : null, at);
              written.add(keyOf(id, party));
            });
          })
          // A line that comes and goes with the network would be worse than one a minute behind.
          .catch(() => {})
          .finally(() => { chunk.forEach((id) => inFlight.delete(keyOf(id, party))); }),
      );
    }
  });
  await Promise.all(sends);
  notify(written);
  waiters.forEach((resolve) => resolve());
}

function scheduleFlush() {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => { flush(); }, 0);
}

export function requestTableSummaries(placeIds, party = TABLE_PARTY_DEFAULT, { refresh = false } = {}) {
  if (!canAsk()) return Promise.resolve();
  const p = clampParty(party);
  const due = distinctPlaceIds(placeIds).filter((id) => !inFlight.has(keyOf(id, p)) && !isFresh(id, p, refresh ? DUE_SLACK_MS : 0));
  if (due.length === 0) return Promise.resolve();
  if (!pending.has(p)) pending.set(p, new Set());
  const set = pending.get(p);
  due.forEach((id) => set.add(id));
  scheduleFlush();
  return new Promise((resolve) => { flushWaiters.push(resolve); });
}

// By the GET, for a surface that shows one venue.
export function requestTableSummary(placeId, party = TABLE_PARTY_DEFAULT, { refresh = false } = {}) {
  if (!canAsk() || !usableId(placeId)) return Promise.resolve();
  const p = clampParty(party);
  const key = keyOf(placeId, p);
  if (inFlight.has(key) || isFresh(placeId, p, refresh ? DUE_SLACK_MS : 0)) return Promise.resolve();
  inFlight.add(key);
  sweep();
  return Promise.resolve()
    .then(() => getTableSummary(placeId, p))
    .then((data) => { write(placeId, p, data); notify([key]); })
    .catch((err) => {
      if (err && err.status === 404) { write(placeId, p, null); notify([key]); }
    })
    .finally(() => { inFlight.delete(key); });
}


const noop = () => {};

function sameEntries(a, b) {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && kb.every((k) => a[k] === b[k]);
}

export function useTableSummaries(placeIds, party = TABLE_PARTY_DEFAULT, enabled = true) {
  const p = clampParty(party);
  // One string, so a list that re-renders with the same places does not resubscribe.
  const idsKey = distinctPlaceIds(placeIds).join('\n');
  const lastRef = React.useRef({});
  const getSnapshot = React.useCallback(() => {
    const next = readTableSummaries(idsKey ? idsKey.split('\n') : [], p);
    if (sameEntries(lastRef.current, next)) return lastRef.current;
    lastRef.current = next;
    return next;
  }, [idsKey, p]);
  const subscribe = React.useCallback((onChange) => {
    if (!enabled || !idsKey) return noop;
    return subscribeTableSummaries(onChange, idsKey.split('\n'), p);
  }, [idsKey, p, enabled]);
  const out = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  React.useEffect(() => {
    if (!enabled || !idsKey) return undefined;
    const ids = idsKey.split('\n');
    requestTableSummaries(ids, p);
    const timer = setInterval(() => {
      // Expiry must repaint even when a refresh fails or remains in flight.
      notify(ids.map((placeId) => keyOf(placeId, p)));
      requestTableSummaries(ids, p, { refresh: true });
    }, TABLE_SUMMARY_FRESH_MS);
    return () => clearInterval(timer);
  }, [idsKey, p, enabled]);
  return out;
}

export function useTableSummary(placeId, party = TABLE_PARTY_DEFAULT, enabled = true) {
  const p = clampParty(party);
  const id = usableId(placeId) ? placeId : null;
  const getSnapshot = React.useCallback(() => (id ? (readTableSummary(id, p) || null) : null), [id, p]);
  const subscribe = React.useCallback((onChange) => {
    if (!enabled || !id) return noop;
    return subscribeTableSummaries(onChange, [id], p);
  }, [id, p, enabled]);
  const out = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  React.useEffect(() => {
    if (!enabled || !id) return undefined;
    requestTableSummary(id, p);
    const timer = setInterval(() => {
      notify([keyOf(id, p)]);
      requestTableSummary(id, p, { refresh: true });
    }, TABLE_SUMMARY_FRESH_MS);
    return () => clearInterval(timer);
  }, [id, p, enabled]);
  return out;
}

// Tests only: writes an answer straight into the cache.
export function seedTableSummaryForTests(placeId, party, summary) {
  const p = clampParty(party);
  write(placeId, p, summary);
  notify([keyOf(placeId, p)]);
}

export function resetTableSummariesForTests() {
  cache.clear();
  noData.clear();
  inFlight.clear();
  pending.clear();
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  flushWaiters = [];
  listeners.clear();
}
