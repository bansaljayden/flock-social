// Daily spending limits on billed Google Places calls.

const { msUntilUtcMidnight } = require('./retryAfter');

const HOUR_MS = 60 * 60 * 1000;

const PER_USER_HOURLY = 30;
const GLOBAL_DAILY = 3000;
// The most the doors with no authenticated caller may take out of GLOBAL_DAILY in one UTC
// day; GLOBAL_DAILY - UNAUTH_DAILY is the authenticated product's reserve.
const UNAUTH_DAILY = 1800;

// Soft ceiling on tracked users. Deliberately generous: the entries are tiny
// and dropping them is what costs money, not keeping them.
const MAX_TRACKED_USERS = 20000;
// Evict down to here rather than to exactly MAX.
const EVICT_TARGET = 18000;

const userHits = new Map(); // userId (number) -> number[] of charge timestamps
let dayKey = utcDay();
let dayCount = 0;
// The unauthenticated slice of dayCount.
let unauthDayCount = 0;
// The photo proxy's share of dayCount, for the admin cost panel only, never a gate. It lives and
// resets exactly as dayCount does, so the panel can subtract one from the other; the durable
// places_photo_spend covers the whole UTC day and dayCount only the life of this process.
let photoDayCount = 0;

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

// '5' and 5 are the same user and must share one bucket.
function keyOf(userId) {
  // Only a number or a numeric string is an id.
  if (typeof userId !== 'number' && typeof userId !== 'string') return null;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function assertCost(cost) {
  if (!Number.isInteger(cost) || cost < 1 || cost > PER_USER_HOURLY) {
    throw new Error(
      `placesBudget: cost must be an integer between 1 and ${PER_USER_HOURLY}, got ${String(cost)}`
    );
  }
}

function rollDay() {
  const today = utcDay();
  if (today !== dayKey) {
    dayKey = today;
    dayCount = 0;
    unauthDayCount = 0;
    photoDayCount = 0;
  }
}

// Never clear() the whole map to make room.
function evictIfOversized(now) {
  if (userHits.size <= MAX_TRACKED_USERS) return;
  for (const [k, v] of userHits) {
    const live = v.filter((t) => now - t < HOUR_MS);
    if (live.length === 0) userHits.delete(k);
    else if (live.length !== v.length) userHits.set(k, live);
  }
  if (userHits.size <= MAX_TRACKED_USERS) return;
  const bySpend = [...userHits.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of bySpend) {
    if (userHits.size <= EVICT_TARGET) break;
    userHits.delete(k);
  }
}

/** Charge the shared paid-Places budget for an authenticated user. */
function allowPlacesSearch(userId, cost = 1) {
  // `cost` is always a literal in the calling code, never user input, so a bad one is a
  // programming error.
  assertCost(cost);
  const units = cost;
  const id = keyOf(userId);
  if (id === null) return false;

  rollDay();
  if (dayCount + units > GLOBAL_DAILY) return false;

  const now = Date.now();
  const hits = (userHits.get(id) || []).filter((t) => now - t < HOUR_MS);
  if (hits.length + units > PER_USER_HOURLY) {
    // Still write back the pruned array so an idle-then-refused user does not
    // keep a stale hour of timestamps alive.
    userHits.set(id, hits);
    return false;
  }

  for (let i = 0; i < units; i++) hits.push(now);
  userHits.set(id, hits);
  dayCount += units;
  evictIfOversized(now);
  return true;
}

/**
 * Charges the daily ceiling and the unauthenticated share of it, for paid Places doors with nobody
 * signed in (the public demo, the venue badge, the photo proxy). Each keeps its own per-IP gate and
 * daily ceiling; this one covers the Google bill.
 */
function allowGlobalPlacesCall(cost = 1, { photo = false } = {}) {
  assertCost(cost);
  const units = cost;
  rollDay();
  if (dayCount + units > GLOBAL_DAILY) return false;
  // Checked BEFORE either counter moves.
  if (unauthDayCount + units > UNAUTH_DAILY) return false;
  dayCount += units;
  unauthDayCount += units;
  if (photo === true) photoDayCount += units;
  return true;
}

/**
 * When a refused caller may come back, and which ceiling refused them: PER_USER_HOURLY is a rolling
 * 60 minutes and GLOBAL_DAILY a fixed UTC day, so a route can say how long the wait really is.
 */
function placesRetryAfter(userId, cost = 1) {
  const units = Number.isInteger(cost) && cost >= 1 && cost <= PER_USER_HOURLY ? cost : 1;
  rollDay();

  if (dayCount + units > GLOBAL_DAILY) {
    return { leg: 'global-day', ms: msUntilUtcMidnight() };
  }

  const id = keyOf(userId);
  // An unidentifiable caller is refused forever rather than throttled, so there
  // is no honest window to report. The route says so instead of inventing one.
  if (id === null) return { leg: 'identity', ms: 0 };

  const now = Date.now();
  const hits = (userHits.get(id) || []).filter((t) => now - t < HOUR_MS);
  if (hits.length + units > PER_USER_HOURLY) {
    // `hits` is ascending because charges are pushed in order.
    const over = hits.length + units - PER_USER_HOURLY;
    const stamp = hits[Math.min(over, hits.length) - 1];
    return { leg: 'user-hour', ms: Math.max(1, stamp + HOUR_MS - now) };
  }

  return { leg: null, ms: 0 };
}

/** The same question for the doors with no authenticated caller. */
function globalPlacesRetryAfter(cost = 1) {
  const units = Number.isInteger(cost) && cost >= 1 && cost <= PER_USER_HOURLY ? cost : 1;
  rollDay();
  if (dayCount + units > GLOBAL_DAILY) return { leg: 'global-day', ms: msUntilUtcMidnight() };
  if (unauthDayCount + units > UNAUTH_DAILY) return { leg: 'unauth-day', ms: msUntilUtcMidnight() };
  return { leg: null, ms: 0 };
}

/** Non-consuming read, for tests and diagnostics. */
function placesBudgetStatus(userId) {
  rollDay();
  const now = Date.now();
  const id = keyOf(userId);
  const hits = id === null ? [] : (userHits.get(id) || []).filter((t) => now - t < HOUR_MS);
  return {
    day: dayKey,
    globalUsed: dayCount,
    globalRemaining: Math.max(0, GLOBAL_DAILY - dayCount),
    unauthUsed: unauthDayCount,
    unauthRemaining: Math.max(0, UNAUTH_DAILY - unauthDayCount),
    // The photo proxy's share of globalUsed, same window. For the cost panel.
    photoUsed: photoDayCount,
    userRemaining: id === null ? 0 : Math.max(0, PER_USER_HOURLY - hits.length),
    trackedUsers: userHits.size,
    limits: { perUserHourly: PER_USER_HOURLY, globalDaily: GLOBAL_DAILY, unauthDaily: UNAUTH_DAILY },
    // Say it out loud everywhere the numbers are read: this is process-local.
    inMemory: true,
  };
}

// Production code must never reset a spending counter.
function __resetPlacesBudget({ keepUsers = false } = {}) {
  if (!keepUsers) userHits.clear();
  dayKey = utcDay();
  dayCount = 0;
  unauthDayCount = 0;
  photoDayCount = 0;
}

// A read-only look at whether a charge would be allowed, for a route that has to reserve
// units one call at a time but must not START a request it cannot finish.
function refundPlacesSearch(userId, units = 1) {
  assertCost(units);
  const id = keyOf(userId);
  if (id === null) return 0;
  const hits = userHits.get(id) || [];
  const returned = Math.min(units, hits.length);
  hits.splice(hits.length - returned, returned);
  userHits.set(id, hits);
  dayCount = Math.max(0, dayCount - returned);
  return returned;
}

function canAffordPlacesSearch(userId, units = 1) {
  assertCost(units);
  const id = keyOf(userId);
  if (id === null) return false;
  rollDay();
  if (dayCount + units > GLOBAL_DAILY) return false;
  const now = Date.now();
  const hits = (userHits.get(id) || []).filter((t) => now - t < HOUR_MS);
  return hits.length + units <= PER_USER_HOURLY;
}

module.exports = {
  allowPlacesSearch,
  canAffordPlacesSearch,
  refundPlacesSearch,
  allowGlobalPlacesCall,
  placesRetryAfter,
  globalPlacesRetryAfter,
  placesBudgetStatus,
  __resetPlacesBudget,
  PER_USER_HOURLY,
  GLOBAL_DAILY,
  UNAUTH_DAILY,
};
