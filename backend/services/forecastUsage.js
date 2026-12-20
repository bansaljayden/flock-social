// Monthly per-user meter for crowd levels AND the AI crowd forecast.
const usageStore = require('./usageStore');

const FREE_MONTHLY_FORECASTS = 30;

// account id (positive integer) -> { month: 'YYYY-MM', count: number, venues: Set }
const usage = new Map();

function monthKey() {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

// Why it matters even though every caller today passes a number: this is a Map
// keyed by whatever it is handed, so the moment ONE call site reaches it with a
// string id (a route param, a socket payload, a JSON body — the shapes user ids
// arrive in everywhere else in this repo) that spelling gets its own fresh
// allowance, and the same person can spend the free tier twice. It also stops
// `undefined` from becoming a single shared bucket that every unidentified
// caller in the process draws down together.
function accountKey(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') return null;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// A venue already viewed this month is free to view again.
function hasViewed(userId, placeId) {
  const id = accountKey(userId);
  if (id === null || typeof placeId !== 'string' || !placeId) return false;
  const rec = usage.get(id);
  return !!(rec && rec.month === monthKey() && rec.venues && rec.venues.has(placeId));
}

function getUsedThisMonth(userId) {
  const id = accountKey(userId);
  if (id === null) return 0;
  const rec = usage.get(id);
  if (!rec || rec.month !== monthKey()) return 0;
  return rec.count;
}

function persist(id, rec) {
  // Skip building the row at all until boot has loaded the table.
  if (!usageStore.isEnabled()) return;
  usageStore.persist({
    userId: id, meter: 'forecast', period: rec.month, used: rec.count, tokens: 0, venues: [...rec.venues],
  });
}

// Call this only when a free (non-premium) user is actually consuming a gated forecast.
function recordView(userId, placeId) {
  const id = accountKey(userId);
  if (id === null) return 0;
  const venue = typeof placeId === 'string' && placeId ? placeId : null;
  const month = monthKey();
  const rec = usage.get(id);
  if (!rec || rec.month !== month) {
    const fresh = { month, count: 1, venues: new Set(venue ? [venue] : []) };
    usage.set(id, fresh);
    persist(id, fresh);
    return 1;
  }
  if (venue && rec.venues.has(venue)) return rec.count;
  if (venue) rec.venues.add(venue);
  rec.count += 1;
  persist(id, rec);
  return rec.count;
}

// Loads one stored row for the CURRENT month; a row for any other month is ignored.
function __hydrate(row) {
  const id = accountKey(row && row.user_id);
  if (id === null || !row || row.period !== monthKey()) return false;
  const used = Number(row.used);
  const count = Number.isInteger(used) && used > 0 ? used : 0;
  const venues = Array.isArray(row.venues) ? row.venues.filter((v) => typeof v === 'string' && v) : [];
  const rec = usage.get(id);
  if (!rec || rec.month !== row.period) {
    const set = new Set(venues);
    usage.set(id, { month: row.period, count: Math.max(count, set.size), venues: set });
  } else {
    for (const v of venues) rec.venues.add(v);
    rec.count = Math.max(rec.count, count, rec.venues.size);
  }
  return true;
}

// Hourly cleanup of stale (previous-month) entries so the map can't grow forever.
const cleanup = setInterval(() => {
  const month = monthKey();
  for (const [userId, rec] of usage) {
    if (rec.month !== month) usage.delete(userId);
  }
}, 3600000);
if (cleanup.unref) cleanup.unref(); // don't hold the process / test runner open

module.exports = { FREE_MONTHLY_FORECASTS, getUsedThisMonth, recordView, hasViewed, __hydrate };
