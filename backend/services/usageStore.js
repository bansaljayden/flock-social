// Lazy, so the two meters can require this file without pulling the pool into
// every unit test that loads them.
const db = () => require('../config/database');

// How long a change waits for company before it is written.
const FLUSH_DELAY_MS = 250;
const RETRY_HYDRATE_MS = 60 * 1000;
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
const LOG_EVERY_MS = 10 * 60 * 1000;

// Rows older than this are deleted.
const KEEP_DAYS = 62;

const UPSERT_SQL = `INSERT INTO usage_meters (user_id, meter, period, used, tokens, venues, updated_at)
VALUES ($1::int, $2::text, $3::text, $4::int, $5::bigint, $6::text[], NOW())
ON CONFLICT (user_id, meter, period) DO UPDATE
   SET used = EXCLUDED.used,
       tokens = EXCLUDED.tokens,
       venues = ARRAY(SELECT DISTINCT v FROM unnest(usage_meters.venues || EXCLUDED.venues) AS v),
       updated_at = NOW()`;


const SELECT_SQL = `SELECT user_id, meter, period, used, tokens, venues
  FROM usage_meters
 WHERE (meter = 'forecast' AND period = $1::text)
    OR (meter = 'birdie' AND period = $2::text)`;

const PRUNE_SQL = `DELETE FROM usage_meters WHERE updated_at < NOW() - make_interval(days => $1::int)`;

// A foreign-key refusal means the account was deleted between the change and
// the write. The CASCADE already took its rows; there is nothing to say.
const FK_VIOLATION = '23503';

let enabled = false;
const pending = new Map(); // `${userId}|${meter}|${period}` -> row
let flushTimer = null;
let flushing = false;
let hydrateRetry = null;
let pruneTimer = null;
let lastFailureLog = 0;

function monthKey(now = new Date()) {
  return now.toISOString().slice(0, 7); // YYYY-MM (UTC), forecastUsage's period
}

function dayKey(now = new Date()) {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD (UTC), birdieUsage's period
}

function logFailure(what, err) {
  if (err && err.code === FK_VIOLATION) return;
  const now = Date.now();
  if (now - lastFailureLog < LOG_EVERY_MS) return;
  lastFailureLog = now;
  console.error(`[usage-meters] ${what} failed; the meters keep enforcing from memory:`, err?.message || err);
}

function scheduleFlush() {
  if (flushTimer || flushing) return;
  flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
  if (flushTimer.unref) flushTimer.unref();
}

async function flush() {
  flushTimer = null;
  if (flushing || pending.size === 0) return;
  flushing = true;
  const batch = [...pending.values()];
  pending.clear();
  try {
    for (const row of batch) {
      try {
        await db().query(UPSERT_SQL, [row.userId, row.meter, row.period, row.used, row.tokens, row.venues]);
      } catch (err) {
        logFailure('a meter write', err);
      }
    }
  } finally {
    flushing = false;
    if (pending.size > 0) scheduleFlush();
  }
}

/** Record one meter row's new absolute value. */
function persist(row) {
  if (!enabled) return;
  pending.set(`${row.userId}|${row.meter}|${row.period}`, row);
  scheduleFlush();
}

/** Write whatever is waiting now. Shutdown calls this before the pool closes. */
async function flushNow() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  // A batch already in flight finishes on its own; wait for it, then write
  // what arrived meanwhile. Bounded, because shutdown has its own deadline.
  for (let i = 0; i < 40 && (flushing || pending.size > 0); i += 1) {
    if (flushing) await new Promise((r) => setTimeout(r, 25));
    else await flush();
  }
}

function schedulePrune() {
  if (pruneTimer) return;
  const run = () => {
    Promise.resolve()
      .then(() => db().query(PRUNE_SQL, [KEEP_DAYS]))
      .catch((err) => logFailure('the meter prune', err));
  };
  run();
  pruneTimer = setInterval(run, PRUNE_EVERY_MS);
  if (pruneTimer.unref) pruneTimer.unref();
}

/** Load this period's rows into the meters and turn writes on. */
async function hydrate() {
  if (enabled) return true;
  const month = monthKey();
  const day = dayKey();
  try {
    const r = await db().query(SELECT_SQL, [month, day]);
    const rows = r && Array.isArray(r.rows) ? r.rows : [];
    // Required here rather than at the top: both meters require this file.
    const forecastUsage = require('./forecastUsage');
    const birdieUsage = require('./birdieUsage');
    let loaded = 0;
    for (const row of rows) {
      const took = row.meter === 'forecast' ? forecastUsage.__hydrate(row)
        : row.meter === 'birdie' ? birdieUsage.__hydrate(row)
          : false;
      if (took) loaded += 1;
    }
    enabled = true;
    if (hydrateRetry) {
      clearTimeout(hydrateRetry);
      hydrateRetry = null;
    }
    console.log(`[usage-meters] loaded ${loaded} meter row(s) for ${month} and ${day}; meters are kept across restarts`);
    schedulePrune();
    return true;
  } catch (err) {
    console.error('[usage-meters] could not load the stored meters. The free-tier meters enforce from memory only, and reset on the next restart, until a retry succeeds:', err?.message || err);
    if (!hydrateRetry) {
      hydrateRetry = setTimeout(() => {
        hydrateRetry = null;
        hydrate();
      }, RETRY_HYDRATE_MS);
      if (hydrateRetry.unref) hydrateRetry.unref();
    }
    return false;
  }
}

function isEnabled() {
  return enabled;
}

// Tests only. Production never turns persistence back off.
function __reset() {
  enabled = false;
  pending.clear();
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (hydrateRetry) clearTimeout(hydrateRetry);
  hydrateRetry = null;
  if (pruneTimer) clearInterval(pruneTimer);
  pruneTimer = null;
  flushing = false;
  lastFailureLog = 0;
}

module.exports = {
  persist,
  flushNow,
  hydrate,
  isEnabled,
  KEEP_DAYS,
  __reset,
};
