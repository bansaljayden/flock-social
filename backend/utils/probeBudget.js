// Identity is the authenticated numeric user id and nothing else.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

/** The rolling hourly limit is what bounds the burst at the boundary. */
function createUserBudget({ name = 'budget', hourly, daily, maxEntries = 20000 }) {
  if (!Number.isInteger(hourly) || hourly < 1) throw new Error(`${name}: hourly must be a positive integer`);
  if (!Number.isInteger(daily) || daily < 1) throw new Error(`${name}: daily must be a positive integer`);

  const entries = new Map(); // userId (number) -> { hits: number[], dayCount, dayResetAt }
  let lastPrune = 0;

  function prune(now) {
    lastPrune = now;
    for (const [k, v] of entries) {
      // An entry is only forgettable when BOTH windows are empty.
      if (now < v.dayResetAt) continue;
      v.hits = v.hits.filter((t) => now - t < HOUR_MS);
      if (v.hits.length === 0) entries.delete(k);
    }
    if (entries.size <= maxEntries) return;
    // Recovering a spent budget this way now costs a flood of accounts that have each
    // already spent a full day's allowance, which is more than the budget being
    // recovered.
    const byValue = [...entries.entries()].sort(
      (a, b) => (a[1].dayCount - b[1].dayCount) || (a[1].dayResetAt - b[1].dayResetAt)
    );
    // Evict down to a low-water mark, not to exactly maxEntries.
    const target = Math.floor(maxEntries * 0.9);
    for (const [k] of byValue) {
      if (entries.size <= target) break;
      entries.delete(k);
    }
  }

  function keyOf(userId) {
    // Only a number or a numeric string is an id.
    if (typeof userId !== 'number' && typeof userId !== 'string') return null;
    const n = Number(userId);
    // '5' and 5 must land in the same bucket, and anything that is not a real id is
    // denied rather than given a free lane.
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  // Consumes one unit if there is one. Returns true when the caller may proceed.
  function allow(userId) {
    const id = keyOf(userId);
    if (id === null) return false;
    const now = Date.now();
    if (now - lastPrune > PRUNE_INTERVAL_MS || entries.size > maxEntries) prune(now);

    let e = entries.get(id);
    if (!e) {
      e = { hits: [], dayCount: 0, dayResetAt: now + DAY_MS };
      entries.set(id, e);
    } else if (now >= e.dayResetAt) {
      // Carrying the timestamps across makes the hourly window genuinely rolling
      // everywhere, including here.
      e.dayCount = 0;
      e.dayResetAt = now + DAY_MS;
    }
    e.hits = e.hits.filter((t) => now - t < HOUR_MS);
    if (e.hits.length >= hourly || e.dayCount >= daily) return false;
    e.hits.push(now);
    e.dayCount += 1;
    return true;
  }

  // Non-consuming read, for tests and diagnostics.
  function remaining(userId) {
    const id = keyOf(userId);
    if (id === null) return { hourly: 0, daily: 0 };
    const now = Date.now();
    const e = entries.get(id);
    if (!e) return { hourly, daily };
    // The hour is rolling and survives the day rollover, so it is read the same way
    // either side of dayResetAt — mirroring allow().
    const hits = e.hits.filter((t) => now - t < HOUR_MS).length;
    const spentToday = now >= e.dayResetAt ? 0 : e.dayCount;
    return { hourly: Math.max(0, hourly - hits), daily: Math.max(0, daily - spentToday) };
  }

  // How long until allow() would say yes again, in milliseconds.
  function retryAfterMs(userId) {
    const id = keyOf(userId);
    if (id === null) return 0;
    const e = entries.get(id);
    if (!e) return 0;
    const now = Date.now();

    let ms = 0;
    const hits = e.hits.filter((t) => now - t < HOUR_MS);
    if (hits.length >= hourly) {
      // Ascending, because hits are pushed in order. One unit frees when the
      // (hits.length - hourly + 1)-th oldest leaves the window.
      const stamp = hits[hits.length - hourly];
      ms = Math.max(ms, stamp + HOUR_MS - now);
    }
    const spentToday = now >= e.dayResetAt ? 0 : e.dayCount;
    if (spentToday >= daily) ms = Math.max(ms, e.dayResetAt - now);
    return Math.max(0, ms);
  }

  function reset() { entries.clear(); lastPrune = 0; }

  return { allow, remaining, retryAfterMs, reset, limits: { hourly, daily }, name };
}

module.exports = { createUserBudget };
