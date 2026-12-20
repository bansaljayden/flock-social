// The durable half of the Places photo proxy: the cache that survives a deploy,
// and the spend ledger that is denominated in dollars instead of in requests.

const crypto = require('crypto');
const pool = require('../config/database');
const { RATES, DAYS_PER_MONTH } = require('./costModel');
const { recordJobRun } = require('../utils/serverFault');

const PHOTO_SKU = RATES.places.skus.photos;

// Everything else is derived from it.
const PHOTO_BUDGET_USD_PER_YEAR = (() => {
  const raw = Number(process.env.PHOTO_BUDGET_USD_PER_YEAR);
  // A misconfigured env var must not silently become a bigger bill or a dark product.
  return Number.isFinite(raw) && raw > 0 ? raw : 300;
})();

const PHOTO_BUDGET_USD_PER_MONTH = PHOTO_BUDGET_USD_PER_YEAR / 12;
const PHOTO_FREE_FETCHES_PER_MONTH = PHOTO_SKU.freePerMonth;
const PHOTO_PAID_FETCHES_PER_MONTH = Math.floor(
  (PHOTO_BUDGET_USD_PER_MONTH / PHOTO_SKU.perThousand) * 1000
);
const PHOTO_FETCH_BUDGET_MONTH = PHOTO_FREE_FETCHES_PER_MONTH + PHOTO_PAID_FETCHES_PER_MONTH;

// A daily brake, not a second budget.
const PHOTO_DAY_BURST_MULTIPLE = 3;
const PHOTO_FETCH_BURST_PER_DAY = Math.ceil(
  (PHOTO_FETCH_BUDGET_MONTH / DAYS_PER_MONTH) * PHOTO_DAY_BURST_MULTIPLE
);

// 30 consecutive calendar days. See the terms block at the top of this file for
// where that number comes from and what it does and does not cover.
const PHOTO_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Keys sha256 of `<photo resource name>|<maxWidthPx>`.
function photoCacheKey(photoRef, maxWidth) {
  return crypto.createHash('sha256').update(`${photoRef}|${maxWidth}`).digest('hex');
}


/** Read one cached photo, or null. */
async function readStoredPhoto(cacheKey) {
  try {
    const r = await pool.query(
      `SELECT content_type, bytes, fetched_at
         FROM places_photo_cache
        WHERE cache_key = $1
          AND fetched_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')`,
      [cacheKey, PHOTO_CACHE_TTL_MS]
    );
    if (r.rows.length === 0) return null;
    const row = r.rows[0];
    return {
      buffer: Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes),
      contentType: row.content_type,
      ts: new Date(row.fetched_at).getTime(),
    };
  } catch (err) {
    console.error('[Photo Store] read failed, treating as a miss:', err.message);
    return null;
  }
}

/** Write one photo through to Postgres. */
async function writeStoredPhoto(cacheKey, { buffer, contentType }) {
  try {
    await pool.query(
      `INSERT INTO places_photo_cache (cache_key, content_type, bytes, byte_len, fetched_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (cache_key) DO UPDATE
         SET content_type = EXCLUDED.content_type,
             bytes        = EXCLUDED.bytes,
             byte_len     = EXCLUDED.byte_len,
             fetched_at   = NOW()`,
      [cacheKey, contentType, buffer, buffer.length]
    );
    return true;
  } catch (err) {
    console.error('[Photo Store] write failed, the photo will be re-bought later:', err.message);
    return false;
  }
}

/** Delete everything past the TTL. */
async function prunePhotoStore() {
  try {
    const r = await pool.query(
      `DELETE FROM places_photo_cache
        WHERE fetched_at <= NOW() - ($1::bigint * INTERVAL '1 millisecond')`,
      [PHOTO_CACHE_TTL_MS]
    );
    if (r.rowCount > 0) console.log(`[Photo Store] expired ${r.rowCount} cached photos`);
    // Hourly from server.js. A prune that keeps failing is a terms problem,
    // not a disk one, so it reports to the stalled-job check.
    recordJobRun('photoPrune', true, null, 60 * 60 * 1000);
    return r.rowCount;
  } catch (err) {
    console.error('[Photo Store] prune failed:', err.message);
    recordJobRun('photoPrune', false, err, 60 * 60 * 1000);
    return null;
  }
}

// A refusal returns zero rows and charges nothing. All-or-nothing, the same rule
// utils/placesBudget.js states: a partial charge would leave a caller believing
// it may proceed.
const CHARGE_SQL = `
  INSERT INTO places_photo_spend AS s (day, fetches, updated_at)
  SELECT d.day, 1, NOW()
    FROM (SELECT (NOW() AT TIME ZONE 'utc')::date AS day) d
   WHERE (SELECT COALESCE(SUM(p.fetches), 0)
            FROM places_photo_spend p
           WHERE p.day >= DATE_TRUNC('month', d.day)::date
             AND p.day <  d.day) < $1
  ON CONFLICT (day) DO UPDATE
     SET fetches = s.fetches + 1, updated_at = NOW()
   WHERE s.fetches < $2
     AND s.fetches + (SELECT COALESCE(SUM(p.fetches), 0)
                        FROM places_photo_spend p
                       WHERE p.day >= DATE_TRUNC('month', s.day)::date
                         AND p.day <  s.day) < $1
  RETURNING s.fetches, s.day::text AS day`;

// The day travels as text ('YYYY-MM-DD') because node-postgres turns a DATE into a
// local-midnight Date, which can name the wrong day once converted back.
const REFUND_SQL = `
  UPDATE places_photo_spend
     SET fetches = fetches - 1, updated_at = NOW()
   WHERE day = $1::date AND fetches > 0
  RETURNING fetches`;

// The ceiling being reached is INFORMATION, not an error to swallow, but it is
// also reached once per request until midnight, so the log is throttled to one
// line per hour per reason rather than one per refused photo.
const lastLoggedAt = new Map();
function logOncePerHour(reason, line) {
  const now = Date.now();
  const prev = lastLoggedAt.get(reason) || 0;
  if (now - prev < 60 * 60 * 1000) return;
  lastLoggedAt.set(reason, now);
  console.warn(line);
}

/** Charge one billable Google photo fetch, or refuse. */
async function chargePhotoFetch() {
  let r;
  try {
    r = await pool.query(CHARGE_SQL, [PHOTO_FETCH_BUDGET_MONTH, PHOTO_FETCH_BURST_PER_DAY]);
  } catch (err) {
    console.error('[Photo Budget] ledger unavailable, refusing the fetch:', err.message);
    return { allowed: false, dayFetches: null, reason: 'ledger-unavailable' };
  }

  if (r.rows.length > 0) {
    const dayFetches = Number(r.rows[0].fetches);
    // Say something while it is still possible to act on it.
    if (dayFetches >= Math.floor(PHOTO_FETCH_BURST_PER_DAY * 0.8)) {
      logOncePerHour(
        'day-80',
        `[Photo Budget] ${dayFetches} photo fetches today against a daily brake of `
        + `${PHOTO_FETCH_BURST_PER_DAY}. The brake is 3x the even pace for a `
        + `$${PHOTO_BUDGET_USD_PER_YEAR}/year budget; raise PHOTO_BUDGET_USD_PER_YEAR if this is real traffic.`
      );
    }
    // `day` is what refundPhotoFetch needs to hand this charge back.
    return { allowed: true, dayFetches, reason: null, day: r.rows[0].day || null };
  }

  // Refused. Which ceiling it was is worth knowing, so read (non-consuming) and
  // say. A read that itself fails must not turn a clean refusal into a throw.
  let status = null;
  try {
    status = await photoSpendStatus();
  } catch { /* the refusal stands either way */ }

  const monthBound = status && status.monthUsed >= PHOTO_FETCH_BUDGET_MONTH;
  const reason = monthBound ? 'month-budget' : 'day-burst';
  logOncePerHour(
    reason,
    monthBound
      ? `[Photo Budget] MONTH CEILING REACHED. ${status.monthUsed} photo fetches bought this `
        + `month against a ceiling of ${PHOTO_FETCH_BUDGET_MONTH}, which is the `
        + `$${PHOTO_BUDGET_USD_PER_YEAR}/year budget. Already-cached photos keep serving; a venue `
        + `nobody has viewed this month will have no picture until the 1st. Raise `
        + `PHOTO_BUDGET_USD_PER_YEAR to buy more.`
      : `[Photo Budget] DAILY BRAKE REACHED at ${PHOTO_FETCH_BURST_PER_DAY} fetches. `
        + `Cached photos keep serving; new venues resume at 00:00 UTC. This brake exists so one `
        + `day cannot spend the month, so hitting it repeatedly means the annual budget is too low.`
  );
  return { allowed: false, dayFetches: status ? status.dayUsed : null, reason };
}

/** Hand back a charge Google refused before billing it. */
async function refundPhotoFetch(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  try {
    const r = await pool.query(REFUND_SQL, [day]);
    return r.rows.length > 0;
  } catch (err) {
    // The worst outcome is one unit spent for nothing, which is where this
    // started, so a failure is a log line and nothing more.
    console.error('[Photo Budget] refund failed:', err.message);
    return false;
  }
}

/** Non-consuming read for the admin cost panel and for tests. */
async function photoSpendStatus() {
  const r = await pool.query(
    `SELECT
       COALESCE(SUM(fetches) FILTER (
         WHERE day >= DATE_TRUNC('month', (NOW() AT TIME ZONE 'utc')::date)::date
       ), 0)::int AS month_used,
       COALESCE(SUM(fetches) FILTER (
         WHERE day = (NOW() AT TIME ZONE 'utc')::date
       ), 0)::int AS day_used
     FROM places_photo_spend`
  );
  const row = r.rows[0] || {};
  const monthUsed = Number(row.month_used) || 0;
  const dayUsed = Number(row.day_used) || 0;
  return {
    monthUsed,
    dayUsed,
    monthRemaining: Math.max(0, PHOTO_FETCH_BUDGET_MONTH - monthUsed),
    dayRemaining: Math.max(0, PHOTO_FETCH_BURST_PER_DAY - dayUsed),
    // What the month has actually cost, with the free tier taken off the top
    // rather than assumed away.
    monthBillable: Math.max(0, monthUsed - PHOTO_FREE_FETCHES_PER_MONTH),
    monthUsd:
      (Math.max(0, monthUsed - PHOTO_FREE_FETCHES_PER_MONTH) * PHOTO_SKU.perThousand) / 1000,
    limits: {
      budgetUsdPerYear: PHOTO_BUDGET_USD_PER_YEAR,
      budgetUsdPerMonth: PHOTO_BUDGET_USD_PER_MONTH,
      fetchesPerMonth: PHOTO_FETCH_BUDGET_MONTH,
      freePerMonth: PHOTO_FREE_FETCHES_PER_MONTH,
      paidPerMonth: PHOTO_PAID_FETCHES_PER_MONTH,
      burstPerDay: PHOTO_FETCH_BURST_PER_DAY,
    },
    // The opposite of the caveat utils/placesBudget.js has to print: this one is
    // in Postgres, so it survives deploys and is shared across instances.
    inMemory: false,
  };
}

module.exports = {
  PHOTO_BUDGET_USD_PER_YEAR,
  PHOTO_BUDGET_USD_PER_MONTH,
  PHOTO_FREE_FETCHES_PER_MONTH,
  PHOTO_PAID_FETCHES_PER_MONTH,
  PHOTO_FETCH_BUDGET_MONTH,
  PHOTO_FETCH_BURST_PER_DAY,
  PHOTO_DAY_BURST_MULTIPLE,
  PHOTO_CACHE_TTL_MS,
  photoCacheKey,
  readStoredPhoto,
  writeStoredPhoto,
  prunePhotoStore,
  chargePhotoFetch,
  refundPhotoFetch,
  photoSpendStatus,
  __test: { CHARGE_SQL, REFUND_SQL },
};
