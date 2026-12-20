// Crowd forecasts from the trained model: features, calibration and the hourly strips.

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crowdEngine = require('./crowdEngine');
const weatherService = require('./weatherService');
// Same holiday/school-break calendar the training rows were stamped with —
// inference must use the identical definition or the feature is garbage.
const { isHoliday, isSchoolBreak } = require('../scripts/ml/config');
const { specialNightContext } = require('../scripts/ml/specialNights');
const { upstreamSignal } = require('../utils/upstream');
// The venue's IANA zone, when the venue shape carries one. See
// forecastSlots and venueInstant below for what it changes.
const {
  validTimeZone, instantForWallClock, serverWallDate, wallClockInstants, zoneHourSlots,
} = require('../utils/venueZone');
// When the hour's live readings are in, for the recent-deviation cache below.
const { readingsExpiry } = require('../utils/liveReadingsClock');
const labelQuarantine = require('./labelQuarantine');

const MODEL_DIR = path.join(__dirname, '..', 'scripts', 'ml', 'models');
const ONNX_PATH = path.join(MODEL_DIR, 'crowd_model.onnx');
// The same graph, gzipped, for a model too big for GitHub's 100 MB file limit.
// Read only when crowd_model.onnx is absent; see onnxSource below.
const ONNX_GZ_PATH = `${ONNX_PATH}.gz`;
const META_PATH = path.join(MODEL_DIR, 'model_metadata.json');

let pool = null;
try { pool = require('../config/database'); } catch (_) {}

let session = null;
let metadata = null;
let loadPromise = null;
let useML = false;

// Event cache: key = "lat,lng,YYYY-MM-DDTHH" (UTC) → { data, ts }
const eventCache = new Map();
// key -> in-flight Promise, so concurrent misses on one key make ONE call.
const eventInflight = new Map();
// The same for a strip's wide call. See prefetchEventRange.
const eventRangeInflight = new Map();
const EVENT_CACHE_TTL = 60 * 60 * 1000; // 1 hour
// How long a lookup that DID NOT SUCCEED is remembered.
const EVENT_NEGATIVE_TTL = 60 * 1000; // 1 minute
const EVENT_CACHE_MAX = 500;
// Cap the daily fan-out here, where every prediction path converges.
let eventDayKey = new Date().toISOString().slice(0, 10);
let eventDayCount = 0;
const EVENT_DAILY_BUDGET = 1500;
// The block below used to end by saying the unauthenticated marketing demo
// "keeps the old global-only behavior" because "the demo already has its own
// per-IP gate". That is the argument placesBudget's M5-1 section had already
// disproved on its own three doors, and the arithmetic here is worse than it
// was there. MEASURED against the real module: one predictBusyness is 1
// Ticketmaster call and one predictHourlyForecast(24) is 23 more, so ONE
// public venue card (routes/publicCrowd.js buildCard) is 24 calls. Sixty-three
// of them empties EVENT_DAILY_BUDGET, and routes/publicCrowd.js allowDemo will
// serve 600 requests a day. So the demo could spend the whole product's event
// allowance using a tenth of its own permitted traffic, from any number of
// addresses, and after that allowEventFetch answers false for EVERY caller
// until UTC midnight: the card, the vote list, the alternatives list, the
// owner dashboard and the advisor all quietly lose their event enrichment. A
// per-IP gate bounds one address; it does not reserve anything for anybody.
const EVENT_UNAUTH_DAILY = 900;
// The unauthenticated slice of eventDayCount, charged IN ADDITION to it.
let eventUnauthDayCount = 0;

// WHY 200/HOUR AND 400/DAY and not something tighter. A cold area costs a real
// session about twenty calls for a vote list, plus up to twenty-five for the
// first venue card in that area (the card scores now plus a 24-hour forecast,
// and each forecast hour is its own UTC hour slot in the cache key). Everything
// after that in the same ~1 km bucket and the same hour is free. 200 an hour is
// therefore roughly eight cold venue cards an hour, which is well past what
// browsing looks like, and 400 a day leaves 2x headroom on top. Exceeding it
// degrades gracefully: getNearbyEvents returns "no events", the prediction
// still ships, nothing errors.
const { createUserBudget } = require('../utils/probeBudget');
const EVENT_USER_HOURLY = 200;
const EVENT_USER_DAILY = 400;
const eventUserBudget = createUserBudget({
  name: 'crowd-events',
  hourly: EVENT_USER_HOURLY,
  daily: EVENT_USER_DAILY,
});

// WHY 1500/HOUR AND 5000/DAY, which are much larger numbers than anything else
// in this file. The unit here is one uncached DATABASE lookup, not one request
// and not one venue, and a single cold venue costs THREE of them. A batch of
// twenty venues in an area this process has never seen is therefore up to 60
// units, and a heavy hour of exploring genuinely new cities — say twenty such
// cold lists, which is already well past browsing — is 1,200. 1,500 leaves
// headroom on top of that and still cuts the walk from ~180,000 round trips an
// hour to 1,500, a ~120x reduction. These are cheap indexed lookups, not paid
// API calls, so the right ceiling is the one that a real session cannot reach
// rather than the tightest one that still works.
const { isPlaceIdShaped } = require('../utils/places');
const VENUE_LOOKUP_USER_HOURLY = 1500;
const VENUE_LOOKUP_USER_DAILY = 5000;
const venueLookupBudget = createUserBudget({
  name: 'crowd-venue-lookup',
  hourly: VENUE_LOOKUP_USER_HOURLY,
  daily: VENUE_LOOKUP_USER_DAILY,
});

// True when this caller may spend one uncached place-keyed Postgres lookup.
function allowVenueLookup(placeId, userId) {
  if (!isPlaceIdShaped(placeId)) return false;
  if (userId != null && !venueLookupBudget.allow(userId)) return false;
  return true;
}

// `userId` is optional; see WHO IS CHARGED above.
function allowEventFetch(userId, opts) {
  const anonymous = !!(opts && opts.anonymous);
  const today = new Date().toISOString().slice(0, 10);
  if (today !== eventDayKey) { eventDayKey = today; eventDayCount = 0; eventUnauthDayCount = 0; }
  if (eventDayCount >= EVENT_DAILY_BUDGET) return false;
  // Checked before either counter moves, so a refused call is charged nothing on either
  // leg.
  if (anonymous && eventUnauthDayCount >= EVENT_UNAUTH_DAILY) return false;
  if (userId != null && !eventUserBudget.allow(userId)) return false;
  eventDayCount++;
  if (anonymous) eventUnauthDayCount++;
  return true;
}

// HOW THAT SET GROWS. There are exactly two ways a venue acquires a baseline
// row. One is the BestTime collector, and the paragraph here used to say it was
// finished — key dead, zero rows since 2026-05-18. That was wrong, and wrong in
// the direction that stops work: the 403s were BestTime's abuse guard tripping
// on a 600/min pace against a 300/min limit, the account was never unpaid, and
// since the pacing fix the Railway BESTTIME service has been collecting on a
// cron (245 rows on 2026-09-03, provenance clean). The corpus is NOT frozen.
// The other is
// storeGoogleBaselines, which predictBusyness calls only when the venue it was
// handed carries `popular_times` -- and no route in this repo puts that field on
// a venue (routes/crowd.js says so at its batch whitelist, and the Places field
// masks in that file do not request it, because the Places API does not sell
// popular times). So baselineFromPopularTimes, storeGoogleBaselines and
// GOOGLE_BASELINE_REFRESH_DAYS are unreachable from every request path: the
// corpus grows only where the collector goes, and a venue outside the collected
// set takes the rule engine until collection reaches it.
//
// What was missing is the number to make it on: the split is invisible in the
// payload (a client sees one card either way), invisible in the logs (no line is
// written per prediction), and invisible in the database (nothing is stored).
//
// NOTE ON WHAT IT COUNTS. predictHourlyForecast calls predictBusyness once per
// hour of the strip, so `total` is scored VENUE-HOURS, not cards. A single card
// view of a cold venue contributes up to 24. That is the right denominator for
// "how often does the trained model answer", and the wrong one for "how many
// users saw an ML number", so do not read it as the second.
const predictionMethodCounts = Object.create(null);
let predictionCountsSince = Date.now();

function countPrediction(method) {
  const key = typeof method === 'string' && method ? method : 'unknown';
  predictionMethodCounts[key] = (predictionMethodCounts[key] || 0) + 1;
}

function uncountPrediction(method) {
  const key = typeof method === 'string' && method ? method : 'unknown';
  if (!(predictionMethodCounts[key] > 0)) return;
  predictionMethodCounts[key] -= 1;
  if (predictionMethodCounts[key] === 0) delete predictionMethodCounts[key];
}

const switchedCounts = { curveOffset: 0, nowcastByLag: { 1: 0, 2: 0, 3: 0, 4: 0 } };

function countSwitchedArithmetic(curveOffset, nowcast) {
  if (curveOffset) switchedCounts.curveOffset += 1;
  if (nowcast && switchedCounts.nowcastByLag[nowcast.bucket] !== undefined) {
    switchedCounts.nowcastByLag[nowcast.bucket] += 1;
  }
}

function countsAddedBy(answer) {
  return {
    method: answer ? answer.predictionMethod : undefined,
    curveOffset: Boolean(answer && answer.serveMode === 'curve_offset'),
    nowcast: (answer && answer.nowcast) || null,
  };
}

function uncountAnswer(added) {
  uncountPrediction(added.method);
  if (added.curveOffset && switchedCounts.curveOffset > 0) switchedCounts.curveOffset -= 1;
  const bucket = added.nowcast ? added.nowcast.bucket : null;
  if (switchedCounts.nowcastByLag[bucket] > 0) switchedCounts.nowcastByLag[bucket] -= 1;
}

function predictionCoverage() {
  const byMethod = { ...predictionMethodCounts };
  const total = Object.values(byMethod).reduce((a, b) => a + b, 0);
  const ml = byMethod.ml || 0;
  // Zero whenever that switch is off.
  const categoryCurve = byMethod[NO_CURVE_FALLBACK_METHOD] || 0;
  const fallback = noCurveFallbackState();
  return {
    since: predictionCountsSince,
    total,
    ml,
    categoryCurve,
    ruleEngine: total - ml - categoryCurve,
    modelShare: total > 0 ? ml / total : null,
    byMethod,
    modelVersion: (metadata && metadata.model_version) || null,
    modelLoaded: useML,
    // The switches as this process reads them now, and how many of the `ml`
    // answers above each one produced since the counters started.
    serveMode: serveMode(),
    nowcastEnabled: nowcastEnabled(),
    // CROWD_NO_CURVE_FALLBACK, by the gate's own rule (noCurveFallbackState):
    // noCurveFallback is true only while the table can actually be served.
    noCurveFallback: fallback.serving,
    noCurveFallbackSwitch: fallback.switchSet,
    noCurveFallbackOff: fallback.offReason,
    noCurveFallbackFittedOn: NO_CURVE_FALLBACK_FITTED_ON,
    curveOffsetAnswers: switchedCounts.curveOffset,
    nowcastAnswersByLag: { ...switchedCounts.nowcastByLag },
    inMemory: true,
  };
}

// Non-consuming read, for routes/admin.js's cost panel.
function eventBudgetStatus() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== eventDayKey) { eventDayKey = today; eventDayCount = 0; eventUnauthDayCount = 0; }
  return {
    day: eventDayKey,
    globalUsed: eventDayCount,
    globalRemaining: Math.max(0, EVENT_DAILY_BUDGET - eventDayCount),
    unauthUsed: eventUnauthDayCount,
    unauthRemaining: Math.max(0, EVENT_UNAUTH_DAILY - eventUnauthDayCount),
    cacheEntries: eventCache.size,
    limits: {
      globalDaily: EVENT_DAILY_BUDGET,
      unauthDaily: EVENT_UNAUTH_DAILY,
      perUserHourly: EVENT_USER_HOURLY,
      perUserDaily: EVENT_USER_DAILY,
    },
    inMemory: true,
  };
}
// The duplicate line was dead, not a double-eviction — the second `if` re-reads map.size,
// which the first delete has already put below the ceiling, so it never fires.
function cacheEvents(key, data) {
  boundedSet(eventCache, key, { data, ts: Date.now() }, EVENT_CACHE_MAX);
}

// Baseline cache: key = "placeId_dow_hour" → baseline value
const baselineCache = new Map();
const BASELINE_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours (static data)

// Five minutes, not 24 hours, unlike the baseline cache above.
const deviationCache = new Map();
const DEVIATION_CACHE_TTL = 5 * 60 * 1000;

// HALF, and the half is measured rather than cautious.
const DEVIATION_WEIGHT = 0.5;

// One reading is an anecdote. Two is the smallest number from which a median
// means anything, and it is where the measured depth table starts gaining.
const DEVIATION_MIN_READINGS = 2;

// The limit applies to that offset only, not to the strict one.
const DEVIATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// A guard added here, not part of what the research measured, and SIZED AGAINST THE REAL
// DISTRIBUTION after the first build rather than guessed.
const DEVIATION_CLAMP = 50;

/** The venue's recent deviation, or null when there is nothing usable. */
async function getRecentDeviation(placeId) {
  const entry = await recentDeviationEntry(placeId);
  return entry ? entry.data : null;
}

// The statement the offset has always been read with.
const RECENT_DEVIATION_SQL = `SELECT offset_pct, n_readings, updated_at
         FROM ml_venue_recent_deviation
        WHERE google_place_id = $1`;
// Still one indexed read on the primary key, cached with the offset, so the switches add
// no query.
const RECENT_DEVIATION_SWITCHED_SQL = `SELECT offset_pct, n_readings, updated_at, recent_readings, offset_readings
         FROM ml_venue_recent_deviation
        WHERE google_place_id = $1`;

// Whether either switch is on, which is when the row is read with its readings and a
// number's offset is the strict one.
function switchedArithmeticOn() {
  return serveMode() !== 'model' || nowcastEnabled();
}

// The cached row: `data` is the offset exactly as getRecentDeviation has always returned
// it.
async function recentDeviationEntry(placeId) {
  if (!pool || !placeId) return null;

  // With a switch on, or for an artifact that takes the live features as inputs
  // (artifactReadsLiveFeatures).
  const withReadings = switchedArithmeticOn() || artifactReadsLiveFeatures();
  const cached = deviationCache.get(placeId);
  // An entry read with both switches off carries no readings, so with one on
  // that entry is a miss rather than an answer of "no readings".
  if (cached && Date.now() < readingsExpiry(cached.ts, DEVIATION_CACHE_TTL)
    && (!withReadings || cached.offsetReadings !== undefined)) return cached;

  // The entry's age is counted from when the row was asked for, so a read
  // sent at :02:59 and answered after :03 still ends at :03.
  const askedAt = Date.now();
  try {
    const { rows } = await pool.query(
      withReadings ? RECENT_DEVIATION_SWITCHED_SQL : RECENT_DEVIATION_SQL,
      [placeId]
    );
    const row = rows[0];
    let data = null;
    // The cost is a clean median refused until 28 days after a window closes (about 25
    // December for the November one), answered with no offset.
    const offsetParsed = withReadings ? parseOffsetReadings(row ? row.offset_readings : null) : undefined;
    const builtAt = row && row.updated_at ? new Date(row.updated_at).getTime() : NaN;
    const singleOffsetQuarantined = labelQuarantine.overlapsQuarantine(builtAt - OFFSET_WINDOW_HOURS * 3600000, builtAt)
      || (Array.isArray(offsetParsed) && labelQuarantine.withoutQuarantinedSlots(offsetParsed).length !== offsetParsed.length);
    if (row
      && Number.isFinite(Number(row.offset_pct))
      && Number(row.n_readings) >= DEVIATION_MIN_READINGS
      && row.updated_at
      && Date.now() - builtAt < DEVIATION_MAX_AGE_MS
      && !singleOffsetQuarantined) {
      const raw = Number(row.offset_pct);
      data = {
        offset: Math.max(-DEVIATION_CLAMP, Math.min(DEVIATION_CLAMP, raw)),
        clamped: Math.abs(raw) > DEVIATION_CLAMP,
        readings: Number(row.n_readings),
      };
    }
    const entry = { data, ts: askedAt };
    if (withReadings) {
      entry.readings = labelQuarantine.withoutQuarantinedSlots(parseRecentReadings(row ? row.recent_readings : null));
      entry.offsetReadings = labelQuarantine.withoutQuarantinedSlots(offsetParsed);
      // `fresh` means the row was read. Its readings carry their own 28-day
      // window (trailingOffsetBefore), so the row's age is not a second gate.
      entry.fresh = Boolean(row);
    }
    boundedSet(deviationCache, placeId, entry);
    return entry;
  } catch (err) {
    // A missing table is the expected state before migration 070 has run
    // anywhere, and it must not be an error condition.
    console.error('[MLPredictor] Recent-deviation lookup failed:', err.message);
    const entry = { data: null, ts: askedAt };
    if (withReadings) {
      entry.readings = null;
      entry.offsetReadings = null;
      entry.fresh = false;
    }
    boundedSet(deviationCache, placeId, entry);
    return entry;
  }
}

// Newest first, as the builder writes it; sorted again anyway, so the pick below never
// depends on the writer's ordering.
function parseRecentReadings(raw) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const value = storedNumber(e.v);
    const hour = storedNumber(e.h);
    const day = slotDayNumber(e.d);
    if (value === null || value < 0 || value > 100) continue;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || day === null) continue;
    out.push({
      value,
      date: e.d,
      hour,
      slot: day * 24 + hour,
      observedAt: typeof e.at === 'string' ? e.at : null,
    });
  }
  out.sort((a, b) => b.slot - a.slot);
  return out;
}

// A number field of a stored reading, or null when it is not one.
const STORED_NUMERAL = /^\s*-?\d+(\.\d+)?\s*$/;
function storedNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && STORED_NUMERAL.test(raw)) return Number(raw);
  return null;
}

// Days since the epoch for a 'YYYY-MM-DD' venue-local date, or null.
function slotDayNumber(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo, d);
  if (!Number.isFinite(ms)) return null;
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo || back.getUTCDate() !== d) return null;
  return Math.round(ms / 86400000);
}

// offset_pct is the median over the venue's newest readings as of the builder's last run,
// and the builder runs right after each hourly sweep.
const OFFSET_WINDOW_HOURS = 28 * 24;
const OFFSET_MAX_READINGS = 20;
const OFFSET_READINGS_SLACK = 4;
const OFFSET_READINGS_KEPT = OFFSET_MAX_READINGS + OFFSET_READINGS_SLACK;

// Newest slot first; entries in one slot keep the writer's order, so the take below is
// the same on every read.
function parseOffsetReadings(raw) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const dev = storedNumber(e.dev);
    const hour = storedNumber(e.h);
    const day = slotDayNumber(e.d);
    if (dev === null || dev < -100 || dev > 100) continue;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || day === null) continue;
    out.push({ dev, slot: day * 24 + hour });
  }
  // Stable, so equal slots keep their stored order.
  out.sort((a, b) => b.slot - a.slot);
  return out;
}

// percentile_cont(0.5), the builder's median: the middle value, or the mean of
// the two middle values.
function medianOf(values) {
  const a = values.slice().sort((x, y) => x - y);
  const n = a.length;
  if (n === 0) return null;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

function trailingOffsetBefore(list, targetSlot) {
  if (!Array.isArray(list) || !Number.isInteger(targetSlot)) return null;
  const devs = [];
  for (const r of list) {
    if (devs.length >= OFFSET_MAX_READINGS) break;
    if (!r || !Number.isInteger(r.slot) || r.slot >= targetSlot) continue;
    if (r.slot < targetSlot - OFFSET_WINDOW_HOURS) break;
    devs.push(r.dev);
  }
  if (devs.length < DEVIATION_MIN_READINGS) return null;
  const raw = medianOf(devs);
  return {
    offset: Math.max(-DEVIATION_CLAMP, Math.min(DEVIATION_CLAMP, raw)),
    clamped: Math.abs(raw) > DEVIATION_CLAMP,
    readings: devs.length,
  };
}

// User feedback cache: key = venue_place_id → { data, ts }
const feedbackCache = new Map();
const FEEDBACK_CACHE_TTL = 60 * 60 * 1000; // 1 hour

// DELETE THE KEY FIRST. Map.set on an existing key keeps its ORIGINAL
// position in the insertion order, so an oldest-first policy over a map that is
// refreshed in place evicts the entries that get re-read the most — exactly
// backwards, and exactly the bug services/weatherService.js setCache already
// documents finding in itself. It costs money in this file too: an evicted
// baseline or neighbour entry is another database round trip, and an evicted
// event entry is another paid Ticketmaster call.
const PREDICTOR_CACHE_MAX = 2000;
function boundedSet(map, key, value, max = PREDICTOR_CACHE_MAX) {
  map.delete(key);
  while (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, value);
}



// Missing gate now FAILS closed: the rule engine serves and the refusal is logged at
// error level.
function evaluateShipGate(meta) {
  const gate = meta && meta.ship_gate;
  if (!gate || typeof gate !== 'object') {
    // No verdict means nothing has verified this artifact. Do not promote it.
    return { promote: false, reason: 'no valid ship_gate in metadata — the artifact is unverified' };
  }
  // The gate cannot catch it.
  const gatedThrough = gate.score_qmap_fitted_on;
  const artifactVersion = meta.model_version || '';
  if (gatedThrough && gatedThrough !== artifactVersion) {
    return {
      promote: false,
      reason: `ship gate scored this artifact through the score quantile map fitted on `
        + `${gatedThrough}, but the artifact is ${artifactVersion || '(unversioned)'}. `
        + `The serving path applies that map only to ${QMAP_FITTED_ON}, so the gate `
        + `measured arithmetic this server will not perform. Re-run the gate with `
        + `CROWD_QMAP_ENABLED=false, or refit the map on this artifact.`,
    };
  }

  if (gate.overall_pass === true) {
    const basis = gate.gate_basis || 'unspecified';
    const detail = gate.realtime_mae_improvement != null
      ? ` (realtime MAE Δ=${gate.realtime_mae_improvement}, R² Δ=${gate.realtime_r2_improvement})`
      : '';
    return { promote: true, reason: `ship gate PASS on ${basis}${detail}` };
  }
  return {
    promote: false,
    reason: `ship gate FAIL (verdict=${gate.verdict || 'unknown'}, basis=${gate.gate_basis || 'unspecified'}) — ${gate.criteria || 'no criteria recorded'}`,
  };
}

// Two failure shapes. If the widths differ, onnxruntime throws on EVERY
// prediction: the catch in predictBusyness swallows it into
// 'rule_engine_fallback' and the product runs on the rule engine indefinitely
// while the logs fill with one identical line per request — a total outage of
// the ML path that looks like the ML path working. If the widths happen to
// match but the ORDER does not, nothing throws at all and every number served
// is confidently wrong; the order itself is unrecoverable from the graph, but
// __tests__/mlPipeline.test.js pins feature_names against the sorted order
// prepare_features.py emits, which is the half that can be checked.
function verifyModelShape(session_, meta) {
  const problems = [];
  const names = (meta && meta.feature_names) || null;
  if (!Array.isArray(names) || names.length === 0) {
    problems.push('metadata carries no feature_names — nothing says what the model\'s columns mean');
    return problems;
  }
  if (meta.feature_count != null && meta.feature_count !== names.length) {
    problems.push(`metadata.feature_count=${meta.feature_count} but feature_names lists ${names.length} — the metadata has been hand-edited`);
  }
  const inputName = meta.onnx_input_name || 'input';
  const inputNames = (session_ && session_.inputNames) || [];
  if (inputNames.length > 0 && !inputNames.includes(inputName)) {
    problems.push(`metadata.onnx_input_name="${inputName}" is not an input of the graph (has: ${inputNames.join(', ')}) — every run() would throw`);
  }
  // inputMetadata is available from onnxruntime-node 1.20 onward; treat its
  // absence as "cannot check", never as "checked and fine".
  const md = ((session_ && session_.inputMetadata) || []).find((m) => m && m.name === inputName);
  const shape = md && Array.isArray(md.shape) ? md.shape : null;
  const width = shape ? shape[shape.length - 1] : null;
  if (typeof width === 'number' && width !== names.length) {
    problems.push(`the ONNX graph takes ${width} features but metadata.feature_names lists ${names.length} — the .onnx and the .json are from different training runs`);
  }
  // feature_types is a fourth copy of the same width and drifts the same way.
  if (Array.isArray(meta.feature_types) && meta.feature_types.length !== names.length) {
    problems.push(`metadata.feature_types has ${meta.feature_types.length} entries but feature_names has ${names.length}`);
  }
  // predictBusyness reads session.outputNames[0] and then .data[0], i.e. it assumes a
  // single-value regression head.
  const outNames = (session_ && session_.outputNames) || [];
  if (outNames.length > 1) {
    problems.push(`the graph has ${outNames.length} outputs (${outNames.join(', ')}) — this code reads outputNames[0].data[0] and only a single-value regression head is safe to read that way`);
  }
  const outMd = ((session_ && session_.outputMetadata) || []).find((m) => m && m.name === outNames[0]);
  const outShape = outMd && Array.isArray(outMd.shape) ? outMd.shape : null;
  const outWidth = outShape && outShape.length > 1 ? outShape[outShape.length - 1] : null;
  if (typeof outWidth === 'number' && outWidth !== 1) {
    problems.push(`the graph's first output is ${outWidth} wide, not a single value`);
  }
  // THIS IS NO LONGER THE NUMBER USERS SEE, and the distinction matters to
  // anyone editing either check. predictBusyness used to publish this figure
  // verbatim as the card's `confidence`; it is the BLENDED population, ~80% of
  // which is weekly rows whose label equals the baseline by construction, and
  // readServedAccuracy below explains why the served slice replaced it. What this
  // check still is: an artifact-completeness check. An export that cannot state
  // its own headline accuracy is an incomplete export, whatever population that
  // headline covers, and export_model.py guarantees the key
  // (__tests__/mlExportContracts.test.js pins that guarantee against this
  // function, and __tests__/predictorCorrectness.test.js pins the rejection of
  // every malformed shape). The honesty of what gets PUBLISHED is enforced
  // separately, at load, by the readServedAccuracy gate in loadModel — deliberately
  // not folded in here, because this function's contract is coherence between
  // the .onnx and the .json, not what the payload may claim.
  const within15 = meta.training_metrics && meta.training_metrics.within_15;
  if (!(typeof within15 === 'number' && Number.isFinite(within15) && within15 > 0 && within15 <= 100)) {
    problems.push('metadata.training_metrics.within_15 is missing or unusable — an export that cannot state its own headline accuracy is incomplete (the number published to users is training_metrics_by_population.realtime_served.within_15 when the artifact carries it; see readServedAccuracy)');
  }
  return problems;
}

// A delta model's correct answer on such a row is zero, and it gets it free.
function readServedAccuracy(meta) {
  const byPop = meta && meta.training_metrics_by_population;
  // Absent: an artifact from a trainer that did not report per-population
  // metrics. Nothing is wrong with it; it simply cannot state this number.
  if (byPop === undefined || byPop === null) {
    return { status: 'unmeasured', reason: 'metadata carries no training_metrics_by_population' };
  }
  if (typeof byPop !== 'object' || Array.isArray(byPop)) {
    return { status: 'malformed', reason: 'training_metrics_by_population is not an object' };
  }

  const served = byPop.realtime_served;
  if (served === undefined || served === null) {
    return { status: 'unmeasured', reason: 'training_metrics_by_population carries no realtime_served slice' };
  }
  // Present but not a metrics block: a broken write, not an old artifact.
  if (typeof served !== 'object' || Array.isArray(served)) {
    return { status: 'malformed', reason: 'training_metrics_by_population.realtime_served is not an object' };
  }

  const percent = served.within_15;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
    return {
      status: 'malformed',
      reason: `realtime_served.within_15 is ${JSON.stringify(percent)}, which is not a percentage`,
    };
  }

  // A percentage measured over no rows is not a measurement.
  let rows = null;
  if (served.rows != null) {
    const n = Number(served.rows);
    if (!Number.isInteger(n) || n <= 0) {
      return {
        status: 'malformed',
        reason: `realtime_served.rows is ${JSON.stringify(served.rows)}, so the percentage above it was measured over nothing`,
      };
    }
    rows = n;
  }

  return { status: 'measured', percent, metric: 'within_15', population: 'realtime_served', rows };
}

// 3.0.0-starling (2026-11-28): 2.8.0's recipe trained on real readings only
// (72,949 through 2026-09-28, none generated) with the objective
// reg:absoluteerror. On the same 9,893 Miami readings, served the same way
// with no reading input: within 15 points 38.1% (95% date-block interval
// 37.0 to 39.2), within 10 points 27.6%, mean absolute error 25.7; against
// 2.8.0 on the same rows, within 10 +1.29 points (0.79 to 1.77) and mean
// error -0.05 (-0.14 to 0.04). Its gate record (model_metadata.json
// ship_gate.real_readings) carries the whole comparison. Its own figures are
// not what it publishes: the served slice, 53.5% within 15 over its training
// readings with each city held out in turn, and the blended 98.1% over all
// rows, most of them weekly snapshots whose label is the curve itself.
const REAL_READINGS_MEASURED = Object.freeze({
  '2.8.0-starling': Object.freeze({
    within15: 37.4,
    rows: 9893,
    population: 'live readings 2026-09-05..10-12 in Miami, a city this model never trained on (591 venues, 38 dates, read at 11:00 and 19:00, at hours with a curve), each number as served with no reading input, the state since the label quarantine',
  }),
  '3.0.0-starling': Object.freeze({
    within15: 38.1,
    rows: 9893,
    population: 'live readings 2026-09-05..10-12 in Miami, a city this model never trained on (591 venues, 38 dates, read at 11:00 and 19:00, at hours with a curve), each number as served with no reading input, the state since the label quarantine',
  }),
});

// Never turns a malformed slice into a figure: that artifact is refused at load, and
// under the override predictBusyness refuses to publish for it.
function artifactFigure(accuracy, version) {
  if (!accuracy || accuracy.status === 'malformed') return accuracy;
  if (typeof version !== 'string' || !Object.prototype.hasOwnProperty.call(REAL_READINGS_MEASURED, version)) {
    return accuracy;
  }
  const m = REAL_READINGS_MEASURED[version];
  return { status: 'measured', percent: m.within15, metric: 'within_15_real_readings', population: m.population, rows: m.rows };
}

// AND THE PROMISE MUST NEVER REJECT. Found re-auditing this fix: memoising a
// promise converts a ONE-TIME failure into a PERMANENT one. `await init()` sits
// OUTSIDE the try/catch in both predictBusyness and predictHourlyForecast, so a
// stored rejection would reject every prediction for the life of the process —
// routes/crowd.js turns that into a 500 and the card renders nothing, where the
// old code merely degraded to the rule engine once. loadModel's own try/catch
// does not cover the fs.existsSync calls that precede it, so this is reachable
// (an unreadable model volume), not theoretical.
//
// STICKY BY DESIGN: the settled promise is kept for the life of the process,
// so a failed load (missing files, gate refusal, corrupt artifact) is decided
// ONCE and every later prediction takes the rule engine without re-reading
// disk or re-attempting InferenceSession.create per request — the alternative
// is a load-retry storm on the hottest path in the API. Fixing the artifact
// on disk therefore requires a process restart, which is how an artifact gets
// fixed anyway (a deploy). Pinned in __tests__/mlPredictorHarness.test.js.
function init() {
  if (!loadPromise) {
    loadPromise = loadModel().catch((err) => {
      console.warn('[MLPredictor] Model load threw, serving rule engine:', err.message);
      session = null;
      twoHead = null;
      metadata = null;
      useML = false;
      return false;
    });
  }
  return loadPromise;
}

async function loadModel() {
  // A two-head artifact (see loadTwoHead) is model_metadata.json plus profile.onnx and
  // deviation.onnx; there is no crowd_model.onnx for it to be missing.
  if (!metadataDeclaresTwoHead() && (!(fs.existsSync(ONNX_PATH) || fs.existsSync(ONNX_GZ_PATH)) || !fs.existsSync(META_PATH))) {
    console.log('[MLPredictor] Model files not found — using rule engine');
    return false;
  }

  try {
    const ort = require('onnxruntime-node');
    const candidate = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    const version = candidate.model_version || '?';
    const gate = evaluateShipGate(candidate);
    const overridden = !gate.promote && process.env.ML_SHIP_GATE_OVERRIDE === 'true';

    if (!gate.promote && !overridden) {
      console.error(`[MLPredictor] REFUSING to promote model v${version}: ${gate.reason}. Serving rule engine instead. Set ML_SHIP_GATE_OVERRIDE=true to force promotion.`);
      return false;
    }
    if (overridden) {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting model v${version} despite: ${gate.reason}`);
    }

    metadata = candidate;

    // Everything below it is the single-head path, unchanged.
    if (candidate.label_type === 'two_head') {
      return loadTwoHead(ort, candidate, version, gate, overridden);
    }

    // Any trained feature that this file cannot compute would be silently zero-filled on
    // EVERY prediction — confidently wrong numbers with no error anywhere.
    const missing = missingFeatureNames(candidate);
    if (missing.length > 0 && process.env.ML_SHIP_GATE_OVERRIDE !== 'true') {
      console.error(`[MLPredictor] REFUSING to promote model v${version}: ${missing.length} trained feature(s) have no inference-side implementation and would be silently zero-filled: ${missing.join(', ')}. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
    if (missing.length > 0) {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting despite ${missing.length} missing feature(s): ${missing.join(', ')}`);
    }

    // This one refuses GARBAGE only: a served slice that exists and cannot be read is a
    // broken write, and a broken artifact is refused here exactly like a broken graph.
    const served = readServedAccuracy(candidate);
    if (served.status === 'malformed' && process.env.ML_SHIP_GATE_OVERRIDE !== 'true') {
      console.error(`[MLPredictor] REFUSING to promote model v${version}: ${served.reason}. That field is the accuracy published to users; a malformed one is a broken export, not an old artifact. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
    if (served.status === 'malformed') {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting v${version} despite a malformed served-accuracy slice (${served.reason}); predictions will fall back per request rather than publish it.`);
    }

    const loaded = await ort.InferenceSession.create(onnxSource());

    // See verifyModelShape — a mismatch is either an ML outage disguised as a working
    // product or a silently wrong vector, so it fails closed like the two gates above.
    const shapeProblems = verifyModelShape(loaded, metadata);
    if (shapeProblems.length > 0 && process.env.ML_SHIP_GATE_OVERRIDE !== 'true') {
      console.error(`[MLPredictor] REFUSING to promote model v${version}: the ONNX artifact and its metadata disagree — ${shapeProblems.join('; ')}. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
    if (shapeProblems.length > 0) {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting despite artifact/metadata drift: ${shapeProblems.join('; ')}`);
    }

    session = loaded;
    useML = true;
    console.log(`[MLPredictor] Loaded ONNX model v${version} (${metadata.best_model || '?'}, ${metadata.feature_count || '?'} features) — ${overridden ? 'gate overridden' : gate.reason}`);
    // BOTH NUMBERS, ONCE, WHERE AN OPERATOR CAN SEE THEM. The training report,
    // the retrain runbook and every earlier version of this file quote the
    // blended figure, so an operator who reads the logs and then reads a card
    // would otherwise have no way to know why they disagree. This line says
    // which one is published and why the other is not.
    logServedAccuracy(version, served);
    return true;
  } catch (err) {
    console.warn('[MLPredictor] Failed to load model:', err.message);
    return false;
  }
}

// Without it, crowd_model.onnx.gz is read and gunzipped in memory and the bytes
// are handed over instead (onnxruntime-node takes a Uint8Array, and a Buffer is
// one): a 2,000-tree model is over GitHub's 100 MB per-file limit as a plain
// .onnx and about 18 MB gzipped. gunzip checks the trailer's CRC-32 and length,
// so a truncated or corrupt .gz throws here, inside loadModel's try, and the
// load is refused with the reason in the log like any other broken artifact.
function onnxSource() {
  if (fs.existsSync(ONNX_PATH)) return ONNX_PATH;
  const name = path.basename(ONNX_GZ_PATH);
  let bytes;
  try {
    bytes = zlib.gunzipSync(fs.readFileSync(ONNX_GZ_PATH));
  } catch (err) {
    throw new Error(`${name} could not be decompressed (${err.message}); the artifact is corrupt or truncated`);
  }
  console.log(`[MLPredictor] ${path.basename(ONNX_PATH)} is absent; read ${name} and decompressed it in memory (${bytes.length} bytes)`);
  return bytes;
}

function logServedAccuracy(version, served) {
  const published = artifactFigure(served, version);
  if (published.status === 'measured') {
    // Why the artifact's own slice is not published depends on the artifact:
    // 2.8.0-starling's rows are mostly readings the provider generated;
    // 3.0.0-starling's are real but are its own training readings, each city
    // held out in turn, not the out-of-sample Miami readings the table names.
    const whyNot = version === '3.0.0-starling'
      ? 'those are its own training readings scored with each city held out in turn, and what is published is its figure on real readings in a city it never trained on'
      : 'most of those rows are readings the data provider generated from its own weekly forecast, not measurements';
    const own = published !== served && served.status === 'measured'
      ? ` The artifact's own ${served.metric} on ${served.population} (${served.percent}%) is NOT published: ${whyNot} (REAL_READINGS_MEASURED).`
      : '';
    console.log(`[MLPredictor] confidence published = ${published.percent}% (${published.metric} on ${published.population}${published.rows ? `, ${published.rows} rows` : ''}).${own} The blended training_metrics figure ${metadata.training_metrics?.within_15}% is NOT published: most of those rows are weekly anchors whose label equals the baseline by construction.`);
  } else {
    console.warn(`[MLPredictor] v${version} reports no usable served-population accuracy (${served.reason}). The model still serves, including its per-venue baselines. No accuracy figure will be published: \`confidence\` carries crowdEngine's input-completeness ladder and confidenceMeasurement.status says 'unmeasured'. Re-export from a training run that writes training_metrics_by_population to publish a real one.`);
  }
}

// Two-head artifacts (metadata.label_type === 'two_head').
const TWO_HEAD_PROFILE_FEATURE = 'profile_pred';
const TWO_HEAD_NAMES = ['profile', 'deviation'];
let twoHead = null;

function metadataDeclaresTwoHead() {
  if (!fs.existsSync(META_PATH)) return false;
  try {
    return JSON.parse(fs.readFileSync(META_PATH, 'utf8')).label_type === 'two_head';
  } catch {
    return false;
  }
}

// Returns { file, path, featureNames, inputName, shapeMeta } or throws with the reason,
// which loadTwoHead turns into a refusal to promote.
function twoHeadHeadSpec(meta, name) {
  const block = meta.two_head && meta.two_head[name];
  if (!block || typeof block !== 'object') {
    throw new Error(`metadata.two_head.${name} is missing`);
  }
  const file = block.file;
  if (typeof file !== 'string' || !/^[A-Za-z0-9_.-]+\.onnx$/.test(file)) {
    throw new Error(`metadata.two_head.${name}.file must name a .onnx file in the model directory (got ${JSON.stringify(file)})`);
  }
  const names = block.feature_names;
  if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === 'string' && n.length > 0)) {
    throw new Error(`metadata.two_head.${name}.feature_names must be a non-empty list of names`);
  }
  if (new Set(names).size !== names.length) {
    throw new Error(`metadata.two_head.${name}.feature_names lists a feature twice`);
  }
  const inputName = block.onnx_input_name || 'input';
  return {
    file,
    path: path.join(MODEL_DIR, file),
    featureNames: names,
    inputName,
    // What verifyModelShape needs to check THIS graph against THIS list; the
    // accuracy key is the artifact's, since one export produced both heads.
    shapeMeta: {
      feature_names: names,
      feature_count: block.feature_count,
      feature_types: block.feature_types,
      onnx_input_name: inputName,
      training_metrics: meta.training_metrics,
    },
  };
}

function twoHeadClamp(meta) {
  const raw = meta.two_head && meta.two_head.deviation_clamp;
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new Error('metadata.two_head.deviation_clamp must be [lo, hi]');
  }
  const lo = Number(raw[0]);
  const hi = Number(raw[1]);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(lo < 0 && hi > 0)) {
    throw new Error(`metadata.two_head.deviation_clamp ${JSON.stringify(raw)} must be finite with lo < 0 < hi`);
  }
  return [lo, hi];
}

// The two heads' feature names that buildFeatureMap cannot produce.
function missingTwoHeadFeatureNames(meta) {
  const missing = [];
  for (const name of TWO_HEAD_NAMES) {
    const names = ((meta.two_head || {})[name] || {}).feature_names || [];
    const probe = { feature_names: names.filter((n) => n !== TWO_HEAD_PROFILE_FEATURE) };
    for (const n of missingFeatureNames(probe)) {
      if (!missing.includes(n)) missing.push(n);
    }
  }
  return missing;
}

// The live and sports feature names a two-head artifact lists, at the top level or in
// either head.
function twoHeadContextFeatureNames(meta) {
  const names = new Set(artifactFeatureNames(meta));
  for (const name of TWO_HEAD_NAMES) {
    for (const n of (((meta && meta.two_head) || {})[name] || {}).feature_names || []) names.add(n);
  }
  return [...LIVE_FEATURE_NAMES, ...SPORTS_FEATURE_NAMES].filter((n) => names.has(n));
}

async function loadTwoHead(ort, candidate, version, gate, overridden) {
  const override = process.env.ML_SHIP_GATE_OVERRIDE === 'true';
  let profileSpec;
  let deviationSpec;
  let clamp;
  try {
    profileSpec = twoHeadHeadSpec(candidate, 'profile');
    deviationSpec = twoHeadHeadSpec(candidate, 'deviation');
    clamp = twoHeadClamp(candidate);
  } catch (err) {
    console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: ${err.message}. Serving rule engine instead.`);
    metadata = null;
    return false;
  }
  if (!deviationSpec.featureNames.includes(TWO_HEAD_PROFILE_FEATURE)) {
    // Not fatal on its own: a deviation head that never sees the profile is a
    // legal, weaker design. Said out loud because it is unusual.
    console.warn(`[MLPredictor] two-head model v${version}: the deviation head does not consume ${TWO_HEAD_PROFILE_FEATURE}`);
  }
  for (const spec of [profileSpec, deviationSpec]) {
    if (!fs.existsSync(spec.path)) {
      console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: ${spec.file} is not in the model directory. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
  }

  // Not overridable: these features HAVE an inference twin, just not on this
  // path, so the override's "promote despite a missing twin" does not apply.
  const contextNames = twoHeadContextFeatureNames(candidate);
  if (contextNames.length > 0) {
    console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: it lists live or sports feature(s) the two-head path does not supply (${contextNames.join(', ')}), so both heads would score them at their no-context defaults. Serving rule engine instead.`);
    metadata = null;
    return false;
  }

  const missing = missingTwoHeadFeatureNames(candidate);
  if (missing.length > 0 && !override) {
    console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: ${missing.length} trained feature(s) have no inference-side implementation and would be silently zero-filled: ${missing.join(', ')}. Serving rule engine instead.`);
    metadata = null;
    return false;
  }
  if (missing.length > 0) {
    console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting despite ${missing.length} missing feature(s): ${missing.join(', ')}`);
  }

  const served = readServedAccuracy(candidate);
  if (served.status === 'malformed' && !override) {
    console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: ${served.reason}. Serving rule engine instead.`);
    metadata = null;
    return false;
  }

  const sessions = {};
  for (const [name, spec] of [['profile', profileSpec], ['deviation', deviationSpec]]) {
    const loaded = await ort.InferenceSession.create(spec.path);
    const problems = verifyModelShape(loaded, spec.shapeMeta);
    if (problems.length > 0 && !override) {
      console.error(`[MLPredictor] REFUSING to promote two-head model v${version}: the ${name} graph and its metadata disagree — ${problems.join('; ')}. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
    if (problems.length > 0) {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting despite ${name} graph/metadata drift: ${problems.join('; ')}`);
    }
    sessions[name] = loaded;
  }

  twoHead = {
    profile: { session: sessions.profile, featureNames: profileSpec.featureNames, inputName: profileSpec.inputName },
    deviation: { session: sessions.deviation, featureNames: deviationSpec.featureNames, inputName: deviationSpec.inputName },
    clamp,
  };
  session = null;
  useML = true;
  console.log(`[MLPredictor] Loaded two-head ONNX model v${version} (profile ${profileSpec.featureNames.length} features, deviation ${deviationSpec.featureNames.length} features, clamp ${clamp.join('..')}) — ${overridden ? 'gate overridden' : gate.reason}`);
  logServedAccuracy(version, served);
  return true;
}

// One head's raw output, or a throw for anything that is not a finite number, which the
// caller's catch turns into the rule engine.
async function runHead(ort, head, features) {
  const vector = orderFeatureVector(features, head.featureNames);
  const tensor = new ort.Tensor('float32', vector, [1, vector.length]);
  const results = await head.session.run({ [head.inputName]: tensor });
  const out = results[head.session.outputNames[0]].data[0];
  if (typeof out !== 'number' || !Number.isFinite(out)) {
    throw new Error(`model emitted a non-finite output (${String(out)})`);
  }
  return out;
}

// profile, then deviation with the profile's answer in its vector, then the
// reconstruction. The feature map is built once and shared by both heads.
async function scoreTwoHead(ort, venue, weather, timestamp, eventData, feedback, baseline, neighbors) {
  const features = buildFeatureMap(venue, weather, timestamp, eventData, feedback, baseline, neighbors);
  const profile = await runHead(ort, twoHead.profile, features);
  features[TWO_HEAD_PROFILE_FEATURE] = profile;
  const deviation = await runHead(ort, twoHead.deviation, features);
  return reconstructTwoHeadScore(profile, deviation, twoHead.clamp);
}

// score = round(clip(clip(profile, 0, 100) + clip(deviation, lo, hi), 0, 100)).
function reconstructTwoHeadScore(profile, deviation, clamp) {
  const [lo, hi] = clamp;
  const curve = Math.max(0, Math.min(100, profile));
  const correction = Math.max(lo, Math.min(hi, deviation));
  return Math.max(0, Math.min(100, Math.round(curve + correction)));
}

// Baseline Lookup (from precomputed ml_venue_baselines table)

// TURN THE FLAG BACK TO false if the served artifact is ever rolled back to a
// pre-2026-08-18 model, because then the weights are on the old axis again.
function baselineNeighborSlots(dayOfWeek, hour) {
  const prevHour = (hour - 1 + 24) % 24;
  const nextHour = (hour + 1) % 24;
  return {
    prevHour,
    nextHour,
    prevDay: prevHour === 23 ? (dayOfWeek - 1 + 7) % 7 : dayOfWeek,
    nextDay: nextHour === 0 ? (dayOfWeek + 1) % 7 : dayOfWeek,
  };
}

function blendBaselineRows(rows, dayOfWeek, hour) {
  const { prevHour, nextHour } = baselineNeighborSlots(dayOfWeek, hour);
  let current = 0, prev = 0, next = 0;
  let hasCurrent = false;
  let currentRow = null;
  for (const r of rows) {
    const val = parseInt(r.baseline);
    if (r.day_of_week === dayOfWeek && r.hour === hour) { current = val; hasCurrent = true; currentRow = r; }
    else if (r.hour === prevHour) prev = val;
    else if (r.hour === nextHour) next = val;
  }
  if (!hasCurrent) return { data: 0, meta: null };
  const hasNeighbors = prev > 0 || next > 0;
  const data = hasNeighbors
    ? Math.round(current * 0.6 + (prev || current) * 0.2 + (next || current) * 0.2)
    : current;
  return { data, meta: baselineMeta(currentRow.source || null, currentRow.updated_at || null) };
}

// getBaseline is keyed per (place, day, hour) and reads three rows per call.
function primeBaselineCache(placeId, rows) {
  if (!placeId || !Array.isArray(rows) || rows.length === 0) return 0;

  const blended = blendCurveRows(rows);
  const ts = Date.now();
  let primed = 0;
  for (const [slot, entry] of blended) {
    boundedSet(baselineCache, `${placeId}_${slot}`, { data: entry.data, ts, meta: entry.meta });
    primed += 1;
  }
  // Rows of the venue's own curve, so the venue has one: the no-curve fallback's
  // question, answered from rows the caller already paid for.
  if (primed > 0) noteCurvePresence(placeId, true, ts);
  // A caller's rows that the remembered read lacks make that read stale (a
  // replay passes the remembered rows themselves, which never contradict).
  if (primed > 0) forgetContradictedCurve(placeId, [...blended.keys()]);
  return primed;
}

// Pure, so the prime above and a caller that wants the curve itself (usualDayCurve) read
// one arithmetic.
function blendCurveRows(rows) {
  const out = new Map();
  if (!Array.isArray(rows) || rows.length === 0) return out;

  // `Number(null)` is 0 and `Number('')` is 0, so a null hour would key itself as
  // midnight and a null weekday as Sunday — a row silently relocated rather than skipped.
  const slotNumber = (v, max) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
  };

  const bySlot = new Map();
  for (const r of rows) {
    const day = slotNumber(r.day_of_week, 6);
    const hour = slotNumber(r.hour, 23);
    if (day === null || hour === null) continue;
    bySlot.set(`${day}_${hour}`, {
      day_of_week: day, hour, baseline: r.baseline,
      source: r.source || null, updated_at: r.updated_at || null,
    });
  }

  for (const [slot, row] of bySlot) {
    const { prevHour, nextHour, prevDay, nextDay } = baselineNeighborSlots(row.day_of_week, row.hour);
    // Exactly the row set the single-slot query would have returned, in the
    // same order, so blendBaselineRows cannot tell the two paths apart.
    const trio = [row, bySlot.get(`${prevDay}_${prevHour}`), bySlot.get(`${nextDay}_${nextHour}`)]
      .filter(Boolean);
    out.set(slot, blendBaselineRows(trio, row.day_of_week, row.hour));
  }
  return out;
}

// predictHourlyForecast primes the cache above from one whole-week read, which is right.
const CURVE_CACHE_TTL = 10 * 60 * 1000;
const CURVE_CACHE_MAX = 50;
const curveCache = new Map();    // placeId -> { ts, rows }: the curve itself
const curveInflight = new Map(); // placeId -> Promise<rows>: reads in flight

// Returns the number of slots primed, the same number primeBaselineCache returns, so a
// caller can tell a prime from a refusal.
async function primeVenueCurve(placeId, userId) {
  if (!pool || !placeId) return 0;

  const cached = curveCache.get(placeId);
  if (cached && Date.now() - cached.ts < CURVE_CACHE_TTL) {
    return primeBaselineCache(placeId, cached.rows);
  }
  const inflight = curveInflight.get(placeId);
  if (inflight) return primeBaselineCache(placeId, await inflight);

  if (!allowVenueLookup(placeId, userId)) return 0;

  const askedAt = Date.now();
  const sentAfter = curvePresenceWrites;
  // Marked by forgetContradictedCurve if another read sees rows while this
  // one is out; see curveInflightState.
  const inflightState = { contradicted: false };
  curveInflightState.set(placeId, inflightState);
  const pending = pool.query(
    `SELECT day_of_week, hour, baseline, source, updated_at
       FROM ml_venue_baselines
      WHERE google_place_id = $1`,
    [placeId]
  ).then(({ rows }) => {
    // Rows seen by another read after this one was sent may be missing from
    // it (forgetContradictedCurve): kept for its own slots, never for a fill.
    const fillable = !inflightState.contradicted;
    // askedAt too: a snapshot's age runs from when the read was SENT, so the
    // fill's window cannot be stretched by a slow query.
    boundedSet(curveCache, placeId, { ts: Date.now(), askedAt, rows, fillable }, CURVE_CACHE_MAX);
    // A remembered empty curve replayed above writes nothing, so it never makes an old no
    // look fresh.
    noteCurvePresence(placeId, rows.length > 0, askedAt, sentAfter);
    return rows;
  });
  curveInflight.set(placeId, pending);
  try {
    // primeBaselineCache writes only slots the curve actually has a row for, so an hour
    // this venue has no data on still misses and takes the honest path.
    return primeBaselineCache(placeId, await pending);
  } finally {
    // Deleted whatever happened, so a read that failed cannot leave a poisoned key
    // behind.
    curveInflight.delete(placeId);
    if (curveInflightState.get(placeId) === inflightState) curveInflightState.delete(placeId);
  }
}

// primeBaselineCache writes only the slots a curve has a row for, and that is right for
// rows a caller hands it: it cannot know a missing slot is empty.
const FILL_READ_MAX_AGE_MS = 30 * 1000;

const curveInflightState = new Map(); // placeId -> { contradicted: boolean }

function forgetContradictedCurve(placeId, seenSlotKeys) {
  if (!placeId) return;
  const inflightState = curveInflightState.get(placeId);
  if (inflightState) inflightState.contradicted = true;
  const read = curveCache.get(placeId);
  if (!read) return;
  if (seenSlotKeys === null) {
    // Rows were counted without their slots (noteCurveRowsSeen): only an
    // empty remembered read is contradicted by that.
    if (read.rows.length === 0) curveCache.delete(placeId);
    return;
  }
  const remembered = new Set(read.rows.map((r) => `${Number(r.day_of_week)}_${Number(r.hour)}`));
  if (seenSlotKeys.some((k) => !remembered.has(k))) curveCache.delete(placeId);
}

function fillUnmeasuredStripSlots(placeId, slots) {
  if (!placeId || !Array.isArray(slots) || slots.length === 0) return 0;
  const read = curveCache.get(placeId);
  if (!read || read.fillable === false) return 0;
  // Measured from when the read was sent: its rows are a snapshot of that
  // moment, however long the query then took.
  const snapshotAt = Number.isFinite(read.askedAt) ? read.askedAt : read.ts;
  if (Date.now() - snapshotAt >= Math.min(CURVE_CACHE_TTL, FILL_READ_MAX_AGE_MS)) return 0;
  if (read.rows.length === 0 && curveSeen(placeId)) return 0;
  const measured = blendCurveRows(read.rows);
  // Every slot is decided BEFORE anything is written.
  const toFill = [];
  for (const slot of slots) {
    if (!slot || !(slot.ts instanceof Date)) continue;
    const slotKey = `${slot.ts.getDay()}_${slot.ts.getHours()}`;
    if (measured.has(slotKey)) continue;
    const cacheKey = `${placeId}_${slotKey}`;
    const held = baselineCache.get(cacheKey);
    if (held && Date.now() - held.ts < BASELINE_CACHE_TTL) continue;
    if (!toFill.includes(cacheKey)) toFill.push(cacheKey);
  }
  for (const cacheKey of toFill) {
    boundedSet(baselineCache, cacheKey, { data: 0, ts: read.ts, meta: null });
    noteBaselineMiss(cacheKey, 'none');
  }
  return toFill.length;
}

// Through primeVenueCurve, so it is the same read, the same charge and the same cache: a
// route that has already built a strip for this venue sends no second query.
async function venueCurveRows(placeId, userId) {
  if (!placeId) return null;
  await primeVenueCurve(placeId, userId);
  const cached = curveCache.get(placeId);
  return cached && Date.now() - cached.ts < CURVE_CACHE_TTL ? cached.rows : null;
}

// A venue with a curve is never given the table, on any hour.
const USUAL_NIGHT_FIRST_HOUR = 6;
// January 4, 2026 is a Sunday, and January has no clock change anywhere.
const usualSlotDate = (day, hour) => new Date(2026, 0, 4 + day, hour);

async function usualDayCurve(venue, weekday, options = {}) {
  const placeId = venue && venue.place_id;
  if (!placeId || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null;
  const userId = options && options.userId != null ? options.userId : undefined;
  let rows;
  try {
    rows = await venueCurveRows(placeId, userId);
  } catch (err) {
    console.error('[MLPredictor] Usual night read failed:', err.message);
    return null;
  }
  if (!Array.isArray(rows)) return null;

  const slots = Array.from({ length: 24 }, (_, i) => ({
    day: (weekday + (USUAL_NIGHT_FIRST_HOUR + i >= 24 ? 1 : 0)) % 7,
    hour: (USUAL_NIGHT_FIRST_HOUR + i) % 24,
  }));
  const open = (s) => crowdEngine.isOpenAt(venue, s.hour, s.day);

  if (rows.length > 0) {
    const blended = blendCurveRows(rows);
    const hours = [];
    for (const s of slots) {
      const entry = blended.get(`${s.day}_${s.hour}`);
      if (!entry || !open(s)) continue;
      hours.push({ day: s.day, hour: s.hour, score: Math.max(0, Math.min(100, Math.round(entry.data))) });
    }
    return { source: 'venue_pattern', weekday, hours };
  }

  // No curve of its own: the category table, behind every gate it has.
  if (!noCurveFallbackState().serving || venue.popular_times) return null;
  // Null on every hour is a gate saying no (too few reviews, a kind of place
  // the table has no row for); null on one hour is a slot the table lacks.
  const values = slots.map((s) => noCurveFallbackValue(venue, usualSlotDate(s.day, s.hour)));
  if (values.every((v) => v === null)) return null;
  const hours = [];
  slots.forEach((s, i) => {
    if (values[i] !== null && open(s)) hours.push({ day: s.day, hour: s.hour, score: values[i] });
  });
  return { source: 'category_typical', weekday, hours };
}

// `userId` (optional) is the account a cache MISS is charged to — see allowVenueLookup.
async function getBaseline(placeId, dayOfWeek, hour, userId, miss = null) {
  if (!pool || !placeId) return 0;

  const cacheKey = `${placeId}_${dayOfWeek}_${hour}`;
  const cached = baselineCache.get(cacheKey);
  // Read back out of the cache later it could be another request's newer entry.
  if (cached && Date.now() - cached.ts < BASELINE_CACHE_TTL) {
    if (miss) miss.rowMeta = cached.meta || null;
    return cached.data;
  }

  if (!allowVenueLookup(placeId, userId)) {
    // A budget refusal is momentary and is the one that means "we could not ask".
    const reason = isPlaceIdShaped(placeId) ? 'refused' : 'none';
    noteBaselineMiss(cacheKey, reason);
    if (miss) { miss.reason = reason; miss.rowMeta = null; }
    return 0;
  }

  try {
    // Fetch current hour + neighbors for smoothing
    const { prevHour, nextHour, prevDay, nextDay } = baselineNeighborSlots(dayOfWeek, hour);

    const askedAt = Date.now();
    const { rows } = await pool.query(
      // `source, updated_at` join the SELECT so the answer can say how old it is — see
      // BASELINE_STALE_AFTER_MS.
      `SELECT day_of_week, hour, baseline, source, updated_at FROM ml_venue_baselines
       WHERE google_place_id = $1 AND (
         (day_of_week = $2 AND hour = $3) OR
         (day_of_week = $4 AND hour = $5) OR
         (day_of_week = $6 AND hour = $7)
       )`,
      [placeId, dayOfWeek, hour, prevDay, prevHour, nextDay, nextHour]
    );

    // Any row is a row of the venue's own curve, so the venue has one, even when this
    // hour blends to zero (noteCurvePresence; nothing while the no-curve fallback is
    // off).
    if (rows.length > 0) noteCurvePresence(placeId, true, askedAt);
    // Rows a remembered whole-curve read did not have make that read stale:
    // drop it, so no strip fills hours from it (fillUnmeasuredStripSlots).
    if (rows.length > 0) forgetContradictedCurve(placeId, rows.map((r) => `${Number(r.day_of_week)}_${Number(r.hour)}`));

    if (rows.length === 0) {
      noteBaselineMiss(cacheKey, 'none');
      if (miss) { miss.reason = 'none'; miss.rowMeta = null; }
      boundedSet(baselineCache, cacheKey, { data: 0, ts: Date.now(), meta: null });
      return 0;
    }

    // Weighted average: current hour 60%, neighbors 20% each.
    const entry = blendBaselineRows(rows, dayOfWeek, hour);
    if (entry.data > 0) baselineMissCache.delete(cacheKey);
    else noteBaselineMiss(cacheKey, 'none');
    if (miss) { miss.reason = entry.data > 0 ? null : 'none'; miss.rowMeta = entry.meta || null; }
    boundedSet(baselineCache, cacheKey, { data: entry.data, ts: Date.now(), meta: entry.meta });
    return entry.data;
  } catch (err) {
    console.error('[MLPredictor] Baseline lookup failed:', err.message);
    noteBaselineMiss(cacheKey, 'error');
    if (miss) { miss.reason = 'error'; miss.rowMeta = null; }
    return 0;
  }
}

// Bounded the same way as every other cache in this file.
const baselineMissCache = new Map();

function noteBaselineMiss(cacheKey, reason) {
  boundedSet(baselineMissCache, cacheKey, { reason, ts: Date.now() });
}

function baselineMissFor(placeId, dayOfWeek, hour) {
  if (!placeId) return null;
  const e = baselineMissCache.get(`${placeId}_${dayOfWeek}_${hour}`);
  if (!e || Date.now() - e.ts >= BASELINE_CACHE_TTL) return null;
  return e.reason || null;
}

// The miss reason beside it is not touched; the lookup that follows writes its own.
function forgetBaselineMiss(placeId, dayOfWeek, hour) {
  if (!placeId) return;
  const cacheKey = `${placeId}_${dayOfWeek}_${hour}`;
  const cached = baselineCache.get(cacheKey);
  if (cached && !(cached.data > 0)) baselineCache.delete(cacheKey);
}

// WHAT `updated_at` ACTUALLY MEANS, because publishing it as "data age" without
// this caveat would be a second dishonesty on top of the first. It is when the
// ROW was last written, not when the venue was last observed. Every collected
// row in production carries 2026-08-15, which is when migration
// 023_backfill_ml_weekly_local_hours.sql rebuilt the table from the corrected
// weekly corpus — months after the observations behind it were taken. So this
// timestamp is an UPPER BOUND on freshness: the underlying data can only be
// older than the row that holds it, never fresher. `basis` says exactly that in
// the payload so nobody has to re-derive it from a migration file.
const BASELINE_STALE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

const GOOGLE_BASELINE_REFRESH_DAYS = 30;

function baselineMeta(source, updatedAt) {
  const t = updatedAt ? new Date(updatedAt).getTime() : NaN;
  const asOf = Number.isFinite(t) ? t : null;
  return {
    source: source || null,
    // Absolute, never a duration: this object is CACHED (both here and in the
    // crowd route's card cache), and an age baked into a cached object is wrong
    // by the age of the cache. The serve path derives age_ms from this, the way
    // routes/publicCrowd.js already derives it from as_of.
    asOf,
    basis: 'baseline_row_written',
    stale: asOf == null ? null : (Date.now() - asOf) > BASELINE_STALE_AFTER_MS,
    staleAfterMs: BASELINE_STALE_AFTER_MS,
  };
}

// Provenance of the baseline getBaseline just answered with, read back out of the same
// cache entry.
function baselineProvenanceFor(placeId, dayOfWeek, hour) {
  if (!placeId) return null;
  const cached = baselineCache.get(`${placeId}_${dayOfWeek}_${hour}`);
  if (!cached || Date.now() - cached.ts >= BASELINE_CACHE_TTL) return null;
  return cached.meta || null;
}

// Store Google popular_times as baselines, and REFRESH them once they age out.
async function storeGoogleBaselines(placeId, popularTimes) {
  if (!pool || !placeId || !popularTimes || !Array.isArray(popularTimes)) return;
  try {
    for (const day of popularTimes) {
      const dow = day.day != null ? day.day : null;
      const hours = day.data || day.hours || [];
      if (dow == null || !hours.length) continue;
      for (let h = 0; h < hours.length && h < 24; h++) {
        const val = hours[h];
        if (val == null) continue;
        await pool.query(
          // The refresh horizon is BOUND, not interpolated: no SQL in this repo is built
          // by string concatenation, and a constant is not an exception worth making.
          `INSERT INTO ml_venue_baselines (google_place_id, day_of_week, hour, baseline, source, updated_at)
           VALUES ($1, $2, $3, $4, 'google', NOW())
           ON CONFLICT (google_place_id, day_of_week, hour) DO UPDATE
             SET baseline = EXCLUDED.baseline, updated_at = NOW()
             WHERE ml_venue_baselines.source = 'google'
               AND COALESCE(ml_venue_baselines.updated_at, 'epoch'::timestamptz)
                     < NOW() - make_interval(days => $5::int)`,
          [placeId, dow, h, Math.max(0, Math.min(100, Math.round(val))), GOOGLE_BASELINE_REFRESH_DAYS]
        );
      }
    }
  } catch (err) {
    console.error('[MLPredictor] Store Google baselines failed:', err.message);
  }
}

function baselineFromPopularTimes(popularTimes, dayOfWeek, hour) {
  if (!popularTimes || !Array.isArray(popularTimes)) return 0;
  for (const day of popularTimes) {
    const dow = day.day != null ? day.day : null;
    if (dow !== dayOfWeek) continue;
    const hours = day.data || day.hours || [];
    const val = hours[hour];
    if (val == null) return 0;
    return Math.max(0, Math.min(100, Math.round(val)));
  }
  return 0;
}


// `userId` (optional) is the account a cache MISS is charged to — see
// allowVenueLookup.
async function getUserFeedback(placeId, userId) {
  const noFeedback = { avgCrowd: 0, count: 0, avgErrorMapped: 0, avgErrorLegacy: 0 };
  if (!pool || !placeId) return noFeedback;

  const cached = feedbackCache.get(placeId);
  if (cached && Date.now() - cached.ts < FEEDBACK_CACHE_TTL) return cached.data;

  // Same contract as getBaseline: a refused miss returns what a query error
  // returns and writes nothing.
  if (!allowVenueLookup(placeId, userId)) return noFeedback;

  try {
    const { rows } = await pool.query(
      // This query, which feeds FOUR MODEL FEATURES (avg_user_crowd,
      // log_user_feedback_count, has_user_feedback, avg_prediction_error), carried none
      // of them.
      `WITH latest AS (
        SELECT DISTINCT ON (vf.user_id)
               vf.user_id, vf.crowd_level, vf.predicted_score
        -- Two variants of the feedback-error feature. 'mapped' (20/50/80 minus
        -- score, one scale) is the sane definition and what the training
        -- export emits; 'legacy' (raw ordinal minus score) is what models
        -- trained before an earlier change saw. Feature assembly picks by model metadata.
        --
        -- verified only: unverified rows are stored for product UX but must not
        -- move live predictions. And not against an owner-set card:
        -- a comparison with a number the model did not produce is not model
        -- error, and routes/feedback.js closes that at the source.
          FROM venue_feedback vf
         WHERE vf.venue_place_id = $1
           AND vf.verified = true
           -- Equal to crowdEngine.CALIBRATION_MAX_AGE_MS. A report from last
           -- spring may not vote on tonight's features any more than it may
           -- vote on tonight's number.
           AND vf.created_at > NOW() - INTERVAL '28 days'
           AND NOT EXISTS (
             SELECT 1 FROM served_predictions sp
              WHERE sp.id = vf.served_prediction_id
                AND sp.prediction_method = 'owner_report'
           )
         ORDER BY vf.user_id, vf.created_at DESC
      )
      SELECT
        AVG(crowd_level)::numeric(4,1) AS avg_crowd,
        COUNT(*)::int AS count,
        AVG((CASE crowd_level WHEN 1 THEN 20 WHEN 2 THEN 50 ELSE 80 END) - predicted_score)::numeric(5,2) AS avg_error_mapped,
        AVG(crowd_level - predicted_score)::numeric(5,2) AS avg_error_legacy
      FROM latest`,
      [placeId]
    );
    const r = rows[0];
    const result = {
      avgCrowd: parseFloat(r?.avg_crowd) || 0,
      count: parseInt(r?.count) || 0,
      avgErrorMapped: parseFloat(r?.avg_error_mapped) || 0,
      avgErrorLegacy: parseFloat(r?.avg_error_legacy) || 0,
    };
    boundedSet(feedbackCache, placeId, { data: result, ts: Date.now() });
    return result;
  } catch (err) {
    console.error('[MLPredictor] Feedback lookup failed:', err.message);
    return noFeedback;
  }
}


function getLabel(score) {
  if (score <= 20) return 'Quiet';
  // Re-cut 2026-08-28 with the qmap arming; the reasoning lives on the
  // canonical copy in crowdEngine.js getLabel, which this must mirror.
  if (score <= 39) return 'Not Busy';
  if (score <= 69) return 'Steady';
  if (score <= 84) return 'Busy';
  return 'Packed';
}

function groupWeatherCode(code) {
  if (!code && code !== 0) return 'unknown';
  const c = Number(code);
  if (c >= 200 && c <= 232) return 'thunderstorm';
  if ((c >= 300 && c <= 321) || (c >= 500 && c <= 501)) return 'light_rain';
  if (c >= 502 && c <= 531) return 'heavy_rain';
  if (c >= 600 && c <= 622) return 'snow';
  if (c === 800) return 'clear';
  if (c >= 801 && c <= 802) return 'few_clouds';
  if (c >= 803 && c <= 804) return 'cloudy';
  return 'other';
}


// The event arithmetic lives in services/eventFeatures.js, shared with the
// hourly collector so a live reading stores the values serving computes.
const {
  distanceKm, EVENT_DURATION_HOURS, EVENT_MAX_DURATION_H, HOUR_MS, mapTmEventType,
  MAX_EVENT_ATTENDANCE, estimateTmAttendance, hasCoordinates, EVENT_ZERO,
  eventsObserved, eventsUnavailable, buildEventResult,
} = require('./eventFeatures');

// ONE OFFSET IS ONLY RIGHT UNTIL THE VENUE'S NEXT CLOCK CHANGE. Google's
// utcOffsetMinutes is the offset in force when the payload was fetched, so on
// Saturday 2026-10-31 a New York venue carries -240 and every Sunday hour after
// 2 AM, when New York is at -300, came out an hour early. When the venue also
// carries its IANA zone (`timeZone`, see utils/venueZone.js), venueInstant
// below reads the offset in force at the hour being asked about instead, and
// this function is the fallback for a venue with no zone.
function trueEventInstant(timestamp, utcOffsetMinutes) {
  const ts = timestamp ? new Date(timestamp) : new Date();
  if (Number.isNaN(ts.getTime())) return ts;
  const off = Number(utcOffsetMinutes);
  if (utcOffsetMinutes == null || Number.isNaN(off)) return ts;
  return new Date(ts.getTime() - (ts.getTimezoneOffset() + off) * 60 * 1000);
}

// The venue's IANA zone, or null.
function venueTimeZone(venue) {
  try {
    return validTimeZone(venue && venue.timeZone);
  } catch {
    return null;
  }
}

// The one offset Google gave, under the three spellings callers have used.
function venueUtcOffset(venue) {
  return venue.utcOffsetMinutes ?? venue.utc_offset_minutes ?? venue.utc_offset ?? null;
}

// serverWallDate (the Date the feature builder reads for one venue wall-clock
// hour, the contract above) lives in utils/venueZone.js beside the zone walk.

// `nowMs` settles the one hour a year the wall clock shows twice; see utils/venueZone.js
// instantForWallClock.
function venueInstant(timestamp, venue, nowMs = Date.now()) {
  const ts = timestamp ? new Date(timestamp) : new Date();
  const zone = venueTimeZone(venue);
  if (zone && !Number.isNaN(ts.getTime())) {
    const t = instantForWallClock({
      year: ts.getFullYear(),
      month: ts.getMonth() + 1,
      day: ts.getDate(),
      hour: ts.getHours(),
      minute: ts.getMinutes(),
    }, zone, nowMs);
    if (t != null) return new Date(t + ts.getSeconds() * 1000 + ts.getMilliseconds());
  }
  return trueEventInstant(ts, venueUtcOffset(venue));
}

// Each slot is { ts, instantMs }.
function forecastSlots(venue, base, count, nowMs = Date.now()) {
  const zone = venueTimeZone(venue);
  if (zone) {
    const zoned = zoneHourSlots(base, count, zone, nowMs);
    if (zoned.length) return zoned;
  }
  const slots = [];
  // Room for the odd unrepresentable hour; the loop can never run away.
  const maxSteps = count + 3;
  const utcOff = venueUtcOffset(venue);
  const y = base.getFullYear();
  const m = base.getMonth();
  const d = base.getDate();
  const h = base.getHours();
  for (let i = 0; slots.length < count && i < maxSteps; i += 1) {
    const wall = new Date(Date.UTC(y, m, d, h + i));
    const ts = serverWallDate(wall.getUTCFullYear(), wall.getUTCMonth() + 1, wall.getUTCDate(), wall.getUTCHours());
    if (ts) slots.push({ ts, instantMs: trueEventInstant(ts, utcOff).getTime() });
  }
  return slots;
}

// A venue's coordinate: the first candidate that is a finite number, else null.
function venueCoordinate(...candidates) {
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return null;
}



// `userId` (optional) is the account this cache MISS is charged to.
function eventCacheKeyFor(lat, lng, ms) {
  const d = new Date(ms);
  const slot = Number.isNaN(d.getTime())
    ? new Date().toISOString().slice(0, 13)
    : d.toISOString().slice(0, 13);
  return `${lat.toFixed(2)},${lng.toFixed(2)},${slot}`;
}

// The stored answer for one key while it still counts as one, or null.
function eventAnswerInHand(cacheKey) {
  const cached = eventCache.get(cacheKey);
  if (!cached) return null;
  const ttl = cached.data && cached.data.observed === false
    ? EVENT_NEGATIVE_TTL
    : EVENT_CACHE_TTL;
  return Date.now() - cached.ts < ttl ? cached : null;
}

// A remembered failure covers one venue area at one hour, and a strip is 24 different
// hours scored one after another.
const EVENT_DOWN_AFTER = 2;
let eventFailures = 0;
let eventFailedAt = 0;
let eventFailureReason = null;

function noteEventFailure(reason) {
  eventFailures += 1;
  eventFailedAt = Date.now();
  eventFailureReason = reason;
}

function noteEventAnswer() {
  eventFailures = 0;
  eventFailureReason = null;
}

// The reason to give without asking, or null when asking is worth it.
function eventProviderDown() {
  if (eventFailures < EVENT_DOWN_AFTER) return null;
  return Date.now() - eventFailedAt < EVENT_NEGATIVE_TTL ? eventFailureReason : null;
}

// A 400 or a 404 is the second kind, and it is also Ticketmaster answering.
function noteEventRefusal(status) {
  const broken = status >= 500 || status === 401 || status === 403 || status === 429;
  if (broken) noteEventFailure('provider_error');
  else noteEventAnswer();
  return broken;
}

function eventErrorReason(err) {
  return err && (err.name === 'AbortError' || err.name === 'TimeoutError') ? 'timeout' : 'lookup_failed';
}

// A card asks for its current hour and prefetches its strip in the same tick, so the
// strip's answer can arrive first.
function eventAnswerMeanwhile(cacheKey) {
  const held = eventAnswerInHand(cacheKey);
  return held && held.data.observed !== false ? held.data : null;
}

// Keep a failed lookup for a minute.
function rememberEventFailure(cacheKey, reason) {
  const meanwhile = eventAnswerMeanwhile(cacheKey);
  if (meanwhile) return meanwhile;
  const failed = eventsUnavailable(reason);
  cacheEvents(cacheKey, failed);
  return failed;
}

// The most events Discovery puts on one page, and what every lookup asks for.
const EVENT_PAGE = 200;

// The events in a response body. With none, Discovery leaves `_embedded` out;
// a body that is not a listing at all is thrown, and so counted as a failure.
function listedEvents(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Ticketmaster sent no listing');
  const events = body._embedded?.events ?? [];
  if (!Array.isArray(events)) throw new Error('Ticketmaster sent no event list');
  return events;
}

// buildEventResult counts such an event at whatever hour it is asked about, because its
// caller's window is four hours wide and the event matched it.
function withListedStart(events) {
  const placed = [];
  for (const e of events) {
    const start = e.dates?.start;
    if (Number.isFinite(Date.parse(start?.dateTime || ''))) { placed.push(e); continue; }
    const zone = validTimeZone(e.dates?.timezone) || validTimeZone(e._embedded?.venues?.[0]?.timezone);
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start?.localDate || '');
    if (!zone || !day) continue;
    // Midnight is hour 0, so an unreadable hour is tested for and not `||`-ed
    // (services/nightContext.js upsertEvents reads the same field this way).
    const listedHour = parseInt(String(start.localTime || '').split(':')[0], 10);
    const hour = listedHour >= 0 && listedHour <= 23 ? listedHour : 19;
    const [ms] = wallClockInstants(+day[1], +day[2], +day[3], hour, 0, zone);
    if (!Number.isFinite(ms)) continue;
    placed.push({ ...e, dates: { ...e.dates, start: { ...start, dateTime: new Date(ms).toISOString() } } });
  }
  return placed;
}

// The first hour a full page may not cover. The list is sorted by start, so
// past the last one on the page there may be more that we were not sent.
function rangeCoveredUntil(events) {
  if (events.length < EVENT_PAGE) return Infinity;
  const starts = events.map((e) => Date.parse(e.dates?.start?.dateTime || '')).filter(Number.isFinite);
  return starts.length ? Math.floor(Math.max(...starts) / HOUR_MS) : -Infinity;
}

// EVENT_DAILY_BUDGET is 1500, so sixty cold cards a day emptied the budget for the entire
// product and event enrichment then silently vanished for everybody.
async function prefetchEventRange(lat, lng, startMs, hours, userId, opts, retry = true) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  if (!apiKey || !hasCoordinates(lat, lng)) return;
  const from = new Date(startMs);
  if (Number.isNaN(from.getTime()) || !(hours > 1)) return;

  // Every slot already answered is one this prefetch does not need to buy. An
  // expired answer is not one: the hour that reads it will ask again.
  const startHour = Math.floor(from.getTime() / HOUR_MS);
  const wanted = [];
  for (let i = 0; i < hours; i += 1) {
    const h = startHour + i;
    if (!eventAnswerInHand(eventCacheKeyFor(lat, lng, h * HOUR_MS))) wanted.push(h);
  }
  if (wanted.length < 2) return; // one slot is what getNearbyEvents already does well

  // The first one buys it and the rest wait for it, charged once, the way getNearbyEvents
  // shares a single hour.
  const key = `${eventCacheKeyFor(lat, lng, wanted[0] * HOUR_MS)},${wanted.map((h) => h - wanted[0]).join('.')}`;
  const inflight = eventRangeInflight.get(key);
  if (inflight) { await inflight; return; }
  // Asked before anything is shared: an account with no budget left has no
  // call for the others to wait on.
  if (eventProviderDown()) return;
  if (!allowEventFetch(userId, opts)) return;
  const pending = buyEventRange(lat, lng, wanted, userId, opts, retry);
  eventRangeInflight.set(key, pending);
  try {
    await pending;
  } finally {
    eventRangeInflight.delete(key);
  }
}

// The half of prefetchEventRange that asks.
async function buyEventRange(lat, lng, wanted, userId, opts, retry) {
  const lastHour = wanted[wanted.length - 1];
  const rest = (h, again) => prefetchEventRange(lat, lng, h * HOUR_MS, lastHour - h + 1, userId, opts, again);
  const resumeAt = await askEventRange(lat, lng, wanted);
  if (typeof resumeAt === 'number') {
    await rest(resumeAt, retry);
  } else if (resumeAt === EVENT_RANGE_FAILED && retry) {
    // One still missing: an hour another request has just brought would be read
    // from the cache and say nothing about Ticketmaster.
    const hour = wanted.find((h) => !eventAnswerInHand(eventCacheKeyFor(lat, lng, h * HOUR_MS)));
    if (hour === undefined) return;
    await getNearbyEvents(lat, lng, new Date(hour * HOUR_MS), userId, opts);
    await rest(hour + 1, false); // asks nothing while the provider counts as down
  }
}

// One wide call. Answers the hour to resume at when the page filled up, null
// when there is nothing more to ask, or EVENT_RANGE_FAILED.
const EVENT_RANGE_FAILED = 'failed';
async function askEventRange(lat, lng, wanted) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  const lastHour = wanted[wanted.length - 1];
  try {
    const openMs = (wanted[0] - EVENT_MAX_DURATION_H) * HOUR_MS;
    const closeMs = (lastHour + 1) * HOUR_MS - 1000;
    const params = new URLSearchParams({
      apikey: apiKey,
      latlong: `${lat},${lng}`,
      radius: '2',
      unit: 'km',
      startDateTime: new Date(openMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      endDateTime: new Date(closeMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      size: String(EVENT_PAGE),
      sort: 'date,asc',
    });
    const response = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events.json?${params}`,
      { signal: upstreamSignal('ticketmaster') }
    );
    if (!response.ok) return noteEventRefusal(response.status) ? EVENT_RANGE_FAILED : null;
    const listed = listedEvents(await response.json());
    const coveredUntil = rangeCoveredUntil(listed);
    const events = withListedStart(listed);
    // Every hour is worked out before any is kept, so a body that turns out to
    // be unreadable part way seeds nothing.
    const answers = new Map();
    for (const h of wanted) {
      if (h < coveredUntil) answers.set(eventCacheKeyFor(lat, lng, h * HOUR_MS), buildEventResult(events, lat, lng, h));
    }
    noteEventAnswer();
    for (const [key, answer] of answers) {
      if (!eventAnswerMeanwhile(key)) cacheEvents(key, answer);
    }
    // Only from a later hour than this call started at.
    return coveredUntil > wanted[0] && coveredUntil <= lastHour ? coveredUntil : null;
  } catch (err) {
    // Same posture as the per-hour catch: an unseen street is not an empty one,
    // and here we simply decline to seed.
    noteEventFailure(eventErrorReason(err));
    return EVENT_RANGE_FAILED;
  }
}

async function getNearbyEvents(lat, lng, timestamp, userId, opts) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  if (!apiKey) return eventsUnavailable('no_api_key');
  if (!hasCoordinates(lat, lng)) return eventsUnavailable('no_coordinates');

  // UTC "YYYY-MM-DDTHH" matches the request window exactly.
  const keyTs = timestamp ? new Date(timestamp) : new Date();
  // A time that cannot be read is the caller's mistake: no answer of another
  // hour, no call, no charge, and nothing to hold against Ticketmaster.
  if (Number.isNaN(keyTs.getTime())) return eventsUnavailable('lookup_failed');
  // Built by eventCacheKeyFor so this and prefetchEventRange cannot
  // disagree about where an answer is stored.
  const cacheKey = eventCacheKeyFor(lat, lng, keyTs.getTime());
  const cached = eventAnswerInHand(cacheKey);
  if (cached) return cached.data;

  // Found while pinning the batch route (money audit, M1): bucketing
  // the coordinates makes twenty venues in one metro area share ONE cache key,
  // but routes/crowd.js scores those twenty venues in a Promise.all, so all
  // twenty reach this line before any of them has written a cache entry. A
  // cache is a memory of a FINISHED call; twenty simultaneous misses on the
  // same key were still twenty Ticketmaster calls, and the cache only ever saw
  // the last one. So the worst case of one request stayed at twenty upstream
  // calls no matter how well the key space collapsed.
  const inflight = eventInflight.get(cacheKey);
  if (inflight) return inflight;
  const pending = fetchNearbyEvents(cacheKey, lat, lng, keyTs, userId, opts);
  eventInflight.set(cacheKey, pending);
  try {
    return await pending;
  } finally {
    eventInflight.delete(cacheKey);
  }
}


// The uncoalesced half of getNearbyEvents.
async function fetchNearbyEvents(cacheKey, lat, lng, ts, userId, opts) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  // Before the budget, so a question nobody asks is charged to nobody. Nothing
  // is cached: the provider's own state is the memory, and it ends by itself.
  const down = eventProviderDown();
  if (down) return eventsUnavailable(down);
  // Budget applies only to cache MISSES (real upstream calls).
  if (!allowEventFetch(userId, opts)) return eventsUnavailable('budget_exhausted');

  try {
    const tsHour = Math.floor(ts.getTime() / HOUR_MS);
    const startDt = new Date((tsHour - EVENT_MAX_DURATION_H) * HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const endDt = new Date((tsHour + 1) * HOUR_MS - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    const params = new URLSearchParams({
      apikey: apiKey,
      latlong: `${lat},${lng}`,
      radius: '2',
      unit: 'km',
      startDateTime: startDt,
      endDateTime: endDt,
      size: String(EVENT_PAGE),
      sort: 'date,asc',
    });

    // The catch below already degrades to "no events".
    const response = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events.json?${params}`,
      { signal: upstreamSignal('ticketmaster') }
    );

    if (!response.ok) {
      // Ticketmaster refused to answer. That is not an empty street.
      noteEventRefusal(response.status);
      return rememberEventFailure(cacheKey, 'provider_error');
    }

    const events = listedEvents(await response.json());
    const result = events.length ? buildEventResult(events, lat, lng, tsHour) : null;
    noteEventAnswer();
    const meanwhile = eventAnswerMeanwhile(cacheKey);
    if (meanwhile) return meanwhile;

    if (!result) {
      // A real answer, and the answer is nothing. This is the one branch that
      // may be quoted back to an owner as a listing we made and came up empty.
      const empty = eventsObserved();
      cacheEvents(cacheKey, empty);
      return empty;
    }

    cacheEvents(cacheKey, result);
    return result;
  } catch (err) {
    // The timeout lands here (upstreamSignal aborts the fetch), along with a
    // network error and an unreadable body. None of them saw the street.
    console.error('[MLPredictor] Event lookup failed:', err.message);
    const reason = eventErrorReason(err);
    noteEventFailure(reason);
    return rememberEventFailure(cacheKey, reason);
  }
}


// v2.4 astronomy — the SAME closed-form mid-month solar approximation as
// prepare_features.py add_astronomy_features (parity by construction).
function astronomyFeatures(lat, month, hour) {
  const doy = month * 30.4 - 15.2;
  const decl = -23.44 * Math.cos((Math.PI / 180) * (360 / 365) * (doy + 10));
  const latC = Math.max(-65, Math.min(65, lat || 0));
  let x = -Math.tan(latC * Math.PI / 180) * Math.tan(decl * Math.PI / 180);
  x = Math.max(-1, Math.min(1, x));
  const daylight = (2 * (Math.acos(x) * 180 / Math.PI)) / 15;
  const sunsetHour = 12 + daylight / 2;
  const hh = hour < 5 ? hour + 24 : hour; // 1 AM belongs to the evening
  const afterSunset = Math.max(-8, Math.min(12, hh - sunsetHour));
  return { daylight_hours: daylight, hours_after_sunset: afterSunset, is_after_sunset: afterSunset > 0 ? 1 : 0 };
}

// PERF: cached per LOCATION with all dow/hour slots fetched in ONE query.
const NEIGHBOR_CACHE_TTL = 24 * 60 * 60 * 1000;

// WHICH READ HOLDS A SLOW SCORE. The homepage demo's cold build spends most
// of its 4 to 7 s scoring its eight venues (routes/publicCrowd.js
// logBuildTime measured 2.8 of 3.7 s on 2026-11-10), and Railway's network
// logs show database results of about 10 KB arriving 2.2 to 2.8 s after their
// queries were sent, which only says that some read here is slow. A score
// whose slowest lookup took a second or more says which, and so do the two
// reads under the neighbour lookup. Each label speaks at most once every ten
// seconds, so eight venues scored side by side make one line, not eight.
const SLOW_LOOKUP_MS = 1000;
const slowNoted = new Map();
function noteSlow(label, text) {
  const now = Date.now();
  if (now - (slowNoted.get(label) || 0) < 10_000) return;
  slowNoted.set(label, now);
  console.log(`[MLPredictor] ${text}`);
}
function noteSlowLookups(took) {
  if (!(Math.max(...took) >= SLOW_LOOKUP_MS)) return;
  noteSlow('lookups', `slow lookups for one score: events ${took[0]} ms, feedback ${took[1]} ms, `
    + `baseline ${took[2]} ms, neighbours ${took[3]} ms`);
}

// ~0.0075 degrees is ~830 m of latitude, i.e. the ~1 km neighbourhood the
// training pipeline's 3x3 grid of 500 m buckets covers.
const NEIGHBOR_BOX_DEG = 0.0075;
const neighborCache = new Map();      // "lat.toFixed(3)_lng.toFixed(3)" -> box totals, a weekday at a time
const selfBaselineCache = new Map();  // place_id -> that venue's own baselines

// scripts/ml/harvestVenueFilter.js can add thousands of venues at once from BestTime's
// Venue Filter, as ml_venues rows with besttime_status 'harvested'.
const HARVESTED_STATUS = 'harvested';
const NOT_HARVESTED_SQL = `v.besttime_status IS DISTINCT FROM '${HARVESTED_STATUS}'`;

// routes/crowd.js rounds the batch route's coordinates to 2 decimals, so the
// reachable key space is ~648 million buckets, and twenty distinct coordinate
// pairs in one request are still twenty guaranteed misses — twenty bounding-box
// range scans over ml_venues ⋈ ml_venue_baselines, which is the same figure
// an earlier change measured for the place_id version. At apiLimiter's 3,000 requests per
// 15 minutes that is ~4,000 range scans a minute from one account, aimed at the
// primary pool. The 2,000-entry FIFO makes it worse than a wasted query: the
// map is fully churned in 100 requests, so real users' buckets miss too.
//
// RAISING PREDICTOR_CACHE_MAX IS NOT A FIX. No cache size beats a 648-million-
// wide key space. The rule the round-4 audit asked to be applied to the CLASS
// rather than to the instance is: **a cache key is a security control, and it
// is only as good as the part of the key the caller cannot choose.** When no
// part of the key is server-derived, the cache cannot be the control, and the
// control has to be a budget denominated in the work a MISS actually does.
//
// WHO IS CHARGED. Only callers that HAVE an account, exactly as allowEventFetch
// decides it: background producers (services/crowdAlerts.js) and the
// unauthenticated marketing demo pass no userId and keep the un-metered
// behaviour, because routes/publicCrowd.js already gates the demo per IP and
// buckets its coordinates. A userId that is SUPPLIED but malformed is refused
// rather than waved through — createUserBudget.allow() fails closed on anything
// that is not a positive integer id.
const NEIGHBOR_USER_HOURLY = 120;
const NEIGHBOR_USER_DAILY = 400;
const neighborUserBudget = createUserBudget({
  name: 'crowd-neighbors',
  hourly: NEIGHBOR_USER_HOURLY,
  daily: NEIGHBOR_USER_DAILY,
});
// key -> Promise<entry|null>. Bounded by concurrency rather than by time: every
// entry is deleted in a `finally`, so a rejection cannot leave a poisoned key.
const neighborInflight = new Map();

// `userId` (optional) is the account a cache MISS is charged to — see allowVenueLookup.
async function getSelfBaselines(placeId, userId) {
  if (!pool || !placeId) return null;
  const cached = selfBaselineCache.get(placeId);
  if (cached && Date.now() - cached.ts < NEIGHBOR_CACHE_TTL) return cached.data;
  if (!allowVenueLookup(placeId, userId)) return null;
  try {
    const askedAt = Date.now();
    const r = await pool.query(
      `SELECT v.latitude AS lat, v.longitude AS lng, b.day_of_week AS dow, b.hour, b.baseline
         FROM ml_venues v
         JOIN ml_venue_baselines b ON b.google_place_id = v.google_place_id
        WHERE v.google_place_id = $1
          AND ${NOT_HARVESTED_SQL}`,
      [placeId]
    );
    const readMs = Date.now() - askedAt;
    if (readMs >= SLOW_LOOKUP_MS) noteSlow('self', `slow venue curve read: ${readMs} ms for ${r.rows.length} rows`);
    let data = null;
    if (r.rows.length > 0) {
      // The venue's own curve rows, so it has a curve (noteCurvePresence; nothing while
      // the no-curve fallback is off).
      noteCurvePresence(placeId, true, askedAt);
      // And a remembered whole-curve read without these rows is stale
      // (fillUnmeasuredStripSlots must not fill from it).
      forgetContradictedCurve(placeId, r.rows.map((row) => `${Number(row.dow)}_${Number(row.hour)}`));
      const byDowHour = new Map();
      for (const row of r.rows) {
        byDowHour.set(`${row.dow}_${row.hour}`, parseFloat(row.baseline) || 0);
      }
      data = { lat: parseFloat(r.rows[0].lat), lng: parseFloat(r.rows[0].lng), byDowHour };
    }
    boundedSet(selfBaselineCache, placeId, { ts: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

// The box's totals for one weekday.
const NEIGHBOR_BOX_SQL = `SELECT b.day_of_week AS dow, b.hour, COUNT(*)::int AS cnt, COALESCE(SUM(b.baseline), 0) AS sum_bl
       FROM ml_venues v
       JOIN ml_venue_baselines b ON b.google_place_id = v.google_place_id
       WHERE v.latitude BETWEEN $1 - $3::float AND $1 + $3::float
         AND v.longitude BETWEEN $2 - $3::float AND $2 + $3::float
         AND ${NOT_HARVESTED_SQL}
         AND b.day_of_week = $4
       GROUP BY b.day_of_week, b.hour`;

// The uncoalesced, unmetered half of getNeighborActivity.
async function scanNeighborBox(key, bLat, bLng, dow, userId) {
  // Budget applies only to cache MISSES (real range scans), and it is read BEFORE the
  // query so a refused caller neither scans nor writes an entry.
  if (userId != null && !neighborUserBudget.allow(userId)) return null;
  try {
    const scanStart = Date.now();
    const r = await pool.query(
      NEIGHBOR_BOX_SQL,
      [Number(bLat), Number(bLng), NEIGHBOR_BOX_DEG, dow]
    );
    const scanMs = Date.now() - scanStart;
    if (scanMs >= SLOW_LOOKUP_MS) {
      const venueRows = r.rows.reduce((n, row) => n + row.cnt, 0);
      noteSlow('box', `slow neighbour box scan: ${scanMs} ms for ${venueRows} baseline rows in ${r.rows.length} slots`);
    }
    const byDowHour = new Map();
    for (const row of r.rows) {
      byDowHour.set(`${row.dow}_${row.hour}`, {
        cnt: row.cnt,
        sum: parseFloat(row.sum_bl) || 0,
      });
    }
    const day = { ts: Date.now(), byDowHour };
    const entry = neighborCache.get(key) || { byDow: new Map() };
    entry.byDow.set(dow, day);
    boundedSet(neighborCache, key, entry);
    return day;
  } catch {
    return null;
  }
}

// `userId` (optional) is the account a cache MISS is charged to — see the R4-I2 block
// above.
async function getNeighborActivity(placeId, lat, lng, dayOfWeek, hour, userId) {
  const none = { count: 0, mean: 0 };
  if (!pool || !hasCoordinates(lat, lng)) return none;
  // The key IS the box. Query on the bucketed coordinates so the cached entry
  // is a function of nothing else.
  const bLat = (+lat).toFixed(3);
  const bLng = (+lng).toFixed(3);
  const key = `${bLat}_${bLng}`;
  const dow = Number(dayOfWeek);
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) return none;
  let day = neighborCache.get(key)?.byDow.get(dow);
  if (!day || Date.now() - day.ts >= NEIGHBOR_CACHE_TTL) {
    // Nineteen of the twenty callers on one bucket and weekday await the same promise and
    // are charged nothing, because the gate lives on the far side of this check.
    const flight = `${key}_${dow}`;
    const inflight = neighborInflight.get(flight);
    if (inflight) {
      day = await inflight;
    } else {
      const pending = scanNeighborBox(key, bLat, bLng, dow, userId);
      neighborInflight.set(flight, pending);
      try {
        day = await pending;
      } finally {
        neighborInflight.delete(flight);
      }
    }
    if (!day) return none;
  }

  const slot = day.byDowHour.get(`${dow}_${hour}`);
  if (!slot || slot.cnt <= 0) return none;

  // Take self back out, the way add_neighbor_features does.
  const self = await getSelfBaselines(placeId, userId);
  const inBox = !!self
    && Math.abs(self.lat - Number(bLat)) <= NEIGHBOR_BOX_DEG
    && Math.abs(self.lng - Number(bLng)) <= NEIGHBOR_BOX_DEG;
  const own = inBox ? self.byDowHour.get(`${dayOfWeek}_${hour}`) : undefined;

  const count = Math.max(0, slot.cnt - (own === undefined ? 0 : 1));
  if (count === 0) return none;
  const mean = Math.max(0, Math.min(100, (slot.sum - (own || 0)) / count));
  return { count, mean };
}

// services/weatherService.js returns null when it has no reading — that is its
// documented FAILURE CONTRACT, and the rule engine reads it honestly:
// getWeatherFactor contributes 0, 'weather' is left out of dataSourcesUsed, and
// confidence drops by the 15 points a live reading is worth. This file did the
// opposite: `weather?.temp ?? 20`. weatherService fetches units=imperial, and
// every training row was collected through that same function, so 20 meant
// 20°F. Every prediction made during a weather outage was told the venue was
// below freezing, which is exactly the confident-wrong-number failure the
// feature-parity gate exists to prevent — and it shipped on the ML path, the
// one that actually serves.

function hasTempReading(weather) {
  const t = weather?.temp ?? weather?.temperature;
  return typeof t === 'number' && Number.isFinite(t);
}

// Mean of the whole norms table = prepare_features' `global_mean`, the value it fills an
// unseen latitude band / month with.
let tempNormMean = { src: null, value: null };
function globalTempNorm() {
  const norms = (metadata && metadata.temp_norms) || {};
  if (tempNormMean.src === norms) return tempNormMean.value;
  const vals = Object.values(norms).map(Number).filter(Number.isFinite);
  const value = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  tempNormMean = { src: norms, value };
  return value;
}

// Latent — no live caller produces an out-of-vocab category today — which is exactly why
// it must not wait to be found live.
let catBaselineMean = { src: null, value: null };
function categoryGlobalMean(meta) {
  const m = meta || metadata || {};
  const explicit = Number(m.category_global_mean);
  if (Number.isFinite(explicit)) return explicit;
  const table = m.category_baselines || {};
  if (catBaselineMean.src === table) return catBaselineMean.value;
  const vals = Object.values(table).map(Number).filter(Number.isFinite);
  const value = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  catBaselineMean = { src: table, value };
  return value;
}

// The training run's climatology for this venue: same 5-degree latitude banding as
// prepare_features.add_climate_anomaly, same global-mean fallback.
function climateNorm(lat, month) {
  const exact = monthClimateNorm(lat, month);
  if (exact != null) return exact;
  return globalTempNorm();
}

function monthClimateNorm(lat, month) {
  const norms = (metadata && metadata.temp_norms) || {};
  const band = Math.round((Number(lat) || 0) / 5) * 5;
  const exact = Number(norms[`${band}_${month}`]);
  return Number.isFinite(exact) ? exact : null;
}

// The temperature to hand the model: the real reading, else the climatology.
function tempForFeature(weather, lat, month) {
  if (hasTempReading(weather)) return weather.temp ?? weather.temperature;
  const norm = climateNorm(lat, month);
  return Number.isFinite(norm) ? norm : null;
}

// last_live_age_h that reading's lag in hours (1..NOWCAST_MAX_LAG_HOURS),
// LIVE_MISSING_AGE_H when there is none.
const LIVE_FEATURE_NAMES = Object.freeze(['last_live_dev', 'last_live_age_h', 'recent_offset', 'recent_offset_n', 'curve_prev_hour']);
const LIVE_MISSING_AGE_H = 99;

function artifactFeatureNames(meta) {
  return meta && Array.isArray(meta.feature_names) ? meta.feature_names : [];
}

function artifactReadsLiveFeatures(meta = metadata) {
  const names = artifactFeatureNames(meta);
  return LIVE_FEATURE_NAMES.some((n) => names.includes(n));
}

// An artifact that takes the trailing offset as an input has already decided how much of
// it to use, so the fixed post-hoc add (DEVIATION_WEIGHT) would count it twice.
function artifactLearnsOffset(meta = metadata) {
  return artifactFeatureNames(meta).includes('recent_offset');
}

// `entry` is recentDeviationEntry's answer read with its readings (or the replay's copy
// of it): { readings, offsetReadings, fresh }.
function liveFeatureValues(entry, targetSlot, baseline, curvePrevHour) {
  const pick = entry ? pickNowcastReading(entry.readings, targetSlot) : null;
  const off = entry && entry.fresh ? trailingOffsetBefore(entry.offsetReadings, targetSlot) : null;
  const base = Number(baseline);
  const prev = Number(curvePrevHour);
  return {
    last_live_dev: pick ? pick.value - (Number.isFinite(base) ? base : 0) : 0,
    last_live_age_h: pick ? pick.lagHours : LIVE_MISSING_AGE_H,
    recent_offset: off ? off.offset : 0,
    recent_offset_n: off ? off.readings : 0,
    curve_prev_hour: Number.isFinite(prev) ? prev : 0,
  };
}
const LIVE_FEATURE_DEFAULTS = Object.freeze(liveFeatureValues(null, null, 0, 0));

// Whether the values liveFeatureValues handed the graph hold anything read from the
// venue's live readings, in a feature the artifact lists.
function liveFeaturesUsedReadings(live, meta = metadata) {
  if (!live) return false;
  const names = artifactFeatureNames(meta);
  const reading = live.last_live_age_h !== LIVE_MISSING_AGE_H
    && (names.includes('last_live_dev') || names.includes('last_live_age_h'));
  const offset = live.recent_offset_n > 0
    && (names.includes('recent_offset') || names.includes('recent_offset_n'));
  return reading || offset;
}

// prepare_features.add_sports_features builds six columns from train/sports_events.csv,
// which exportSportsEvents.js writes from ml_sports_events (migration 057).
const SPORTS_DIST_CAP_KM = 60.0;
const SPORTS_LOCAL_KM = 60.0;
const SPORTS_HOME_NEAR_KM = 10.0;
const SPORTS_FEATURE_NAMES = Object.freeze(['sports_game_today', 'sports_games_count', 'sports_evening_game',
  'sports_home_game_today', 'sports_home_dist_km', 'sports_home_within_10km']);
const SPORTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SPORTS_FAILURE_TTL_MS = 60 * 1000;
const SPORTS_SQL = `SELECT is_home, event_local_date::text AS event_local_date,
       event_local_time::text AS event_local_time, venue_lat, venue_lon
  FROM ml_sports_events
 WHERE event_local_date IS NOT NULL`;
let sportsCache = null;     // { table, ts, ttl }
let sportsInflight = null;

function artifactReadsSportsFeatures(meta = metadata) {
  const names = artifactFeatureNames(meta);
  return SPORTS_FEATURE_NAMES.some((n) => names.includes(n));
}

const sportsHome = (v) => v === true || v === 1 || v === '1' || v === 't' || v === 'true';
const sportsCoord = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

// ml_sports_events rows (or the CSV's) -> the lookup sportsFeatureValues reads.
function buildSportsTable(rows) {
  const arenas = [];
  const arenaIndex = new Map();
  for (const r of rows || []) {
    const la = sportsCoord(r.venue_lat);
    const lo = sportsCoord(r.venue_lon);
    if (!sportsHome(r.is_home) || Number.isNaN(la) || Number.isNaN(lo)) continue;
    const key = `${la},${lo}`;
    if (!arenaIndex.has(key)) { arenaIndex.set(key, arenas.length); arenas.push([la, lo]); }
  }
  const byDate = new Map();
  for (const r of rows || []) {
    const date = r.event_local_date == null ? '' : String(r.event_local_date);
    if (!date) continue;
    if (!byDate.has(date)) byDate.set(date, { count: 0, evening: 0, home: new Set() });
    const d = byDate.get(date);
    d.count += 1;
    const t = r.event_local_time == null ? '' : String(r.event_local_time);
    const hour = /^\d\d/.test(t) ? Number(t.slice(0, 2)) : -1;
    if (hour >= 17 && hour <= 23) d.evening = 1;
    const la = sportsCoord(r.venue_lat);
    const lo = sportsCoord(r.venue_lon);
    if (sportsHome(r.is_home) && !Number.isNaN(la) && !Number.isNaN(lo)) {
      const idx = arenaIndex.get(`${la},${lo}`);
      if (idx !== undefined) d.home.add(idx);
    }
  }
  return { arenas, byDate };
}

// numpy's haversine in prepare_features, in the same order of operations.
function sportsDistanceKm(lat, lng, aLat, aLng) {
  const rad = Math.PI / 180;
  const latR = lat * rad;
  const lngR = lng * rad;
  const aLatR = aLat * rad;
  const aLngR = aLng * rad;
  const h = Math.sin((aLatR - latR) / 2) ** 2
    + Math.cos(latR) * Math.cos(aLatR) * Math.sin((aLngR - lngR) / 2) ** 2;
  return 2 * 6371.0 * Math.asin(Math.sqrt(h));
}

function sportsFeatureValues(table, lat, lng, dateStr) {
  const out = {
    sports_game_today: 0,
    sports_games_count: 0,
    sports_evening_game: 0,
    sports_home_game_today: 0,
    sports_home_dist_km: SPORTS_DIST_CAP_KM,
    sports_home_within_10km: 0,
  };
  if (!table || !dateStr || !table.byDate.has(dateStr)) return out;
  const la = Number(lat);
  const lo = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || table.arenas.length === 0) return out;
  const dist = table.arenas.map(([a, b]) => sportsDistanceKm(la, lo, a, b));
  const nearest = dist.reduce((m, d) => (Number.isNaN(d) ? m : Math.min(m, d)), Infinity);
  if (!(nearest <= SPORTS_LOCAL_KM)) return out;
  const info = table.byDate.get(dateStr);
  out.sports_game_today = 1;
  out.sports_games_count = info.count;
  out.sports_evening_game = info.evening;
  if (info.home.size > 0) {
    let d = Infinity;
    for (const i of info.home) if (!Number.isNaN(dist[i])) d = Math.min(d, dist[i]);
    out.sports_home_game_today = 1;
    out.sports_home_dist_km = Math.min(d === Infinity ? SPORTS_DIST_CAP_KM : d, SPORTS_DIST_CAP_KM);
  }
  out.sports_home_within_10km = out.sports_home_game_today === 1 && out.sports_home_dist_km <= SPORTS_HOME_NEAR_KM ? 1 : 0;
  return out;
}

async function getSportsTable() {
  if (!pool) return null;
  if (sportsCache && Date.now() - sportsCache.ts < sportsCache.ttl) return sportsCache.table;
  if (sportsInflight) return sportsInflight;
  sportsInflight = pool.query(SPORTS_SQL)
    .then(({ rows }) => {
      const table = buildSportsTable(rows);
      sportsCache = { table, ts: Date.now(), ttl: SPORTS_CACHE_TTL_MS };
      return table;
    })
    .catch((err) => {
      console.error('[MLPredictor] Sports schedule read failed; serving no-game values:', err.message);
      sportsCache = { table: null, ts: Date.now(), ttl: SPORTS_FAILURE_TTL_MS };
      return null;
    })
    .finally(() => { sportsInflight = null; });
  return sportsInflight;
}

function buildFeatureMap(venue, weather, timestamp, eventData, feedback, baseline, neighbors, context = null) {
  const ts = timestamp ? new Date(timestamp) : new Date();
  const dayOfWeek = ts.getDay(); // 0=Sun
  const hour = ts.getHours();
  const dateStr = `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')}`;
  const month = ts.getMonth() + 1;

  // Determine season
  let season;
  if (month >= 3 && month <= 5) season = 'spring';
  else if (month >= 6 && month <= 8) season = 'summer';
  else if (month >= 9 && month <= 11) season = 'fall';
  else season = 'winter';

  const types = venue.types || [];
  const rating = venue.rating || metadata.median_rating || 4.0;
  const priceLevel = venue.price_level != null ? venue.price_level : (metadata.median_price_level || 2);
  // Filled the way the loaded model was trained, which is not the same answer forever.
  const reviewCount = venue.user_ratings_total
    ?? venue.review_count
    ?? (metadata.median_review_count ?? 0);

  // Coordinates. this read only venue.latitude/venue.lat, and NOT ONE
  // live caller sets those — routes/crowd.js, routes/ai.js, routes/badge.js and
  // routes/publicCrowd.js all shape a venue as `{ location: { latitude,
  // longitude } }`, which is also what predictBusyness itself reads. So every
  // live prediction built its features at lat/lng 0,0: astronomy ran on the
  // equator, the temperature anomaly looked up latitude band 0, and
  // specialNightContext returned all-zeros because 0,0 is nowhere near a
  // training city — i.e. the v2.5 special-night features, the headline of the
  // shipped model, were dead on every request while the training rows carried
  // real coordinates. Read the same place the predictor does, then fall back.
  const lat = venue.location?.latitude ?? venue.latitude ?? venue.lat ?? 0;
  const lng = venue.location?.longitude ?? venue.longitude ?? venue.lng ?? 0;

  // Weather — accept BOTH naming styles.
  const temp = tempForFeature(weather, lat, month);
  const humidity = weather?.humidity ?? 50;      // prepare_features: fillna(50)
  const windSpeed = weather?.wind_speed ?? weather?.windSpeed ?? 0; // fillna(0)
  const isRaining = (weather?.is_raining ?? weather?.isRaining) ? 1 : 0; // fillna(0)
  const weatherCode = weather?.weather_condition_code || weather?.conditionId || weather?.id || null;
  const weatherGroup = groupWeatherCode(weatherCode);

  // Map venue category
  const categoryMap = metadata.category_encoding || {};
  const venueCategory = venue.venue_category || venue.category || guessCategory(types);
  const categoryEncoded = categoryMap[venueCategory] ?? -1;

  const isWeekend = (dayOfWeek === 0 || dayOfWeek === 6) ? 1 : 0;
  const isFriSatNight = ((dayOfWeek === 5 || dayOfWeek === 6) && hour >= 18) ? 1 : 0;
  const isLunch = (hour >= 11 && hour <= 13) ? 1 : 0;
  const isDinner = (hour >= 17 && hour <= 21) ? 1 : 0;
  const isLateNight = (hour >= 22 || hour <= 3) ? 1 : 0;
  const isMorning = (hour >= 6 && hour <= 10) ? 1 : 0;

  // Event data (from live Ticketmaster lookup).
  const ev = eventData || {};
  const eventsUnobserved = ev.observed === false;
  const hasEvent = (!eventsUnobserved && ev.hasEvent) ? 1 : 0;
  const nearestAttendance = eventsUnobserved ? 0 : (ev.nearestAttendance || 0);
  const totalEvents = eventsUnobserved ? 0 : (ev.totalEvents || 0);
  const totalAttendance = eventsUnobserved ? 0 : (ev.totalAttendance || 0);
  const nearestDistance = eventsUnobserved ? 0 : (ev.nearestDistance || 0);
  const nearestType = eventsUnobserved ? null : (ev.nearestType || null);
  const isBar = (venueCategory === 'bar' || venueCategory === 'nightclub') ? 1 : 0;

  // Build feature dict
  const features = {
    day_of_week: dayOfWeek,
    hour: hour,
    month: month,
    is_holiday: isHoliday(dateStr) ? 1 : 0,
    is_school_break: isSchoolBreak(dateStr) ? 1 : 0,
    // v2.5 special-night features — only consumed when the loaded model's
    // metadata.feature_names includes them (older models ignore extra keys)
    ...specialNightContext(lat, lng, dateStr),
    price_level: priceLevel,
    rating: rating,
    review_count: reviewCount,
    temperature: temp,
    humidity: humidity,
    wind_speed: windSpeed,
    is_raining: isRaining,
    hour_sin: Math.sin(2 * Math.PI * hour / 24),
    hour_cos: Math.cos(2 * Math.PI * hour / 24),
    month_sin: Math.sin(2 * Math.PI * month / 12),
    month_cos: Math.cos(2 * Math.PI * month / 12),
    dow_sin: Math.sin(2 * Math.PI * dayOfWeek / 7),
    dow_cos: Math.cos(2 * Math.PI * dayOfWeek / 7),
    is_weekend: isWeekend,
    is_friday_saturday_night: isFriSatNight,
    is_lunch_hour: isLunch,
    is_dinner_hour: isDinner,
    is_late_night: isLateNight,
    is_morning: isMorning,
    season_spring: season === 'spring' ? 1 : 0,
    season_summer: season === 'summer' ? 1 : 0,
    season_fall: season === 'fall' ? 1 : 0,
    season_winter: season === 'winter' ? 1 : 0,
    venue_category_encoded: categoryEncoded,
    log_review_count: Math.log(reviewCount + 1),
    rain_x_weekend: isRaining * isWeekend,
    rain_x_dinner: isRaining * isDinner,
    cold_outdoor: (Number.isFinite(temp) && temp < 41 && weatherGroup === 'clear') ? 1 : 0,
    // Baseline + freshness — venue-specific if available, category fallback otherwise
    baseline_busyness: baseline || 0,
    // Number.isFinite instead of `||` so a legitimate 0.0 table entry is a value, not a
    // miss — training's fillna only fills NaN.
    category_baseline: (() => {
      const v = Number((metadata.category_baselines || {})[`${venueCategory}_${dayOfWeek}_${hour}`]);
      if (Number.isFinite(v)) return v;
      const fill = categoryGlobalMean(metadata);
      return Number.isFinite(fill) ? fill : 0;
    })(),
    refined_category_baseline: (() => {
      const pt = priceLevel >= 2 ? 1 : 0;
      const pop = rating >= 4.3 ? 1 : 0;
      const refined = Number((metadata.refined_baselines || {})[`${venueCategory}_${pt}_${pop}_${dayOfWeek}_${hour}`]);
      if (Number.isFinite(refined)) return refined;
      const cat = Number((metadata.category_baselines || {})[`${venueCategory}_${dayOfWeek}_${hour}`]);
      if (Number.isFinite(cat)) return cat;
      const fill = categoryGlobalMean(metadata);
      return Number.isFinite(fill) ? fill : 0;
    })(),
    has_venue_baseline: baseline > 0 ? 1 : 0,
    is_realtime: 1, // live predictions are always "realtime" quality
    // Event features
    has_nearby_event: hasEvent,
    nearest_event_attendance: nearestAttendance,
    log_nearest_event_attendance: Math.log(nearestAttendance + 1),
    nearest_event_distance_km: nearestDistance,
    total_nearby_events: totalEvents,
    total_nearby_attendance: totalAttendance,
    log_total_nearby_attendance: Math.log(totalAttendance + 1),
    large_event_nearby: nearestAttendance > 5000 ? 1 : 0,
    event_x_weekend: hasEvent * isWeekend,
    event_x_dinner: hasEvent * isDinner,
    event_x_bar: hasEvent * isBar,
    etype_music: nearestType === 'music' ? 1 : 0,
    etype_sports: nearestType === 'sports' ? 1 : 0,
    etype_arts: nearestType === 'arts' ? 1 : 0,
    etype_family: nearestType === 'family' ? 1 : 0,
    etype_other: nearestType === 'other' ? 1 : 0,
    // User feedback features
    avg_user_crowd: feedback?.avgCrowd || 0,
    log_user_feedback_count: Math.log((feedback?.count || 0) + 1),
    has_user_feedback: (feedback?.count > 0) ? 1 : 0,
    // Match the checked-in model's training distribution: only models whose metadata
    // declares mapped semantics get the mapped feature (see getUserFeedback).
    avg_prediction_error: (metadata.feedback_error_semantics === 'mapped'
      ? feedback?.avgErrorMapped
      : feedback?.avgErrorLegacy) || 0,
    // v2.4 features (older models simply don't list these in feature_names)
    ...astronomyFeatures(lat, month, hour),
    ...(() => {
      // monthClimateNorm, NOT climateNorm, and the difference is nine months of the year.
      const norm = monthClimateNorm(lat, month);
      const anomaly = Number.isFinite(norm) && Number.isFinite(temp)
        ? Math.max(-25, Math.min(25, temp - norm))
        : 0;
      return {
        temp_anomaly: anomaly,
        is_warm_anomaly_evening: (anomaly > 5 && hour >= 17) ? 1 : 0,
      };
    })(),
    log_neighbor_count: Math.log1p(neighbors?.count || 0),
    neighbor_baseline_same_hour: neighbors?.mean || 0,
  };

  // Weather group one-hot
  const weatherGroups = ['clear', 'few_clouds', 'cloudy', 'light_rain', 'heavy_rain',
    'snow', 'thunderstorm', 'other', 'unknown'];
  for (const g of weatherGroups) {
    features[`weather_${g}`] = weatherGroup === g ? 1 : 0;
  }

  // Google types one-hot — ONLY THE FIRST THREE TYPES, because that is all the training
  // corpus has.
  const trainedTypes = types.slice(0, 3);
  const topTypes = metadata.top_google_types || [];
  for (const t of topTypes) {
    features[`gtype_${t}`] = trainedTypes.includes(t) ? 1 : 0;
  }

  // The live and sports families (the two blocks above buildFeatureMap).
  Object.assign(features, LIVE_FEATURE_DEFAULTS, context && context.live ? context.live : null,
    sportsFeatureValues(context && context.sports ? context.sports : null, lat, lng, dateStr));

  return features;
}

function buildFeatureVector(venue, weather, timestamp, eventData, feedback, baseline, neighbors, context = null) {
  const features = buildFeatureMap(venue, weather, timestamp, eventData, feedback, baseline, neighbors, context);
  // Build ordered array matching feature_names — the model consumes POSITIONS,
  // so this ordering is the entire train/inference contract.
  return orderFeatureVector(features, metadata.feature_names || []);
}

// The map, laid out in the order one graph consumes it. The single head passes
// metadata.feature_names; each head of a two-head artifact passes its own list.
function orderFeatureVector(features, featureNames) {
  const vector = new Float32Array(featureNames.length);
  for (let i = 0; i < featureNames.length; i++) {
    // `features[name] || 0` only screened FALSY garbage. A non-numeric
    // STRING is truthy, and Float32Array assignment coerces it — so a venue
    // shaped from request-body fields (routes/crowd.js POST /batch scores
    // exactly those) with rating: 'abc' or price_level: 'x' put literal NaN
    // into the tensor. Number() first, then the finite check: every valid
    // input coerces to the same value the typed array would have produced,
    // and everything else zero-fills like any other absent feature.
    const value = Number(features[featureNames[i]]);
    vector[i] = Number.isFinite(value) ? value : 0;
  }
  return vector;
}

// Returns the list of metadata feature_names that buildFeatureMap does NOT produce (empty
// list = healthy).
function missingFeatureNames(meta) {
  const probeVenue = {
    place_id: 'probe', types: ['restaurant'], rating: 4.0, price_level: 2,
    user_ratings_total: 10, latitude: 40.7, longitude: -74.0,
  };
  const probeWeather = { temp: 20, humidity: 50, windSpeed: 2, isRaining: false, conditionId: 800 };
  const probeEvents = {
    hasEvent: true, nearestAttendance: 100, totalEvents: 1, totalAttendance: 100,
    nearestType: 'music', nearestDistance: 1, nearestName: 'probe',
  };
  const probeFeedback = { avgCrowd: 2, count: 1, avgErrorMapped: 0, avgErrorLegacy: 0 };
  const map = buildFeatureMap(probeVenue, probeWeather, new Date(), probeEvents,
    probeFeedback, 50, { count: 1, mean: 50 });
  return (meta.feature_names || []).filter(name => !(name in map));
}

function guessCategory(types) {
  if (!types || !types.length) return 'restaurant';
  if (types.includes('night_club')) return 'nightclub';
  if (types.includes('bar') || types.includes('pub')) return 'bar';
  if (types.includes('cafe') || types.includes('coffee_shop')) return 'cafe';
  if (types.includes('gym') || types.includes('fitness_center')) return 'gym';
  if (types.includes('shopping_mall')) return 'mall';
  if (types.includes('museum')) return 'museum';
  if (types.includes('movie_theater')) return 'movie_theater';
  if (types.includes('fast_food_restaurant') || types.includes('meal_takeaway')) return 'fast_food';
  if (types.includes('bakery') || types.includes('ice_cream_shop')) return 'dessert';
  if (types.includes('brewery')) return 'brewery';
  // config.js assigns 'entertainment' to bowling alleys, arcades and amusement
  // parks, so those three are what may claim it here and nothing wider.
  if (types.includes('bowling_alley') || types.includes('amusement_park')
      || types.includes('video_arcade')) return 'entertainment';
  // Checked after amusement_park on purpose: Google returns 'park' on many
  // amusement parks, and config.js counted those as entertainment.
  if (types.includes('park') || types.includes('national_park')
      || types.includes('state_park')) return 'park';
  return 'restaurant';
}


// `options.userId` — the authenticated account this prediction is being served to, when
// there is one.
const DELTA_CLAMP_LO = -50;
const DELTA_CLAMP_HI = 50;
const EXTREMES_PUSH_LOW = 25;
const EXTREMES_PUSH_HIGH = 65;
function reconstructScore(rawDelta, baseline) {
  const clampedDelta = Math.max(DELTA_CLAMP_LO, Math.min(DELTA_CLAMP_HI, rawDelta));
  let score = Math.max(0, Math.min(100, Math.round(baseline + clampedDelta)));
  if (score < EXTREMES_PUSH_LOW) score = Math.max(0, score - 1);
  else if (score > EXTREMES_PUSH_HIGH) score = Math.min(100, score + 1);
  return score;
}

// The map is ON unless CROWD_QMAP_ENABLED=false, which remains the instant kill switch.
const QMAP_FITTED_ON = '2.6.0-starling';
// x = published score (the quantile grid of what we publish), y = actual busyness at the
// same quantile.
const QMAP_X = [0, 5, 8, 10, 12, 14, 16, 18, 20, 21, 23, 25, 27, 28, 29, 31, 32,
  34, 35, 36, 37, 39, 40, 42, 43, 45, 46, 48, 50, 51, 53, 55, 58, 60, 63, 67, 70,
  74, 80, 89];
const QMAP_Y = [0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 10, 10, 10, 15, 15, 20, 20, 25, 25,
  30, 30, 35, 40, 40, 45, 50, 55, 55, 60, 65, 70, 75, 80, 85, 95, 100, 100, 100,
  100, 100];

// The measurement of the MAPPED number, carried next to the map so the confidence field
// can stop quoting a figure that describes the unmapped one.
const QMAP_MEASURED = Object.freeze({
  within10: 29.22,
  within15: 36.42,
  within15Unmapped: 30.12,
  mae: 33.13,
  rows: 46101,
  population: 'holdout gate slice, prequential forward window (fit <= 2026-03-28, scored 2026-03-29..05-18)',
});

function qmapEnabled() {
  // 'false' is the kill switch; any other value, including unset, serves the mapped
  // number.
  return String(process.env.CROWD_QMAP_ENABLED || '').toLowerCase() !== 'false';
}

// np.interp semantics, deliberately: constant extrapolation at both ends, linear between
// knots.
function applyScoreQuantileMap(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return score;
  const n = QMAP_X.length;
  if (score <= QMAP_X[0]) return Math.max(0, Math.min(100, Math.round(QMAP_Y[0])));
  if (score >= QMAP_X[n - 1]) return Math.max(0, Math.min(100, Math.round(QMAP_Y[n - 1])));
  let hi = 1;
  while (hi < n - 1 && QMAP_X[hi] < score) hi += 1;
  const lo = hi - 1;
  const span = QMAP_X[hi] - QMAP_X[lo];
  const t = span === 0 ? 0 : (score - QMAP_X[lo]) / span;
  const mapped = QMAP_Y[lo] + t * (QMAP_Y[hi] - QMAP_Y[lo]);
  return Math.max(0, Math.min(100, Math.round(mapped)));
}

// Both change the arithmetic that turns a venue's curve into the number on
// the card, for exactly the venue-hours the model path serves, and for no
// others: every rule-engine exit above them (no model loaded, no baseline, no
// weather norm, an exception) answers exactly as it does with both off. With
// both off the served number, its confidence and every field of the response
// are what they were before either switch existed; __tests__/mlServeModes
// .test.js pins that value for value against numbers recorded from the code
// before this block was written.
const SERVE_MODES = Object.freeze(['model', 'curve_offset', 'model_when_fresh']);
let unknownServeModeLogged = false;

function serveMode() {
  const raw = String(process.env.CROWD_SERVE_MODE || '').trim().toLowerCase();
  if (raw === '' || raw === 'model') return 'model';
  if (raw === 'curve_offset') return 'curve_offset';
  if (raw === 'model_when_fresh') return 'model_when_fresh';
  if (!unknownServeModeLogged) {
    unknownServeModeLogged = true;
    console.warn(`[MLPredictor] CROWD_SERVE_MODE=${JSON.stringify(process.env.CROWD_SERVE_MODE)} is not one of ${SERVE_MODES.join(', ')}; serving 'model'.`);
  }
  return 'model';
}

// 'true' and nothing else, in any case. A switch that is off by default must
// not be turned on by a typo, so '1', 'yes' and 'on' are all off.
function nowcastEnabled() {
  return String(process.env.CROWD_NOWCAST_ENABLED || '').trim().toLowerCase() === 'true';
}

// The trailing offset's weight in curve_offset mode.
const CURVE_OFFSET_WEIGHT = 0.85;

// Half a day also keeps one night's reading out of the next day's afternoon.
const NOWCAST_MAX_LAG_HOURS = 12;

// How many of a venue's newest readings the builder stores.
const NOWCAST_READINGS_KEPT = 3;

// Fitted by mean absolute error over 0..1 in steps of 0.05, bucket by bucket.
const NOWCAST_MODEL_FITTED_ON = '2.6.0-starling';
const NOWCAST_WEIGHTS = Object.freeze({
  curve_offset: Object.freeze({ 1: 1.0, 2: 0.0, 3: 0.0, 4: 0.0 }),
  model_qmap: Object.freeze({ 1: 1.0, 2: 1.0, 3: 0.55, 4: 0.15 }),
  model: Object.freeze({ 1: 1.0, 2: 0.9, 3: 0.3, 4: 0.0 }),
});

// A figure measured on different arithmetic would describe a number nobody is shown.
const SERVE_MEASURED_POPULATION = 'live readings 2026-09-09..10-08 (Philadelphia, Lehigh and Miami, read-only production export of 2026-10-08); model-mode weights fitted on 2026-09-01..05, curve_offset weights chosen on this window';
const SERVE_MEASURED = Object.freeze({
  curveOffset: Object.freeze({ within15: 42.7, rows: 119939 }),
  // Per base and lag bucket, on the scored readings the nowcast moved. A
  // bucket whose weight is zero never moves a number, so it carries no figure.
  nowcast: Object.freeze({
    curve_offset: Object.freeze({ 1: { within15: 83.0, rows: 57900 }, 2: null, 3: null, 4: null }),
    model_qmap: Object.freeze({ 1: { within15: 83.0, rows: 57900 }, 2: { within15: 42.2, rows: 14778 }, 3: { within15: 35.8, rows: 7794 }, 4: { within15: 39.5, rows: 12285 } }),
    model: Object.freeze({ 1: { within15: 83.0, rows: 57900 }, 2: { within15: 40.4, rows: 14778 }, 3: { within15: 36.1, rows: 7794 }, 4: null }),
  }),
});

// The headline for the configuration as a whole, as opposed to SERVE_MEASURED's
// per-number within-15.
const SERVED_ACCURACY = Object.freeze(require('./servedAccuracy.json'));
function servedAccuracyHeadline() {
  return serveMode() === 'curve_offset' && nowcastEnabled() ? SERVED_ACCURACY : null;
}

// The venue-local slot a timestamp names: days since the epoch of its local date, times
// 24, plus its local hour.
function venueSlotOf(ts) {
  const d = ts instanceof Date ? ts : new Date(ts);
  const ms = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Number.isFinite(ms) ? Math.round(ms / 86400000) * 24 + d.getHours() : null;
}

function nowcastBucket(lagHours) {
  if (!Number.isInteger(lagHours) || lagHours < 1 || lagHours > NOWCAST_MAX_LAG_HOURS) return null;
  return lagHours >= 4 ? 4 : lagHours;
}

// The newest stored reading from a slot strictly before the one being scored, or null.
function pickNowcastReading(readings, targetSlot) {
  if (!Array.isArray(readings) || !Number.isInteger(targetSlot)) return null;
  for (const r of readings) {
    if (!r || !Number.isInteger(r.slot) || r.slot >= targetSlot) continue;
    const lagHours = targetSlot - r.slot;
    const bucket = nowcastBucket(lagHours);
    return bucket === null ? null : { ...r, lagHours, bucket };
  }
  return null;
}

// Whether a reading is fresh, for CROWD_SERVE_MODE=model_when_fresh: whether rule (b)'s
// nowcast would carry it.
function isFreshReading(pick) {
  return Boolean(pick) && NOWCAST_WEIGHTS.curve_offset[pick.bucket] > 0;
}

// Which weight table a number's base arithmetic takes, or null when none fits
// it (a model other than the one the model tables were fitted on).
function nowcastBaseKey(curveOffset, qmapApplied, modelVersion) {
  if (curveOffset) return 'curve_offset';
  if ((modelVersion || '') !== NOWCAST_MODEL_FITTED_ON) return null;
  return qmapApplied ? 'model_qmap' : 'model';
}

function curveOffsetScore(baseline, dev) {
  const level = Math.max(0, Math.min(100, Math.round(Number(baseline) || 0)));
  if (!dev || !Number.isFinite(dev.offset)) return level;
  return Math.max(0, Math.min(100, Math.round(level + CURVE_OFFSET_WEIGHT * dev.offset)));
}

// The nowcast step: `score` is the base number, `pick` a pickNowcastReading answer.
function applyNowcast(score, pick, baseKey) {
  if (!pick || !baseKey || !NOWCAST_WEIGHTS[baseKey]) return null;
  const weight = NOWCAST_WEIGHTS[baseKey][pick.bucket];
  if (!(weight > 0)) return null;
  const blended = Math.max(0, Math.min(100, Math.round(score + weight * (pick.value - score))));
  return {
    score: blended,
    base: baseKey,
    lagHours: pick.lagHours,
    bucket: pick.bucket,
    weight,
    reading: pick.value,
    readingSlot: { date: pick.date, hour: pick.hour },
    observedAt: pick.observedAt,
    moved: blended - score,
  };
}

// No figure on real readings exists for either arithmetic.
const SWITCHED_UNMEASURED = Object.freeze({ unmeasured: true });

// `monthSupport` and `zeroCurve` are CROWD_MONTH_SUPPORT's and CROWD_ZERO_CURVE_MODEL's
// account of this number (monthReachesNumber; the zero-curve hour).
function switchedMeasurement(curveOffset, nowcast, { monthSupport = false, zeroCurve = false } = {}) {
  if (zeroCurve || monthSupport) return SWITCHED_UNMEASURED;
  if (nowcast) {
    const m = SERVE_MEASURED.nowcast[nowcast.base] && SERVE_MEASURED.nowcast[nowcast.base][nowcast.bucket];
    if (!m) return null;
    return {
      percent: m.within15,
      metric: `within_15_nowcast_${nowcast.base}_lag${nowcast.bucket === 4 ? '4plus' : nowcast.bucket}`,
      population: SERVE_MEASURED_POPULATION,
      rows: m.rows,
    };
  }
  if (curveOffset) {
    return {
      percent: SERVE_MEASURED.curveOffset.within15,
      metric: 'within_15_curve_offset',
      population: SERVE_MEASURED_POPULATION,
      rows: SERVE_MEASURED.curveOffset.rows,
    };
  }
  return null;
}

// The version string a served number carries: the artifact's own, plus one qualifier per
// switch that changed THIS number.
function servedModelVersion(version, curveOffset, nowcast, { monthSupport = false, zeroCurve = false } = {}) {
  return `${version}${curveOffset ? '+curve_offset' : ''}${monthSupport ? '+month_support' : ''}`
    + `${zeroCurve ? '+zero_curve' : ''}${nowcast ? '+nowcast' : ''}`;
}

// The confidence figure for a number the model path served, and what it is allowed to
// claim.
function servedConfidence({ accuracy, qmapApplied, hasWeather, curveOffset, nowcast, monthSupport = false, zeroCurve = false, version, ladder }) {
  let confidence;
  let confidenceMeasurement;
  const switched = switchedMeasurement(curveOffset, nowcast, { monthSupport, zeroCurve });
  // The artifact's figure: measured on real readings where the table has one.
  const own = artifactFigure(accuracy, version);
  if (switched && !switched.unmeasured) {
    // The weather adjustment below exists because the MODEL runs on climatology without a
    // live reading.
    const modelContributes = !curveOffset && !(nowcast && nowcast.weight >= 1);
    const weatherPenalty = modelContributes && !hasWeather ? 15 : 0;
    confidence = Math.max(0, Math.round(switched.percent) - weatherPenalty);
    confidenceMeasurement = {
      status: 'measured',
      means: 'measured_accuracy',
      metric: switched.metric,
      population: switched.population,
      populationRows: switched.rows,
      measuredPercent: switched.percent,
      weatherPenalty,
    };
  } else if (!switched && own.status === 'measured') {
    // When the qmap is on, metadata's figure stops describing the published number.
    const served = qmapApplied
      ? {
        percent: QMAP_MEASURED.within15,
        metric: 'within_15_score_qmap',
        population: QMAP_MEASURED.population,
        rows: QMAP_MEASURED.rows,
      }
      : own;
    confidence = Math.round(served.percent);
    // Without a live reading the temperature in the vector is climatology, not evidence,
    // and the weather one-hot sits in 'unknown'.
    const weatherPenalty = hasWeather ? 0 : 15;
    confidence = Math.max(0, confidence - weatherPenalty);
    confidenceMeasurement = {
      status: 'measured',
      means: 'measured_accuracy',
      metric: served.metric,
      population: served.population,
      populationRows: served.rows,
      measuredPercent: served.percent,
      weatherPenalty,
    };
  } else {
    // UNMEASURED (every artifact exported before 2026-08-15, and since
    // 2026-11-27 a number a switch made whose only figure describes generated
    // readings, SWITCHED_UNMEASURED). The model still
    // runs and its per-venue baseline still answers; what it cannot do is
    // state a hit rate. The blend is not a substitute — it is the specific
    // wrong number this whole change exists to stop publishing — and 0 would
    // be a lie in the other direction, so `confidence` carries the only other
    // defined quantity in this system: crowdEngine's input-completeness
    // ladder, the SAME number and the SAME meaning the rule-engine path
    // publishes for this venue, which routes/crowd.js already labels
    // 'input_completeness'. It is not an accuracy and `means` says so.
    const ladderFigure = Number(ladder());
    confidence = Number.isFinite(ladderFigure) ? Math.max(0, Math.min(100, Math.round(ladderFigure))) : 0;
    confidenceMeasurement = {
      status: 'unmeasured',
      means: 'input_completeness',
      metric: 'venue_metadata_completeness',
      population: null,
      populationRows: null,
      measuredPercent: null,
      weatherPenalty: 0,
    };
  }
  return { confidence, confidenceMeasurement };
}

// Neither adds a weight or a curve.
const MONTH_SUPPORT = Object.freeze({
  '2.6.0-starling': Object.freeze([3, 4, 5]),
});
const ZERO_CURVE_FITTED_ON = '2.6.0-starling';

// On that replay the switch serves under it (ZERO_CURVE_ALSO_SERVES).
const ZERO_CURVE_ALSO_SERVES = Object.freeze(['2.8.0-starling', '3.0.0-starling']);
const ZERO_CURVE_ALSO_MEASURED = Object.freeze({
  '2.8.0-starling': Object.freeze({
    within15: 82.4,
    rows: 10759,
    readings: 'generated',
    population: 'readings 2026-11-12..11-25 at hours whose own curve row blends to zero (31 cities, read-only production export of 2026-11-25, the fourteen days held out of this artifact\'s training), generated by the data provider from its own weekly forecast and not measurements; answered by the model at baseline 0 and replayed with no reading inside four weeks visible',
  }),
  '3.0.0-starling': Object.freeze({
    within15: 39.9,
    rows: 1831,
    readings: 'real',
    population: 'real live readings 2026-09-29..10-12 in Philadelphia and Lehigh at hours whose stored curve is zero, out of this artifact\'s training; answered by the model at baseline 0 with no reading input',
  }),
});

// Whether the switch was replayed, and serves, under this artifact. Reads the
// serving list only, never the measured record above.
function zeroCurveMeasuredOn(version) {
  return version === ZERO_CURVE_FITTED_ON
    || (typeof version === 'string' && ZERO_CURVE_ALSO_SERVES.includes(version));
}

// 'true' and nothing else, in any case, like CROWD_NOWCAST_ENABLED.
function monthSupportEnabled() {
  return String(process.env.CROWD_MONTH_SUPPORT || '').trim().toLowerCase() === 'true';
}

function zeroCurveModelEnabled() {
  return String(process.env.CROWD_ZERO_CURVE_MODEL || '').trim().toLowerCase() === 'true';
}

// Pure; the caller reads the switch and the quantile map.
function monthSupportFor(meta, vector) {
  const months = meta ? MONTH_SUPPORT[meta.model_version || ''] : null;
  if (!months || !vector) return null;
  const names = meta.feature_names || [];
  const slots = { month: names.indexOf('month'), sin: names.indexOf('month_sin'), cos: names.indexOf('month_cos') };
  if (slots.month < 0 || months.includes(vector[slots.month])) return null;
  return { months, slots };
}

// The vector once per month, in MONTH_SUPPORT's order, one row after another.
function monthSupportBatch(vector, { months, slots }) {
  const width = vector.length;
  const batch = new Float32Array(width * months.length);
  months.forEach((m, k) => {
    const at = k * width;
    batch.set(vector, at);
    batch[at + slots.month] = m;
    if (slots.sin >= 0) batch[at + slots.sin] = Math.sin(2 * Math.PI * m / 12);
    if (slots.cos >= 0) batch[at + slots.cos] = Math.cos(2 * Math.PI * m / 12);
  });
  return batch;
}

// The mean of the first `n` outputs, summed in order and divided once, which is the
// arithmetic the measurement used.
function averageMonthOutputs(outputs, n) {
  if (!outputs || outputs.length < n) return undefined;
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const o = outputs[k];
    if (typeof o !== 'number' || !Number.isFinite(o)) return o;
    sum += o;
  }
  return sum / n;
}

// Whether the month average is in the number published: it is, unless a
// reading carried at full weight replaced the model's number entirely.
function monthReachesNumber(monthSupported, nowcast) {
  return Boolean(monthSupported) && !(nowcast && nowcast.weight >= 1);
}

// Pure, like the one below, so bandEval asks it the same question.
function monthSupportServes(meta, { serveMode: mode, nowcast, qmapApplies }) {
  return Boolean(meta)
    && Boolean(MONTH_SUPPORT[meta.model_version || ''])
    && mode === 'model'
    && nowcast === true
    && !qmapApplies;
}

// Whether a zero-baseline hour may be answered by the model, under this artifact and
// these switches.
function zeroCurveServes(meta, { serveMode: mode, nowcast, qmapApplies }) {
  return Boolean(meta)
    && zeroCurveMeasuredOn(meta.model_version || '')
    && meta.label_type === 'delta'
    && mode === 'model'
    && nowcast === true
    && !qmapApplies;
}

// A refused or failed lookup reports no provenance; the reason is checked as well, so the
// rule holds if one ever does.
function storedZeroSlot(rowMeta, ownReason) {
  return Boolean(rowMeta)
    && rowMeta.basis === 'baseline_row_written'
    && ownReason !== 'refused'
    && ownReason !== 'error';
}

const MONTH_SUPPORT_POPULATION = 'readings 2026-10-23..11-05 (31 cities, read-only rehearsal export of 2026-11-05), generated by the data provider from its own weekly forecast and not measurements; each number as CROWD_MONTH_SUPPORT and CROWD_ZERO_CURVE_MODEL serve it, offset and nowcast weights as shipped; the month average was chosen on 10-23..10-29 of this window';
const MONTH_SUPPORT_MEASURED = Object.freeze({
  readings: 'generated',
  // The model's number with the strict offset and no nowcast reading it uses.
  model: Object.freeze({ within15: 84.4, rows: 141664 }),
  // A reading two or three hours old blended in at the model table's weight.
  nowcast: Object.freeze({
    model: Object.freeze({
      1: null,
      2: Object.freeze({ within15: 85.6, rows: 50409 }),
      3: Object.freeze({ within15: 90.4, rows: 17387 }),
      4: null,
    }),
  }),
  // A zero-curve hour the model answered, with and without the month average.
  zeroCurve: Object.freeze({
    monthSupport: Object.freeze({ within15: 85.2, rows: 7203 }),
    asBuilt: Object.freeze({ within15: 85.3, rows: 7203 }),
  }),
});

// 3.0.0-STARLING'S OWN TABLE, MEASURED 2026-11-28 ON REAL READINGS, before
// that artifact shipped. The same script, --allow-version=3.0.0-starling
// --from=2026-09-01 --to=2026-10-12, over Philadelphia, Lehigh and Miami: on
// the 146,217 real readings whose venue this gate serves (1,515 venues, 42
// dates), each venue's curve withheld, table minus rule engine with
// date-block 95% intervals: MAE 25.87 against 29.32 (-3.45 [-3.73, -3.18]),
// exact level 30.2% against 22.1% (+8.1 [7.4, 9.2]), within 15 points 37.2%
// against 29.2%. So the constant below names 3.0.0-starling. The number still
// publishes no measured figure (noCurveFallbackResponse), as before.
const NO_CURVE_FALLBACK_SWITCH = 'category_curve';
const NO_CURVE_FALLBACK_METHOD = crowdEngine.NO_CURVE_FALLBACK_METHOD;
const NO_CURVE_FALLBACK_MIN_REVIEWS = 200;
const NO_CURVE_FALLBACK_FITTED_ON = '3.0.0-starling';

// 2.8.0-starling's is within 15 points 76.0% of the time on the 159,163
// readings of 2026-11-12..11-25, where the rule engine is 48.2% (the gated
// policy over every reading, 224,827 of them: 70.1%). Those readings were
// generated by the data provider from its own weekly forecast, so since
// 2026-11-27 that figure is a record and not published: a table number's
// confidence is unmeasured (noCurveFallbackResponse). No figure for
// 2.8.0-starling's table on real readings exists. 3.0.0-starling's table,
// served since it shipped, is within 15 points 37.2% of the time on the
// 146,217 real readings of 2026-09-01..10-12 (the rule engine 29.2%); the
// number still publishes no measured figure.
const NO_CURVE_FALLBACK_POPULATION = 'real live readings 2026-09-01..10-12 (Philadelphia, Lehigh and Miami; 1,515 venues, 42 dates); each venue scored with its own curve withheld; this table on the readings of venues with 200+ Google reviews whose first three Google types name one of its categories';
const NO_CURVE_FALLBACK_MEASURED = Object.freeze({ within15: 37.2, rows: 146217, readings: 'real' });

// A type further down that array can change the row.
const NO_CURVE_FALLBACK_TYPES_READ = 3;

// Only a kind of place the table has a row for, named by the venue's own types.
function noCurveFallbackCategory(types) {
  if (!types.length) return null;
  const category = guessCategory(types);
  if (category !== 'restaurant') return category;
  const saysRestaurant = types.some((t) => typeof t === 'string'
    && (t === 'restaurant' || t.endsWith('_restaurant')));
  return saysRestaurant ? category : null;
}

let unknownNoCurveFallbackLogged = false;

// A switch that is off by default must not be turned on by a near miss, so case and
// spacing count: ' category_curve' and 'CATEGORY_CURVE' are off, and say so once.
function noCurveFallbackEnabled() {
  const raw = process.env.CROWD_NO_CURVE_FALLBACK;
  if (raw === NO_CURVE_FALLBACK_SWITCH) return true;
  if (raw !== undefined && raw !== '' && !unknownNoCurveFallbackLogged) {
    unknownNoCurveFallbackLogged = true;
    console.warn(`[MLPredictor] CROWD_NO_CURVE_FALLBACK=${JSON.stringify(raw)} is not "${NO_CURVE_FALLBACK_SWITCH}"; a venue with no curve gets the rule engine.`);
  }
  return false;
}

function noCurveFallbackState() {
  if (!noCurveFallbackEnabled()) return { serving: false, switchSet: false, offReason: null };
  if (!useML || !metadata) return { serving: false, switchSet: true, offReason: 'model_not_loaded' };
  if (metadata.model_version !== NO_CURVE_FALLBACK_FITTED_ON) {
    return { serving: false, switchSet: true, offReason: 'model_version' };
  }
  return { serving: true, switchSet: true, offReason: null };
}

// The table's value for this venue at this hour, rounded and clamped to 0-100, or null
// when a gate that needs no query says no. Pure.
function noCurveFallbackValue(venue, ts) {
  if (!metadata) return null;
  const reviews = storedNumber(venue.user_ratings_total ?? venue.review_count);
  if (reviews === null || reviews < NO_CURVE_FALLBACK_MIN_REVIEWS) return null;
  const types = Array.isArray(venue.types) ? venue.types.slice(0, NO_CURVE_FALLBACK_TYPES_READ) : [];
  const category = noCurveFallbackCategory(types);
  if (category === null) return null;
  const raw = storedNumber((metadata.category_baselines || {})[`${category}_${ts.getDay()}_${ts.getHours()}`]);
  if (raw === null) return null;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

// One ml_venue_baselines row, or none.
const curvePresenceCache = new Map(); // placeId -> { ts, data: boolean, seq }
// How many presence answers have been written, ever: the order they landed in.
let curvePresenceWrites = 0;
const CURVE_ABSENT_RECHECK_MS = 5 * 60 * 1000;
const CURVE_PRESENCE_SQL = `SELECT 1 FROM ml_venue_baselines
        WHERE google_place_id = $1
        LIMIT 1`;

// `userId` (optional) is the account a cache MISS is charged to, exactly as
// getBaseline charges it.
async function venueHasCurve(placeId, userId) {
  if (!pool || !placeId) return null;
  const cached = curvePresenceCache.get(placeId);
  if (cached && Date.now() - cached.ts < (cached.data ? BASELINE_CACHE_TTL : CURVE_ABSENT_RECHECK_MS)) {
    return cached.data;
  }
  if (!allowVenueLookup(placeId, userId)) return null;
  const askedAt = Date.now();
  const sentAfter = curvePresenceWrites;
  try {
    const { rows } = await pool.query(CURVE_PRESENCE_SQL, [placeId]);
    const data = Array.isArray(rows) && rows.length > 0;
    noteCurvePresence(placeId, data, askedAt, sentAfter);
    // Rows exist: a remembered EMPTY whole-curve read is stale.
    if (data) forgetContradictedCurve(placeId, null);
    // An answer that landed while this probe was in flight is newer than it,
    // and is the one the gate acts on.
    const held = curvePresenceCache.get(placeId);
    return held && held.seq > sentAfter ? held.data : data;
  } catch (err) {
    console.error('[MLPredictor] Curve presence lookup failed:', err.message);
    return null;
  }
}

// Written unconditionally, its no stood for the whole window over a venue with a curve.
function noteCurvePresence(placeId, hasCurve, askedAt, sentAfter) {
  if (!placeId || !noCurveFallbackEnabled()) return;
  const held = curvePresenceCache.get(placeId);
  if (held) {
    if (hasCurve && held.data && held.ts >= askedAt) return;
    if (!hasCurve && held.seq > sentAfter) return;
  }
  curvePresenceWrites += 1;
  boundedSet(curvePresenceCache, placeId, { ts: askedAt, data: hasCurve === true, seq: curvePresenceWrites });
}

// Whether a read in this process has seen the venue's rows, from memory alone: a yes
// still inside the day it is held.
function curveSeen(placeId) {
  const held = placeId ? curvePresenceCache.get(placeId) : null;
  return Boolean(held && held.data && Date.now() - held.ts < BASELINE_CACHE_TTL);
}

// The table's value when every gate holds, or null for the rule engine.
async function noCurveFallback(venue, ts, placeId, userId) {
  try {
    if (!noCurveFallbackState().serving) return null;
    if (venue.popular_times) return null;
    const value = noCurveFallbackValue(venue, ts);
    if (value === null) return null;
    // Last, because it is the only gate that can cost a query.
    if (await venueHasCurve(placeId, userId) !== false) return null;
    return value;
  } catch {
    return null;
  }
}

function noCurveFallbackResponse(value, eventsSeen, eventsReason, ladderConfidence) {
  const ladder = Number(ladderConfidence);
  return {
    score: value,
    label: getLabel(value),
    confidence: Number.isFinite(ladder) ? Math.max(0, Math.min(100, Math.round(ladder))) : 0,
    factors: {},
    dataSourcesUsed: ['google_places', 'category_curve'],
    predictionMethod: NO_CURVE_FALLBACK_METHOD,
    modelVersion: null,
    confidenceMeasurement: {
      status: 'unmeasured',
      means: 'input_completeness',
      metric: 'venue_metadata_completeness',
      population: null,
      populationRows: null,
      measuredPercent: null,
      // The ladder already prices a missing weather reading.
      weatherPenalty: 0,
    },
    // The lookup ran before this exit was known, so what it said is stated
    // exactly as the rule-engine exits state it.
    eventsObserved: eventsSeen,
    eventsUnavailableReason: eventsReason,
    // No stored baseline is under this number.
    baselineData: null,
    baselineScore: value > 0 ? value : null,
  };
}

// The obvious symmetry with weatherPenalty is wrong, and the reason is worth keeping.

// Every other caller leaves it out and the instant is resolved here from the timestamp
// and the venue's clock.
async function predictBusyness(venue, weather, timestamp, options = {}, slotInstantMs) {
  await init();
  const userId = options && options.userId != null ? options.userId : undefined;
  // `anonymous` marks a caller with no account behind it that is reachable from
  // the open internet (routes/publicCrowd.js, routes/badge.js). It charges the
  // unauthenticated share of the event ledger on top of the global one, so
  // public traffic cannot spend the whole day out from under signed-in callers.
  const eventOpts = options && options.anonymous ? { anonymous: true } : undefined;

  if (!useML) {
    const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
    result.predictionMethod = 'rule_engine';
    result.modelVersion = null;
    // An undefined here reads as observed to every caller that tests eventsObserved !==
    // false, which is the inference this field exists to remove.
    result.eventsObserved = false;
    result.eventsUnavailableReason = 'not_attempted';
    countPrediction(result.predictionMethod);
    return result;
  }

  // Declared OUT here, not inside the try, so the catch at the bottom can say what it
  // knows.
  let eventsSeen = false;
  let eventsReason = 'not_attempted';

  try {
    // Fetch events, feedback, and baseline in parallel — all from local DB/cache
    // (null when the venue has no coordinate, and 0 is one: see venueCoordinate).
    const lat = venueCoordinate(venue.location?.latitude, venue.latitude, venue.lat);
    const lng = venueCoordinate(venue.location?.longitude, venue.longitude, venue.lng);
    const placeId = venue.place_id || venue.google_place_id || null;
    const ts = timestamp ? new Date(timestamp) : new Date();

    const eventInstant = Number.isFinite(slotInstantMs)
      ? new Date(slotInstantMs)
      : venueInstant(ts, venue);

    const baselineMiss = {};
    // Timing only: a lookup that rejects still rejects, and every value is the lookup's
    // own.
    const lookupStart = Date.now();
    const took = [0, 0, 0, 0];
    const timed = (i, p) => p.finally(() => { took[i] = Date.now() - lookupStart; });
    const [eventData, feedback, storedBaseline, neighbors] = await Promise.all([
      timed(0, getNearbyEvents(lat, lng, eventInstant, userId, eventOpts)),
      timed(1, getUserFeedback(placeId, userId)),
      timed(2, getBaseline(placeId, ts.getDay(), ts.getHours(), userId, baselineMiss)),
      timed(3, getNeighborActivity(placeId, lat, lng, ts.getDay(), ts.getHours(), userId)),
    ]);
    noteSlowLookups(took);

    // `observed === false` is getNearbyEvents saying no answer reached it: a missing key,
    // an exhausted budget, a provider error, a timeout.
    eventsSeen = eventData.observed !== false;
    eventsReason = eventsSeen ? null : (eventData.unavailableReason || 'unknown');

    // THAT SECOND BRANCH IS UNREACHABLE FROM EVERY REQUEST PATH TODAY, and this
    // comment used to describe it as if it were live. No route in this repo puts
    // `popular_times` on a venue: routes/crowd.js says so at its batch whitelist,
    // and the Places field masks in that file do not ask for it, because the
    // Places API does not sell popular times. So the stored table is the only
    // source of a baseline, and a venue with no row in it takes the no-baseline
    // exit below every time, forever. The branch is kept because it is correct
    // and because the day a popular-times source exists it is what uses it. The
    // consequence for coverage, and the counter added to make it visible, are in
    // the note above predictionCoverage.
    let baseline = storedBaseline;
    // How old the number under this score is.
    let baselineData = baselineProvenanceFor(placeId, ts.getDay(), ts.getHours());
    if ((!baseline || baseline <= 0) && venue.popular_times) {
      baseline = baselineFromPopularTimes(venue.popular_times, ts.getDay(), ts.getHours());
      baselineData = {
        source: 'google_popular_times',
        asOf: Date.now(),
        basis: 'live_places_payload',
        stale: false,
        staleAfterMs: BASELINE_STALE_AFTER_MS,
      };
      // Persist for future requests/hours (async, non-blocking).
      storeGoogleBaselines(placeId, venue.popular_times).catch(() => {});
    }

    // The two-head candidate's profile head takes the stored baseline as an
    // input and was trained only on venues that have one, so it is held to
    // the same guard; a cold venue is out of its training distribution.
    const baselineRequired = metadata.label_type === 'delta' || metadata.label_type === 'two_head';
    const hasWeather = hasTempReading(weather);
    const weatherNormMissing = !hasWeather
      && (metadata.feature_names || []).includes('temperature')
      && tempForFeature(weather, lat, ts.getMonth() + 1) == null;
    // This request's own reason first; the slot's recorded reason only when this call
    // answered from the cache and wrote none.
    const miss = baselineMiss.reason !== undefined
      ? baselineMiss.reason
      : baselineMissFor(placeId, ts.getDay(), ts.getHours());
    const zeroCurveSlot = baselineRequired && !(baseline > 0) && !weatherNormMissing
      && zeroCurveModelEnabled()
      && zeroCurveServes(metadata, {
        serveMode: serveMode(),
        nowcast: nowcastEnabled(),
        qmapApplies: qmapEnabled() && (metadata.model_version || '') === QMAP_FITTED_ON,
      })
      // The table answered, not a popular_times payload (the branch above).
      && !venue.popular_times
      && storedZeroSlot(baselineMiss.rowMeta, baselineMiss.reason);
    if (baselineRequired && (!baseline || baseline <= 0) && !zeroCurveSlot) {
      const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
      // `no_baseline` stays the name of the corpus gap so every existing reader of that
      // tag keeps its meaning; the two failures get their own names instead of borrowing
      // it.
      result.predictionMethod = miss === 'refused' ? 'rule_engine_baseline_refused'
        : miss === 'error' ? 'rule_engine_baseline_error'
        : 'rule_engine_no_baseline';
      result.modelVersion = null;
      result.eventsObserved = eventsSeen;
      result.eventsUnavailableReason = eventsReason;
      // The corpus gap, answered from the category table when CROWD_NO_CURVE_FALLBACK
      // holds for this venue (the block above noCurveFallbackEnabled).
      if (result.predictionMethod === 'rule_engine_no_baseline') {
        const typical = await noCurveFallback(venue, ts, placeId, userId);
        if (typical !== null) {
          const fallback = noCurveFallbackResponse(typical, eventsSeen, eventsReason, result.confidence);
          countPrediction(fallback.predictionMethod);
          return fallback;
        }
      }
      countPrediction(result.predictionMethod);
      return result;
    }

    // (hasWeather and weatherNormMissing are read above the no-baseline exit.)
    if (weatherNormMissing) {
      const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
      result.predictionMethod = 'rule_engine_no_weather_norm';
      result.modelVersion = null;
      result.eventsObserved = eventsSeen;
      result.eventsUnavailableReason = eventsReason;
      countPrediction(result.predictionMethod);
      return result;
    }

    // CROWD_SERVE_MODE (off unless set; see the block above serveMode).
    const mode = serveMode();
    let mixEntry;
    let mixPick = null;
    if (mode === 'model_when_fresh') {
      const mixPlaceId = venue.place_id || venue.placeId || venue.google_place_id || null;
      mixEntry = mixPlaceId ? await recentDeviationEntry(mixPlaceId) : null;
      mixPick = mixEntry ? pickNowcastReading(mixEntry.readings, venueSlotOf(ts)) : null;
    }
    const curveOffsetMode = (mode === 'curve_offset' || (mode === 'model_when_fresh' && !isFreshReading(mixPick)))
      && baseline > 0;

    const ort = require('onnxruntime-node');
    let score;
    // Whether the model's own live features held a reading (see
    // liveFeaturesUsedReadings): null unless the graph ran with them.
    let liveFeatureReadings = null;
    // Whether the graph's output is the month average (CROWD_MONTH_SUPPORT).
    let monthSupported = false;
    if (curveOffsetMode) {
      // The venue's own curve at this hour, the value blendBaselineRows served.
      score = Math.max(0, Math.min(100, Math.round(baseline)));
    } else if (twoHead) {
      // Two graphs, profile then deviation; see scoreTwoHead.
      score = await scoreTwoHead(ort, venue, weather, timestamp, eventData, feedback, baseline, neighbors);
    } else {
      // The live and sports inputs, read only for an artifact that lists them (see the
      // blocks above buildFeatureMap).
      let context = null;
      if (artifactReadsLiveFeatures() || artifactReadsSportsFeatures()) {
        context = {};
        if (artifactReadsLiveFeatures()) {
          const livePlaceId = venue.place_id || venue.placeId || venue.google_place_id || null;
          const { prevDay, prevHour } = baselineNeighborSlots(ts.getDay(), ts.getHours());
          const [entry, curvePrev] = await Promise.all([
            livePlaceId ? recentDeviationEntry(livePlaceId) : null,
            getBaseline(placeId, prevDay, prevHour, userId),
          ]);
          context.live = liveFeatureValues(entry, venueSlotOf(ts), baseline, curvePrev);
          liveFeatureReadings = liveFeaturesUsedReadings(context.live);
        }
        if (artifactReadsSportsFeatures()) context.sports = await getSportsTable();
      }
      const vector = buildFeatureVector(venue, weather, timestamp, eventData, feedback, baseline, neighbors, context);
      const inputName = metadata.onnx_input_name || 'input';
      const outputName = session.outputNames[0];
      const support = monthSupportEnabled()
        && monthSupportServes(metadata, {
          serveMode: mode,
          nowcast: nowcastEnabled(),
          qmapApplies: qmapEnabled() && (metadata.model_version || '') === QMAP_FITTED_ON,
        })
        ? monthSupportFor(metadata, vector)
        : null;
      let rawOutput;
      if (support) {
        const batch = monthSupportBatch(vector, support);
        const results = await session.run({ [inputName]: new ort.Tensor('float32', batch, [support.months.length, vector.length]) });
        rawOutput = averageMonthOutputs(results[outputName].data, support.months.length);
        monthSupported = true;
      } else {
        const tensor = new ort.Tensor('float32', vector, [1, vector.length]);
        const results = await session.run({ [inputName]: tensor });
        rawOutput = results[outputName].data[0];
      }
      if (typeof rawOutput !== 'number' || !Number.isFinite(rawOutput)) {
        throw new Error(`model emitted a non-finite output (${String(rawOutput)})`);
      }
      if (metadata.label_type === 'delta') {
        score = reconstructScore(rawOutput, baseline || 0);
      } else {
        score = Math.max(0, Math.min(100, Math.round(rawOutput)));
      }
    }

    // After the reconstruction, before getLabel, so the band never describes a different
    // number than the one shown.
    let qmapApplied = false;
    if (!curveOffsetMode && qmapEnabled() && (metadata.model_version || '') === QMAP_FITTED_ON) {
      score = applyScoreQuantileMap(score);
      qmapApplied = true;
    }

    // The per-venue trailing offset, applied last and before the word.
    let deviationApplied = null;
    // Recorded here, by computing the stored offset's number beside the served one, so
    // crowdEngine.describeServedArithmetic can attribute it.
    let offsetChangedBySwitch = false;
    const devPlaceId = venue.place_id || venue.placeId || venue.google_place_id || null;
    const offsetWeight = curveOffsetMode ? CURVE_OFFSET_WEIGHT : DEVIATION_WEIGHT;
    const switchedArithmetic = switchedArithmeticOn();
    // One read serves the offset and the nowcast's readings, from one cache;
    // under model_when_fresh it is the read that chose the side, above.
    const devEntry = mixEntry !== undefined ? mixEntry
      : (devPlaceId ? await recentDeviationEntry(devPlaceId) : null);
    // An artifact that took the offset as an input (artifactLearnsOffset) is
    // not handed it a second time here, in model mode.
    const offsetLearned = !curveOffsetMode && artifactLearnsOffset();
    if (devEntry && !offsetLearned) {
      const dev = switchedArithmetic
        ? (devEntry.fresh ? trailingOffsetBefore(devEntry.offsetReadings, venueSlotOf(ts)) : null)
        : devEntry.data;
      const beforeOffset = score;
      if (dev) {
        const before = score;
        score = Math.max(0, Math.min(100, Math.round(score + offsetWeight * dev.offset)));
        deviationApplied = {
          offset: dev.offset,
          weight: offsetWeight,
          readings: dev.readings,
          moved: score - before,
          clamped: dev.clamped,
        };
      }
      if (switchedArithmetic) {
        const stored = devEntry.data;
        const storedScore = stored
          ? Math.max(0, Math.min(100, Math.round(beforeOffset + offsetWeight * stored.offset)))
          : beforeOffset;
        offsetChangedBySwitch = storedScore !== score;
      }
    }

    // CROWD_NOWCAST_ENABLED (off unless 'true'; see the block above serveMode).
    let nowcastApplied = null;
    // Not on a zero-curve hour: it was measured without one, and the nowcast's
    // weights were fitted on hours with a curve.
    if (devEntry && nowcastEnabled() && !zeroCurveSlot) {
      const pick = pickNowcastReading(devEntry.readings, venueSlotOf(ts));
      const applied = applyNowcast(score, pick, nowcastBaseKey(curveOffsetMode, qmapApplied, metadata.model_version));
      if (applied) {
        const { score: blended, ...detail } = applied;
        score = blended;
        nowcastApplied = detail;
      }
    }

    const label = getLabel(score);

    const accuracy = readServedAccuracy(metadata);
    if (accuracy.status === 'malformed') {
      // Only reachable under ML_SHIP_GATE_OVERRIDE; the load gate refuses this artifact
      // otherwise.
      throw new Error(`refusing to publish a confidence figure: ${accuracy.reason}`);
    }

    // Whether the month average is in the published number: not when a
    // reading carried at full weight replaced the model's number entirely.
    const monthInNumber = monthReachesNumber(monthSupported, nowcastApplied);
    const { confidence, confidenceMeasurement } = servedConfidence({
      accuracy,
      qmapApplied,
      hasWeather,
      curveOffset: curveOffsetMode,
      nowcast: nowcastApplied,
      monthSupport: monthInNumber,
      zeroCurve: zeroCurveSlot,
      version: metadata.model_version,
      ladder: () => crowdEngine.calculateCrowdScore(venue, weather, timestamp).confidence,
    });

    // A quiet night that Ticketmaster actually answered for IS a source and now says so;
    // an outage never is.
    const dataSources = curveOffsetMode
      ? ['venue_data', deviationApplied || nowcastApplied ? 'recent_live_readings' : null]
      : ['ml_model', hasWeather ? 'weather' : null, 'venue_data'];
    if (!curveOffsetMode && eventsSeen) dataSources.push('ticketmaster_events');
    if (!curveOffsetMode && nowcastApplied) dataSources.push('recent_live_readings');

    const response = {
      score,
      label,
      confidence,
      factors: {},
      dataSourcesUsed: dataSources.filter(Boolean),
      predictionMethod: 'ml',
      // WHICH ARITHMETIC MADE THE NUMBER, where every consumer already looks
      // for "what produced this": the artifact's version, qualified when a
      // switch changed the number ('2.6.0-starling+curve_offset',
      // '...+nowcast'). routes/crowd.js writes it to served_predictions
      // .model_version, so the admin card's accuracy can be read per mode from
      // the table it already scores, and its footnote already names a window
      // that mixes them. Unqualified, as before, whenever neither switch moved
      // this number, so a switched-off server records exactly what it did.
      modelVersion: servedModelVersion(metadata.model_version || '2.1.0', curveOffsetMode, nowcastApplied,
        { monthSupport: monthInNumber, zeroCurve: zeroCurveSlot }),
      // WHAT THE NUMBER ABOVE IS, said in the payload rather than left to be
      // inferred. `confidence` is one integer and cannot carry its own
      // provenance: which metric, over which population, how many rows, and
      // whether anything was subtracted from it. A client that renders a
      // percentage without reading this is asserting a measurement it has not
      // read. The shape is the same in both states so a client branches on
      // `status`/`means` rather than on the presence of keys.
      confidenceMeasurement,
      // False means the event slots in the vector held no information and this score is
      // the venue's baseline expectation for the slot rather than an event-aware number.
      eventsObserved: eventsSeen,
      eventsUnavailableReason: eventsReason,
      // `asOf` is absolute and `stale` is a boolean, so a client can caption the card
      // without doing date arithmetic against a migration history.
      baselineData: baselineData || null,
      // Internal to the serve path — routes strip it before it reaches a client.
      baselineScore: Number.isFinite(Number(baseline)) && Number(baseline) > 0
        ? Number(baseline)
        : null,
      // Internal to the serve path; routes strip it, same as baselineScore.
      scoreCalibration: qmapApplied ? 'score_qmap_v26' : null,
      // It does not reach a client today, and by a stronger mechanism than
      // baselineScore's: routes/crowd.js builds its response by NAMING the
      // fields it wants off this object rather than spreading it, so a new key
      // here is invisible until somebody adds it there on purpose. Keep it that
      // way. A per-venue offset published to clients is an invitation to
      // re-derive the venue's private level from the difference.
      recentDeviation: deviationApplied,
    };

    if (liveFeatureReadings !== null) response.liveFeaturesUsedReadings = liveFeatureReadings;

    // Internal, like recentDeviation: routes name the fields they publish, and a
    // reading's value here is a venue's recent level.
    if (serveMode() !== 'model' || nowcastEnabled()) {
      response.serveMode = curveOffsetMode ? 'curve_offset' : 'model';
      response.nowcast = nowcastApplied;
      // True when the strict offset (trailingOffsetBefore) put a different
      // number here than the stored median would have, before any nowcast.
      response.offsetChangedBySwitch = offsetChangedBySwitch;
      // True when an offset of live readings or a nowcast reading moved the number, or
      // when the model read one as an input (liveFeaturesUsedReadings), false otherwise.
      response.usedLiveReadings = Boolean(deviationApplied || nowcastApplied || liveFeatureReadings);
      // serveMode above names the same side; this says why.
      if (mode === 'model_when_fresh') {
        response.freshMix = {
          answered: curveOffsetMode ? 'curve_offset' : 'model',
          readingLagHours: mixPick ? mixPick.lagHours : null,
        };
      }
    }

    // Add event alert when large event nearby
    if (eventsSeen && eventData.hasEvent && eventData.nearestAttendance > 5000) {
      response.eventAlert = {
        hasEvent: true,
        eventName: eventData.nearestName,
        estimatedAttendance: eventData.nearestAttendance,
        distance: `${eventData.nearestDistance} km away`,
      };
    }

    countPrediction(response.predictionMethod);
    countSwitchedArithmetic(curveOffsetMode, nowcastApplied);
    return response;
  } catch (err) {
    console.error('[MLPredictor] Prediction error, falling back:', err.message);
    const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
    result.predictionMethod = 'rule_engine_fallback';
    result.modelVersion = null;
    result.eventsObserved = eventsSeen;
    result.eventsUnavailableReason = eventsReason;
    countPrediction(result.predictionMethod);
    return result;
  }
}

// weatherService.getHourlyForecast (the OWM 3-hour list) supplies dated entries; this
// picks the one nearest the slot's REAL instant.
const FORECAST_SLOT_MAX_GAP_MS = 90 * 60 * 1000;
function weatherForSlot(hourlyWx, slotInstantMs, currentWeather, nowMs) {
  if (!Array.isArray(hourlyWx) || hourlyWx.length === 0) return currentWeather;
  if (!Number.isFinite(slotInstantMs)) return currentWeather;
  if (Math.abs(slotInstantMs - nowMs) < FORECAST_SLOT_MAX_GAP_MS) return currentWeather;
  let best = null;
  let bestGap = Infinity;
  for (const entry of hourlyWx) {
    const gap = Math.abs(Number(entry?.at) - slotInstantMs);
    if (Number.isFinite(gap) && gap < bestGap) {
      bestGap = gap;
      best = entry;
    }
  }
  if (!best || bestGap > FORECAST_SLOT_MAX_GAP_MS) return currentWeather;
  return best;
}

// While any switch that changes what an hour can be made of is on.
function hourlyAttributionOn() {
  return switchedArithmeticOn() || noCurveFallbackEnabled();
}

// Whether any live reading reached this number, answered the same way whatever is
// switched on.
function liveReadingsReached(result) {
  if (!result) return false;
  if (typeof result.usedLiveReadings === 'boolean') return result.usedLiveReadings;
  return Boolean(result.recentDeviation || result.liveFeaturesUsedReadings === true);
}

// One hour of a strip, built from the answer predictBusyness gave for it.
function stripHourEntry(result, hour, attributed) {
  // Absent with every switch off, so a switched-off entry keeps exactly its keys.
  const numberSource = crowdEngine.describeServedArithmetic(result);
  return {
    hour,
    score: result.score,
    label: result.label,
    predictionMethod: result.predictionMethod || null,
    ...(numberSource ? { numberSource } : {}),
    // Absent with every switch off, like numberSource.
    ...(attributed ? { liveReadings: liveReadingsReached(result) } : {}),
    baselineScore: result.baselineScore ?? null,
    // Per entry, not per strip, and that is the honest granularity rather than the
    // convenient one.
    eventsObserved: result.eventsObserved !== false,
    eventsUnavailableReason: result.eventsObserved === false
      ? (result.eventsUnavailableReason || 'unknown')
      : null,
  };
}

// A WeakMap, so nothing is added to the array or its entries (nothing reaches a
// response), and an entry goes when its array does.
const stripScoring = new WeakMap();

// `options.userId` is forwarded to every hour's predictBusyness. This path is
// the largest single-request event fan-out in the app — 24 hours, each its own
// UTC hour slot in the event cache key, so a cold venue can be 24 upstream calls
// from ONE card view — which makes it the path that most needs to be charged to
// somebody.
async function predictHourlyForecast(venue, weather, startHour, count, baseTimestamp, options = {}) {
  await init();

  const hours = count || 12;
  const start = startHour != null ? startHour : new Date().getHours();
  const forecast = [];

  let base = baseTimestamp ? new Date(baseTimestamp) : new Date();
  // An unreadable baseTimestamp is not a timestamp — treat it exactly like an omitted one
  // (same normalization getNearbyEvents applies to its cache key).
  if (Number.isNaN(base.getTime())) base = new Date();
  base.setHours(start, 0, 0, 0);

  // Those agree only when no clock change falls between them. Across a DST
  // transition they diverge by an hour: on the fall-back night the entry
  // labelled "2 AM" had been scored at 1 AM, and on the spring-forward night
  // "2 AM" was labelled over a bar scored at 3 AM — an hour that does not exist.
  const labelFor = (d) => {
    const h = d.getHours();
    const period = h >= 12 ? 'PM' : 'AM';
    const displayHour = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${displayHour} ${period}`;
  };

  // ONE forecast fetch per card (cached and coalesced inside weatherService,
  // budget-refused misses return null and every slot keeps the live reading).
  const wxLat = venueCoordinate(venue.location?.latitude, venue.latitude, venue.lat);
  const wxLng = venueCoordinate(venue.location?.longitude, venue.longitude, venue.lng);
  const readWeather = async () => (hasCoordinates(wxLat, wxLng)
    ? weatherService.getHourlyForecast(wxLat, wxLng, {
      userId: options && options.userId,
      // Same marker, same reason, on the weather ledger's own unauthenticated
      // share (services/weatherService.js WX_UNAUTH_DAILY).
      anonymous: !!(options && options.anonymous),
    })
    : null);
  const nowMs = Date.now();
  // The wall-clock hours this strip shows and the instant each one starts at.
  const slots = forecastSlots(venue, base, hours, nowMs);

  // One event call for the whole strip, seeded before the loop.
  const seedEvents = async () => {
    try {
      if (slots.length) {
        const firstMs = slots[0].instantMs;
        const lastMs = slots[slots.length - 1].instantMs;
        await prefetchEventRange(
          wxLat, wxLng,
          firstMs,
          Math.floor(lastMs / HOUR_MS) - Math.floor(firstMs / HOUR_MS) + 1,
          options && options.userId,
          options
        );
      }
    } catch { /* seed nothing; every hour below asks for itself, as before */ }
  };

  // One baseline query for the whole strip, for the same reason the event prefetch above
  // exists and in the same shape.
  const primeCurve = async () => {
    try {
      const basePlaceId = venue.place_id || venue.placeId || venue.google_place_id || null;
      await primeVenueCurve(basePlaceId, options && options.userId);
      // predictBusyness's own key, which (unlike the prime's) never reads
      // venue.placeId: a venue known only by that has no baseline query to save.
      fillUnmeasuredStripSlots(venue.place_id || venue.google_place_id || null, slots);
    } catch { /* prime nothing; the loop queries per hour, as before */ }
  };

  // All three are still in hand before the loop starts, as it needs them to be.
  const [hourlyWx] = await Promise.all([readWeather(), seedEvents(), primeCurve()]);

  // Read once, so every hour of one strip carries the same keys.
  const attributed = hourlyAttributionOn();
  // What each hour is scored with, one per hour in the strip's order
  // (stripScoring, below the loop).
  const scoredWith = [];

  for (const slot of slots) {
    // One timestamp for the label and the score, one instant for the weather
    // and the event window, both from forecastSlots.
    const ts = slot.ts;
    const slotWeather = weatherForSlot(hourlyWx, slot.instantMs, weather, nowMs);
    const scored = { ts, instantMs: slot.instantMs, weather: slotWeather, counted: null };
    scoredWith.push(scored);
    try {
      const result = await predictBusyness(venue, slotWeather, ts, options, slot.instantMs);
      scored.counted = countsAddedBy(result);
      forecast.push(stripHourEntry(result, labelFor(ts), attributed));
    } catch (err) {
      // Fallback for this hour
      const fallback = crowdEngine.calculateCrowdScore(venue, slotWeather, ts);
      forecast.push({
        hour: labelFor(ts),
        score: fallback.score,
        label: fallback.label,
        predictionMethod: 'rule_engine_fallback',
        baselineScore: null,
        eventsObserved: false,
        eventsUnavailableReason: 'not_attempted',
        // No live reading reached a rule-engine number.
        ...(attributed ? { liveReadings: false } : {}),
      });
    }
  }

  stripScoring.set(forecast, { venue, options, attributed, slots: scoredWith });
  return forecast;
}

// The card (routes/crowd.js), the public demo (routes/publicCrowd.js
// buildCard), the venue dashboard's dial and strip rows
// (routes/venueDashboard.js) and Birdie (routes/ai.js) each publish a
// headline beside a strip of hours for the same venue, and score them as two
// calls: one after the other, or both at once for latency. The headline can
// therefore decide on a no from before the collector reached the venue, and
// the strip, whose whole-curve read comes later, then read the venue's first
// rows. That response put the category's typical level on the dial and the
// venue's own curve on the bars beside it; on the public demo, a category
// dial beside a "Live from the model" note and a green dot.
async function agreeWithStrip(headline, strip, venue, weather, timestamp, options = {}) {
  const onTable = (answer) => Boolean(answer) && answer.predictionMethod === NO_CURVE_FALLBACK_METHOD;
  const tableHours = Array.isArray(strip) && strip.some(onTable);
  if (!onTable(headline) && !tableHours) return headline;
  try {
    const placeId = (venue && (venue.place_id || venue.placeId || venue.google_place_id)) || null;
    // An 'ml' hour stood on a stored baseline: the table is only served beside the
    // starling artifact, a delta model, and a delta model answers no hour without one.
    const stripScoredCurve = Array.isArray(strip) && strip.some((h) => h && h.predictionMethod === 'ml');
    if (!stripScoredCurve && !curveSeen(placeId)) return headline;
    // A yes this process has just seen, noted so the second answers cannot
    // stand on the no the first ones read.
    if (stripScoredCurve) noteCurvePresence(placeId, true, Date.now());
    const hoursScoredAgain = tableHours ? await rescoreTableHours(strip) : new Set();
    if (!headline) return headline;
    // The headline's slot, keyed the way getBaseline keys the slot
    // predictBusyness reads for it.
    const at = timestamp ? new Date(timestamp) : new Date();
    const ownSlot = `${(venue && (venue.place_id || venue.google_place_id)) || null}_${at.getDay()}_${at.getHours()}`;
    if (!onTable(headline) && !hoursScoredAgain.has(ownSlot)) return headline;
    const rescored = await predictBusyness(venue, weather, timestamp, options);
    // Whatever the headline was, a model answer made under curve_offset or
    // with a nowcast included, every count it added goes with it.
    uncountAnswer(countsAddedBy(headline));
    return rescored;
  } catch {
    return headline;
  }
}

// Returns the slots it scored again, keyed the way getBaseline keys them.
async function rescoreTableHours(strip) {
  const done = new Set();
  const scoring = stripScoring.get(strip);
  if (!scoring || scoring.slots.length !== strip.length) return done;
  const { venue, options, attributed, slots } = scoring;
  // The place id predictBusyness keys a slot on.
  const placeId = venue.place_id || venue.google_place_id || null;
  for (let i = 0; i < strip.length; i++) {
    const hour = strip[i];
    if (!hour || hour.predictionMethod !== NO_CURVE_FALLBACK_METHOD) continue;
    const slot = slots[i];
    const day = slot.ts.getDay();
    const hourOfDay = slot.ts.getHours();
    forgetBaselineMiss(placeId, day, hourOfDay);
    try {
      const result = await predictBusyness(venue, slot.weather, slot.ts, options, slot.instantMs);
      strip[i] = stripHourEntry(result, hour.hour, attributed);
      // What the replaced hour added, as recorded when the strip scored it,
      // goes; the record then describes the answer now in the array.
      uncountAnswer(slot.counted || countsAddedBy(hour));
      slot.counted = countsAddedBy(result);
      done.add(`${placeId}_${day}_${hourOfDay}`);
    } catch { /* the hour keeps the answer it had */ }
  }
  return done;
}

// Re-export crowdEngine functions that ML doesn't replace
const { estimateCapacity, estimateWait, findBestTime, findPeakTime,
  findQuieterAlternatives, buildCalibrationAdjustment } = crowdEngine;

module.exports = {
  predictBusyness,
  predictHourlyForecast,
  // The headline beside a strip, and the strip's own hours, made to agree about whether
  // the venue has a curve.
  agreeWithStrip,
  // A venue's rows counted outside this file (services/venueCorpus.js): the same yes any
  // read of them gives the no-curve fallback (noteCurvePresence).
  noteCurveRowsSeen: (placeId) => { forgetContradictedCurve(placeId, null); noteCurvePresence(placeId, true, Date.now()); },
  // The third Ticketmaster ledger's reader.
  eventBudgetStatus,
  // What share of predictions the trained model actually produced.
  predictionCoverage,
  // Read by routes/ai.js so Birdie can answer "how accurate is it" with a figure that
  // describes the numbers it is actually handing out.
  servedAccuracyHeadline,
  // Whether CROWD_NO_CURVE_FALLBACK can serve the category table's typical level, read by
  // routes/ai.js so Birdie is told what that number is only while one can reach it.
  noCurveFallbackEnabled,
  liveReadingsReached,
  estimateCapacity,
  estimateWait,
  findBestTime,
  findPeakTime,
  findQuieterAlternatives,
  buildCalibrationAdjustment,
  storeGoogleBaselines,
  primeBaselineCache,
  // The venue's weekly curve as the strips read it (see venueCurveRows).
  venueCurveRows,
  usualDayCurve,
  // The neighbour box statement and its width, for services/neighborBoxProbe.js,
  // which times that same statement in production (see NEIGHBOR_BOX_SQL).
  NEIGHBOR_BOX_SQL,
  NEIGHBOR_BOX_DEG,
  getLabel,
  init,
  // Internals exported for backend/__tests__/mlPipeline.test.js — the
  // train/inference parity surface. Not part of the serving API.
  _internals: {
    // The slow-read notes, for __tests__/mlSlowLookupNote.test.js.
    noteSlowLookups, noteSlow, slowNoted, SLOW_LOOKUP_MS,
    // The Places-types -> venue_category mapper, for
    // __tests__/venueCategoryMapping.test.js.
    guessCategory,
    buildFeatureMap,
    buildFeatureVector,
    orderFeatureVector,
    missingFeatureNames,
    reconstructTwoHeadScore,
    missingTwoHeadFeatureNames,
    twoHeadContextFeatureNames,
    TWO_HEAD_PROFILE_FEATURE,
    twoHeadState: () => twoHead,
    evaluateShipGate,
    astronomyFeatures,
    groupWeatherCode,
    baselineFromPopularTimes,
    trueEventInstant,
    forecastSlots,
    venueInstant,
    venueTimeZone,
    // The coordinate read, for __tests__/crowdPublishedParity.test.js: a 0 is
    // a coordinate and only a missing or non-finite value is not.
    venueCoordinate,
    reconstructScore,
    // The unarmed dispersion quantile map (CROWD_QMAP_ENABLED).
    applyScoreQuantileMap,
    QMAP_X,
    QMAP_Y,
    QMAP_FITTED_ON,
    QMAP_MEASURED,
    weatherForSlot,
    categoryGlobalMean,
    hasTempReading,
    climateNorm,
    monthClimateNorm,
    tempForFeature,
    estimateTmAttendance,
    getNearbyEvents, prefetchEventRange,
    verifyModelShape,
    readServedAccuracy,
    boundedSet,
    PREDICTOR_CACHE_MAX,
    EVENT_CACHE_MAX,
    eventCacheSize: () => eventCache.size,
    // The event budget, for __tests__/crowdBatchAmplification.test.js.
    allowEventFetch,
    EVENT_DAILY_BUDGET,
    EVENT_USER_HOURLY,
    EVENT_USER_DAILY,
    eventBudgetRemaining: (userId) => eventUserBudget.remaining(userId),
    // Tests only. Production code must never reset a spending counter.
    eventInflightSize: () => eventInflight.size,
    __resetEventBudget: () => {
      eventUserBudget.reset();
      eventDayKey = new Date().toISOString().slice(0, 10);
      eventDayCount = 0;
      eventCache.clear();
      noteEventAnswer();
    },
    // The neighbour cache, for __tests__/neighborCacheBucketing.test.js.
    getNeighborActivity,
    getSelfBaselines,
    // Exported rather than restated in the test so the numbers cannot drift from the
    // comment that argues for them.
    getBaseline,
    // The blend both baseline paths share, for __tests__/baselinePrime.test.js:
    // the query path and the whole-curve prime must agree slot for slot.
    blendBaselineRows,
    baselineNeighborSlots,
    baselineCacheEntry: (placeId, day, hour) => baselineCache.get(`${placeId}_${day}_${hour}`),
    // Baseline freshness, for __tests__/baselineFreshness.test.js.
    baselineProvenanceFor,
    // Which of the three zeros getBaseline just returned, for
    // __tests__/baselineFreshness.test.js.
    baselineMissFor,
    baselineMeta,
    BASELINE_STALE_AFTER_MS,
    GOOGLE_BASELINE_REFRESH_DAYS,
    getUserFeedback,
    allowVenueLookup,
    isPlaceIdShaped,
    VENUE_LOOKUP_USER_HOURLY,
    VENUE_LOOKUP_USER_DAILY,
    venueLookupBudgetRemaining: (userId) => venueLookupBudget.remaining(userId),
    baselineCacheSize: () => baselineCache.size,
    curveCacheSize: () => curveCache.size,
    curveInflightSize: () => curveInflight.size,
    feedbackCacheSize: () => feedbackCache.size,
    curvePresenceCacheSize: () => curvePresenceCache.size,
    // Tests only. Production code must never reset a spending counter.
    __resetVenueLookupCaches: () => {
      baselineCache.clear();
      baselineMissCache.clear();
      feedbackCache.clear();
      selfBaselineCache.clear();
      curveCache.clear();
      curveInflight.clear();
      curveInflightState.clear();
      // And the no-curve fallback's presence answers, charged to the same
      // budget, for the same reason.
      curvePresenceCache.clear();
      venueLookupBudget.reset();
    },
    // The no-curve fallback (CROWD_NO_CURVE_FALLBACK): how the switch is read, its gates
    // and the figure it publishes, for __tests__/noCurveFallback.test.js.
    noCurveFallbackEnabled,
    noCurveFallbackState,
    noCurveFallbackValue,
    noCurveFallbackResponse,
    noCurveFallbackCategory,
    venueHasCurve,
    hourlyAttributionOn,
    NO_CURVE_FALLBACK_SWITCH,
    NO_CURVE_FALLBACK_METHOD,
    NO_CURVE_FALLBACK_MIN_REVIEWS,
    NO_CURVE_FALLBACK_FITTED_ON,
    NO_CURVE_FALLBACK_TYPES_READ,
    NO_CURVE_FALLBACK_MEASURED,
    NO_CURVE_FALLBACK_POPULATION,
    CURVE_ABSENT_RECHECK_MS,
    CURVE_CACHE_TTL,
    BASELINE_CACHE_TTL,
    neighborCacheSize: () => neighborCache.size,
    selfBaselineCacheSize: () => selfBaselineCache.size,
    // The R4-I2 budget on neighbour range scans, for
    // __tests__/neighborCacheBucketing.test.js.
    NEIGHBOR_USER_HOURLY,
    NEIGHBOR_USER_DAILY,
    neighborBudgetRemaining: (userId) => neighborUserBudget.remaining(userId),
    neighborInflightSize: () => neighborInflight.size,
    __resetNeighborCaches: () => {
      neighborCache.clear();
      selfBaselineCache.clear();
      // Tests only. Production code must never reset a spending counter.
      neighborUserBudget.reset();
    },
    getMetadata: () => metadata,
    getSession: () => session,
    // The metadata file init() loads, so scripts/birdie/birdieEval.js answers
    // as the artifact serving loads without restating where it lives.
    META_PATH,
    // Read-only: nothing here changes what predictBusyness does.
    qmapEnabled,
    NEIGHBOR_BOX_DEG,
    HARVESTED_STATUS,
    DEVIATION_WEIGHT,
    DEVIATION_MIN_READINGS,
    DEVIATION_CLAMP,
    DEVIATION_MAX_AGE_MS,
    serveMode,
    nowcastEnabled,
    SERVE_MODES,
    CURVE_OFFSET_WEIGHT,
    NOWCAST_MAX_LAG_HOURS,
    NOWCAST_READINGS_KEPT,
    OFFSET_WINDOW_HOURS,
    OFFSET_MAX_READINGS,
    OFFSET_READINGS_KEPT,
    parseOffsetReadings,
    trailingOffsetBefore,
    switchedArithmeticOn,
    NOWCAST_MODEL_FITTED_ON,
    NOWCAST_WEIGHTS,
    SERVE_MEASURED,
    SERVE_MEASURED_POPULATION,
    SERVED_ACCURACY,
    servedAccuracyHeadline,
    venueSlotOf,
    slotDayNumber,
    nowcastBucket,
    pickNowcastReading,
    isFreshReading,
    parseRecentReadings,
    nowcastBaseKey,
    curveOffsetScore,
    applyNowcast,
    switchedMeasurement,
    SWITCHED_UNMEASURED,
    servedModelVersion,
    servedConfidence,
    // The figures measured on real readings, for
    // __tests__/confidenceHonesty.test.js.
    REAL_READINGS_MEASURED,
    artifactFigure,
    // CROWD_MONTH_SUPPORT and CROWD_ZERO_CURVE_MODEL, for bandEval.js and
    // __tests__/mlServingFixes.test.js.
    MONTH_SUPPORT,
    ZERO_CURVE_FITTED_ON,
    ZERO_CURVE_ALSO_SERVES,
    ZERO_CURVE_ALSO_MEASURED,
    zeroCurveMeasuredOn,
    MONTH_SUPPORT_MEASURED,
    MONTH_SUPPORT_POPULATION,
    monthSupportEnabled,
    zeroCurveModelEnabled,
    monthSupportFor,
    monthSupportBatch,
    averageMonthOutputs,
    monthReachesNumber,
    monthSupportServes,
    zeroCurveServes,
    storedZeroSlot,
    getRecentDeviation,
    recentDeviationEntry,
    // The live and sports feature families, for bandEval.js and the parity
    // suites (mlLiveFeatureParity, mlSportsParity).
    LIVE_FEATURE_NAMES,
    LIVE_MISSING_AGE_H,
    LIVE_FEATURE_DEFAULTS,
    artifactReadsLiveFeatures,
    artifactLearnsOffset,
    liveFeatureValues,
    liveFeaturesUsedReadings,
    SPORTS_FEATURE_NAMES,
    SPORTS_DIST_CAP_KM,
    SPORTS_LOCAL_KM,
    SPORTS_HOME_NEAR_KM,
    SPORTS_CACHE_TTL_MS,
    artifactReadsSportsFeatures,
    buildSportsTable,
    sportsFeatureValues,
    getSportsTable,
    __resetSportsCache: () => { sportsCache = null; sportsInflight = null; },
    // Tests only: the offset/readings cache and the switched-answer counters.
    __resetRecentDeviationCache: () => {
      deviationCache.clear();
      switchedCounts.curveOffset = 0;
      for (const k of Object.keys(switchedCounts.nowcastByLag)) switchedCounts.nowcastByLag[k] = 0;
    },
  },
};
