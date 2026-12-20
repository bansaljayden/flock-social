// The reading cache, the negative cache, the in-flight map and the upstream spend
// counters all live in this process's heap.

const { upstreamSignal } = require('../utils/upstream');

const weatherCache = new Map();
const CACHE_TTL = 30 * 60 * 1000; // 30 minutes

// BUCKETING FIRST, AND WHY IT IS NOT ENOUGH ON ITS OWN. getCacheKey buckets to
// two decimals (~1.1 km), the same grid routes/publicCrowd.js and the crowd
// batch route snap to before they key anything. That is the right first move
// and it is now single-sourced (bucketCoord, below) so the key and the
// coordinate actually SENT upstream can never drift apart. But 2dp still
// leaves ~6.5e8 buckets, which is unbounded for every practical purpose, so
// bucketing alone does not make this cache a control. Coarsening further would
// buy key space with accuracy the ML feature vector is trained on — the
// training data was collected through this same 2dp function — so the answer
// is not a coarser key. The answer is a cache that a day's worth of paid calls
// cannot flush.
//
// Every cache write in this file, including the negative ones, happens strictly
// AFTER allowWeatherFetch() charged a unit — nothing writes on a cache hit and
// nothing writes on a refusal. So the number of entries this map can be made to
// take in one UTC day is exactly the number of units in the daily ceiling, and
// keeping the cache larger than that ceiling means A WHOLE DAY OF SPENDING
// CANNOT EVICT A SINGLE ENTRY THAT HAS NOT ALREADY EXPIRED. The eviction path
// below still exists, and still evicts oldest-first, but it is now only
// reachable across a UTC day boundary rather than by the third request of the
// morning. Same shape as EVENT_USER_DAILY(400) < EVENT_CACHE_MAX(500) in
// services/mlPredictor.js and VISION_USER_DAILY < VISION_GLOBAL_DAILY in
// utils/visionBudget.js, and pinned by a test the same way: if WX_DAILY is ever
// raised (see the free-tier note above), this number moves with it.
const MAX_CACHE_ENTRIES = 1000;

// A failure is remembered for sixty seconds.
const WX_NEGATIVE_TTL = 60 * 1000;

let warnedOnce = false;

// The ONE place a caller's coordinate becomes a bucket. It was three places —
// getCacheKey and the two request URLs each ran their own `toFixed(2)` — and
// three copies of a rounding rule is how a key stops describing the thing
// stored under it. Bucket once, then use the bucketed value for BOTH the key
// and the upstream request, so two callers who share a cache key provably
// asked OpenWeatherMap the same question. Two decimals is ~1.1 km, the same
// grid routes/publicCrowd.js and the crowd batch route snap to.
function bucketCoord(v) {
  return Number(v).toFixed(2);
}

function getCacheKey(lat, lon) {
  return `${bucketCoord(lat)},${bucketCoord(lon)}`;
}

// A coordinate that cannot be a coordinate must never reach the vendor.
function validCoords(lat, lon) {
  // "I have no coordinate" must not coerce into one.
  const ok = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== ''));
  if (!ok(lat) || !ok(lon)) return false;
  const a = Number(lat);
  const b = Number(lon);
  return Number.isFinite(a) && Number.isFinite(b) && a >= -90 && a <= 90 && b >= -180 && b <= 180;
}

// Returns the cache entry (which may be a remembered failure) or null for a genuine miss.
function getEntry(key) {
  const entry = weatherCache.get(key);
  if (!entry) return null;
  const ttl = entry.failed ? WX_NEGATIVE_TTL : CACHE_TTL;
  if (Date.now() - entry.ts < ttl) return entry;
  weatherCache.delete(key);
  return null;
}

function setCache(key, data, failed = false) {
  // Delete first so a refreshed key moves to the end of the Map's insertion order.
  weatherCache.delete(key);
  weatherCache.set(key, { data, ts: Date.now(), failed });
  if (weatherCache.size > MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of weatherCache) {
      if (now - v.ts > (v.failed ? WX_NEGATIVE_TTL : CACHE_TTL)) weatherCache.delete(k);
    }
    // Fresh-but-oversized: evict oldest so coordinate spam can't grow it
    while (weatherCache.size > MAX_CACHE_ENTRIES) weatherCache.delete(weatherCache.keys().next().value);
  }
}

// The general limiter (300 req / 15 min) is far above WX_DAILY, so it does not help.
const WX_DAILY = 950;
const WX_PER_MINUTE = 55;
const WX_PER_USER_HOURLY = 40; // only applied when a userId is supplied

// routes/publicCrowd.js (the marketing demo) and routes/badge.js (the
// embeddable SVG). Each keeps its own per-IP gate and its own daily request
// ceiling, and both of those ceilings are 600 (publicCrowd allowDemo's
// dayCount, and badge's BADGE_DAILY), so between them the doors with nobody
// behind them could ask for 1200 readings against a WX_DAILY of 950. That is
// the entire day, spent by callers nobody can identify, after which this
// function refuses every authenticated crowd score, advisor card and Monday
// digest until UTC midnight and each of them silently loses its weather factor
// rather than failing.
const WX_UNAUTH_DAILY = 650;

let wxDayKey = new Date().toISOString().slice(0, 10);
let wxDayCount = 0;
// The unauthenticated slice of wxDayCount.
let wxUnauthDayCount = 0;
let wxMinuteKey = 0;
let wxMinuteCount = 0;
let wxRefused = 0;
let lastRefusalLog = 0;
const wxUserHits = new Map(); // userId -> number[] of charge timestamps
const HOUR_MS = 60 * 60 * 1000;
const MAX_TRACKED_USERS = 20000;
const EVICT_TARGET = 18000;

// A refused fetch means a crowd score loses its weather factor.
function refuse(reason) {
  wxRefused++;
  const now = Date.now();
  if (now - lastRefusalLog > 60_000) {
    lastRefusalLog = now;
    console.warn(`[Weather] Upstream budget refused a fetch (${reason}); crowd scores are running without weather. Refused so far: ${wxRefused}`);
  }
  return false;
}

function allowWeatherFetch(userId, opts = {}) {
  const now = Date.now();
  const anonymous = !!(opts && opts.anonymous);

  const today = new Date().toISOString().slice(0, 10);
  if (today !== wxDayKey) { wxDayKey = today; wxDayCount = 0; wxUnauthDayCount = 0; wxRefused = 0; }
  if (wxDayCount >= WX_DAILY) return refuse('daily ceiling');
  // Checked BEFORE any counter moves, like every other ceiling here.
  if (anonymous && wxUnauthDayCount >= WX_UNAUTH_DAILY) return refuse('unauthenticated share');

  const minute = Math.floor(now / 60000);
  if (minute !== wxMinuteKey) { wxMinuteKey = minute; wxMinuteCount = 0; }
  if (wxMinuteCount >= WX_PER_MINUTE) return refuse('per-minute ceiling');

  // Per-user ceiling, only when the caller identified itself.
  let id = null;
  if (userId !== undefined && userId !== null) {
    const n = Number(userId);
    // Fail closed on a malformed id: a caller that tried to identify itself and
    // could not must not fall back to the unmetered lane.
    if (!Number.isInteger(n) || n <= 0) return refuse('unusable caller id');
    id = n;
    const hits = (wxUserHits.get(id) || []).filter((t) => now - t < HOUR_MS);
    if (hits.length >= WX_PER_USER_HOURLY) {
      wxUserHits.set(id, hits);
      return refuse('per-user hourly ceiling');
    }
    hits.push(now);
    wxUserHits.set(id, hits);
    // Never clear() the whole map to make room — that hands everyone tracked a fresh
    // allowance, including whoever pushed it over the edge.
    if (wxUserHits.size > MAX_TRACKED_USERS) {
      for (const [k, v] of wxUserHits) {
        const live = v.filter((t) => now - t < HOUR_MS);
        if (live.length === 0) wxUserHits.delete(k);
        else if (live.length !== v.length) wxUserHits.set(k, live);
      }
      const bySpend = [...wxUserHits.entries()].sort((a, b) => a[1].length - b[1].length);
      // Evict to a low-water mark, not to exactly the ceiling: stopping at the ceiling
      // makes every later call pay a full scan and sort of 20,000 entries.
      for (const [k] of bySpend) {
        if (wxUserHits.size <= EVICT_TARGET) break;
        wxUserHits.delete(k);
      }
    }
  }

  wxDayCount++;
  wxMinuteCount++;
  if (anonymous) wxUnauthDayCount++;
  return true;
}

// Callers that arrive while a fetch is in flight wait on the same promise.
const inFlight = new Map();

function coalesce(key, work) {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const p = work().finally(() => {
    // Only clear our own entry: a later fetch for the same key must not be
    // cancelled out by an earlier one finishing.
    if (inFlight.get(key) === p) inFlight.delete(key);
  });
  inFlight.set(key, p);
  return p;
}

/**
 * Returns null when unavailable — never a stale reading dressed up as current, and never
 * a fabricated default.
 */
async function getWeather(lat, lon, opts = {}) {
// `opts` is defaulted, and a DEFAULT ONLY APPLIES TO `undefined`.
  const o = opts || {};
  try {
    const apiKey = process.env.WEATHER_API_KEY;
    if (!apiKey) {
      if (!warnedOnce) {
        console.warn('[Weather] WEATHER_API_KEY not set — skipping weather data');
        warnedOnce = true;
      }
      return null;
    }

    if (!validCoords(lat, lon)) return null;

    const cacheKey = getCacheKey(lat, lon);
    const entry = getEntry(cacheKey);
    if (entry) return entry.failed ? null : entry.data;

    return await coalesce(cacheKey, async () => {
      // Re-read inside the coalesced body: a caller that queued behind a fetch
      // which has since populated the cache must not spend a second unit.
      const fresh = getEntry(cacheKey);
      if (fresh) return fresh.failed ? null : fresh.data;

      // Charged BEFORE the call, because an aborted request still bills at the
      // vendor. See utils/upstream.js.
      if (!allowWeatherFetch(o.userId, o)) return null; // weather is an enhancer, fail soft

      const url = `https://api.openweathermap.org/data/2.5/weather?lat=${bucketCoord(lat)}&lon=${bucketCoord(lon)}&appid=${apiKey}&units=imperial`;
      // The catch below already degrades to null.
      let response;
      try {
        response = await fetch(url, { signal: upstreamSignal('weather') });
      } catch (netErr) {
        // Timeout or unreachable. Remember it briefly so a sustained outage
        // does not re-charge the daily budget on every request.
        console.error('[Weather] Upstream unreachable:', netErr.message);
        setCache(cacheKey, null, true);
        return null;
      }

      if (!response.ok) {
        console.error(`[Weather] API returned ${response.status} for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      let data;
      try {
        data = await response.json();
      } catch (bodyErr) {
        // The deadline also covers the body stream, so a truncated or hung body
        // lands here rather than hanging the request.
        console.error('[Weather] Malformed response body:', bodyErr.message);
        setCache(cacheKey, null, true);
        return null;
      }

      // A 200 with an unusable shape is a failure, not a reading of 0°F.
      if (!data || typeof data.main?.temp !== 'number') {
        console.error(`[Weather] Unusable payload for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      const weatherMain = (data.weather && data.weather[0] && data.weather[0].main) || '';
      const result = Object.freeze({
        temp: data.main.temp,
        feelsLike: data.main.feels_like,
        humidity: data.main.humidity,
        windSpeed: data.wind?.speed ?? 0,
        conditions: (data.weather && data.weather[0] && data.weather[0].description) || '',
        // OWM condition code (e.g. 800 = clear) — the ML feature vector groups
        // on this; it was never passed through before (audit 2026-08-12)
        conditionId: (data.weather && data.weather[0] && data.weather[0].id) || null,
        isRaining: ['rain', 'drizzle', 'thunderstorm'].some(w => weatherMain.toLowerCase().includes(w)),
        fetchedAt: Date.now(),
      });

      setCache(cacheKey, result);
      return result;
    });
  } catch (err) {
    console.error('[Weather] Failed to fetch weather:', err.message);
    return null;
  }
}

async function getForecast(lat, lon, opts = {}) {
  const o = opts || {}; // see getWeather: an explicit null is not the default
  try {
    const apiKey = process.env.WEATHER_API_KEY;
    if (!apiKey) {
      if (!warnedOnce) {
        console.warn('[Weather] WEATHER_API_KEY not set — skipping weather data');
        warnedOnce = true;
      }
      return null;
    }

    if (!validCoords(lat, lon)) return null;

    const cacheKey = `forecast_${getCacheKey(lat, lon)}`;
    const entry = getEntry(cacheKey);
    if (entry) return entry.failed ? null : entry.data;

    return await coalesce(cacheKey, async () => {
      const fresh = getEntry(cacheKey);
      if (fresh) return fresh.failed ? null : fresh.data;

      if (!allowWeatherFetch(o.userId, o)) return null; // same budget as getWeather

      const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${bucketCoord(lat)}&lon=${bucketCoord(lon)}&appid=${apiKey}&units=imperial`;
      let response;
      try {
        response = await fetch(url, { signal: upstreamSignal('weather') }); // an earlier change
      } catch (netErr) {
        console.error('[Weather] Forecast upstream unreachable:', netErr.message);
        setCache(cacheKey, null, true);
        return null;
      }
      if (!response.ok) {
        console.error(`[Weather] Forecast API returned ${response.status} for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      let data;
      try {
        data = await response.json();
      } catch (bodyErr) {
        console.error('[Weather] Forecast malformed body:', bodyErr.message);
        setCache(cacheKey, null, true);
        return null;
      }

      // A 200 without a list is an upstream failure, not an empty forecast.
      if (!data || !Array.isArray(data.list)) {
        console.error(`[Weather] Forecast payload unusable for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      // Group by date, pick midday (12:00) or closest entry per day Days and hours in the
      // CITY's zone.
      const tzOffsetSec = Number.isFinite(data.city?.timezone) ? data.city.timezone : 0;
      const dailyMap = {};
      for (const entry2 of data.list) {
        let datePart;
        let hour;
        if (Number.isFinite(entry2?.dt)) {
          const local = new Date((entry2.dt + tzOffsetSec) * 1000);
          datePart = local.toISOString().slice(0, 10);
          hour = local.getUTCHours();
        } else {
          if (typeof entry2?.dt_txt !== 'string') continue;
          const [dp, timePart] = entry2.dt_txt.split(' ');
          if (!dp || !timePart) continue;
          datePart = dp;
          hour = parseInt(timePart.split(':')[0], 10);
        }
        if (!Number.isInteger(hour)) continue;
        if (!dailyMap[datePart] || Math.abs(hour - 12) < Math.abs(dailyMap[datePart].hour - 12)) {
          dailyMap[datePart] = {
            hour,
            date: datePart,
            temp: entry2.main?.temp ?? null,
            feelsLike: entry2.main?.feels_like ?? null,
            humidity: entry2.main?.humidity ?? null,
            windSpeed: entry2.wind?.speed ?? null,
            conditions: entry2.weather?.[0]?.description || '',
            icon: entry2.weather?.[0]?.icon || '',
          };
        }
      }

      const result = Object.freeze(
        Object.values(dailyMap).map(({ hour, ...rest }) => Object.freeze(rest))
      );
      setCache(cacheKey, result);
      return result;
    });
  } catch (err) {
    console.error('[Weather] Forecast error:', err.message);
    return null;
  }
}

/**
 * Hour-resolution forecast for the 24-hour crowd strip — the raw 3-hour OWM
 * list mapped to the SAME shape getWeather returns per reading, NOT the daily
 * summaries getForecast collapses it into. Built for services/mlPredictor.js
 * predictHourlyForecast, which used to score all 24 slots with ONE current
 * reading: 3 AM was scored with 3 PM's temperature, and "raining now" rained
 * on tonight's dinner slot (train/serve skew hunt, 2026-08-19 — worth 2-3
 * points on tail hours). Each entry carries `at` (epoch ms of the slot OWM
 * forecast is FOR) so the caller can pick the nearest entry per hour.
 */
async function getHourlyForecast(lat, lon, opts = {}) {
  const o = opts || {}; // see getWeather: an explicit null is not the default
  try {
    const apiKey = process.env.WEATHER_API_KEY;
    if (!apiKey) {
      if (!warnedOnce) {
        console.warn('[Weather] WEATHER_API_KEY not set — skipping weather data');
        warnedOnce = true;
      }
      return null;
    }

    if (!validCoords(lat, lon)) return null;

    // Its own key: getForecast stores the daily digest under forecast_*, and a
    // digest cannot be un-summarized back into hours.
    const cacheKey = `forecast_hourly_${getCacheKey(lat, lon)}`;
    const entry = getEntry(cacheKey);
    if (entry) return entry.failed ? null : entry.data;

    return await coalesce(cacheKey, async () => {
      const fresh = getEntry(cacheKey);
      if (fresh) return fresh.failed ? null : fresh.data;

      if (!allowWeatherFetch(o.userId, o)) return null; // same budget as getWeather

      const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${bucketCoord(lat)}&lon=${bucketCoord(lon)}&appid=${apiKey}&units=imperial`;
      let response;
      try {
        response = await fetch(url, { signal: upstreamSignal('weather') }); // an earlier change
      } catch (netErr) {
        console.error('[Weather] Hourly forecast upstream unreachable:', netErr.message);
        setCache(cacheKey, null, true);
        return null;
      }
      if (!response.ok) {
        console.error(`[Weather] Hourly forecast API returned ${response.status} for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      let data;
      try {
        data = await response.json();
      } catch (bodyErr) {
        console.error('[Weather] Hourly forecast malformed body:', bodyErr.message);
        setCache(cacheKey, null, true);
        return null;
      }

      // A 200 without a list is an upstream failure, not an empty forecast
      // (same reading getForecast settled on).
      if (!data || !Array.isArray(data.list)) {
        console.error(`[Weather] Hourly forecast payload unusable for ${cacheKey}`);
        setCache(cacheKey, null, true);
        return null;
      }

      const entries = [];
      for (const e of data.list) {
        // `dt` is the vendor's own epoch for the slot; an entry without one
        // cannot be matched to an hour and is an entry we cannot serve.
        const at = typeof e?.dt === 'number' && Number.isFinite(e.dt) ? e.dt * 1000 : null;
        if (at == null) continue;
        const weatherMain = (e.weather && e.weather[0] && e.weather[0].main) || '';
        entries.push(Object.freeze({
          at,
          temp: e.main?.temp ?? null,
          feelsLike: e.main?.feels_like ?? null,
          humidity: e.main?.humidity ?? null,
          windSpeed: e.wind?.speed ?? 0,
          conditions: (e.weather && e.weather[0] && e.weather[0].description) || '',
          // OWM condition code — the ML feature vector groups on this, exactly
          // as getWeather passes it for the current reading.
          conditionId: (e.weather && e.weather[0] && e.weather[0].id) || null,
          isRaining: ['rain', 'drizzle', 'thunderstorm'].some(w => weatherMain.toLowerCase().includes(w)),
        }));
      }

      const result = Object.freeze(entries);
      setCache(cacheKey, result);
      return result;
    });
  } catch (err) {
    console.error('[Weather] Hourly forecast error:', err.message);
    return null;
  }
}

// Diagnostics and tests. Production code must never reset a spending counter.
function weatherBudgetStatus() {
  return {
    day: wxDayKey,
    dailyUsed: wxDayCount,
    dailyRemaining: Math.max(0, WX_DAILY - wxDayCount),
    // What the doors with no account have left, against what the whole process
    // has left. Two different numbers on purpose; the gap is the reserve.
    unauthUsed: wxUnauthDayCount,
    unauthRemaining: Math.max(0, WX_UNAUTH_DAILY - wxUnauthDayCount),
    refusedToday: wxRefused,
    cacheEntries: weatherCache.size,
    inFlight: inFlight.size,
    limits: {
      daily: WX_DAILY, perMinute: WX_PER_MINUTE, perUserHourly: WX_PER_USER_HOURLY,
      unauthDaily: WX_UNAUTH_DAILY,
    },
    inMemory: true,
  };
}

function __resetWeatherState() {
  weatherCache.clear();
  inFlight.clear();
  wxUserHits.clear();
  wxDayKey = new Date().toISOString().slice(0, 10);
  wxDayCount = 0;
  wxUnauthDayCount = 0;
  wxMinuteKey = 0;
  wxMinuteCount = 0;
  wxRefused = 0;
  lastRefusalLog = 0;
  warnedOnce = false;
}

module.exports = { getWeather, getForecast, getHourlyForecast, weatherBudgetStatus, __resetWeatherState };

// Exported for __tests__/weatherCacheFlush.test.js, which pins the inequality
// WX_DAILY < MAX_CACHE_ENTRIES and the single-sourced 2dp bucketing. Reading
// them from here rather than retyping them is the point: a test that repeats a
// constant stops testing the code the moment somebody edits the code.
module.exports.__test = {
  WX_DAILY,
  WX_UNAUTH_DAILY,
  WX_PER_MINUTE,
  WX_PER_USER_HOURLY,
  MAX_CACHE_ENTRIES,
  CACHE_TTL,
  bucketCoord,
  getCacheKey,
  setCache,
  cacheSize: () => weatherCache.size,
  cacheHas: (key) => weatherCache.has(key),
};
