// ---------------------------------------------------------------------------
// ML Crowd Predictor — loads ONNX model, serves predictions
// Falls back to rule-based crowdEngine.js if model not available
// ---------------------------------------------------------------------------

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crowdEngine = require('./crowdEngine');
// Namespace require, not destructured: predictHourlyForecast reads
// weatherService.getHourlyForecast at call time, which is also the seam
// __tests__/serveTrainSkew.test.js stubs.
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
// See the block in getNearbyEvents; entries live only for the duration of a
// single fetch and are removed in a finally.
const eventInflight = new Map();
// The same for a strip's wide call. See prefetchEventRange.
const eventRangeInflight = new Map();
const EVENT_CACHE_TTL = 60 * 60 * 1000; // 1 hour
// How long a lookup that DID NOT SUCCEED is remembered. Same value and same
// reasoning as weatherService's WX_NEGATIVE_TTL; the long version sits at the
// cache read in getNearbyEvents.
const EVENT_NEGATIVE_TTL = 60 * 1000; // 1 minute
const EVENT_CACHE_MAX = 500;
// Upstream budget: the public demo builds current + 12h + 24h
// forecasts per card, and each prediction can reach Ticketmaster. Cap the
// daily fan-out here, where every prediction path converges.
let eventDayKey = new Date().toISOString().slice(0, 10);
let eventDayCount = 0;
const EVENT_DAILY_BUDGET = 1500;
// ---------------------------------------------------------------------------
// THE UNAUTHENTICATED SHARE OF IT. Same control as UNAUTH_DAILY in
// utils/placesBudget.js, added for the same reason (money audit).
//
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
//
// WHY 900/600. The reserve is 600 authenticated calls, 40% of the day, the
// same share placesBudget keeps. It is also strictly above EVENT_USER_DAILY
// (400), which is the property worth stating: one account still cannot drain
// the reserve on its own, so it takes two cooperating accounts to do what no
// volume of anonymous traffic can now do at all. There is no per-door event
// sub-ceiling for this to accidentally repeal, so the upward constraint that
// pins placesBudget's 1800 does not apply here.
//
// WHO COUNTS AS ANONYMOUS: only a caller that says so, with
// { anonymous: true }. Absence of a userId is deliberately NOT the signal —
// services/crowdAlerts.js and the ML scripts also pass no id, and they are our
// own traffic rather than unattributable traffic.
const EVENT_UNAUTH_DAILY = 900;
// The unauthenticated slice of eventDayCount, charged IN ADDITION to it.
let eventUnauthDayCount = 0;

// ---------------------------------------------------------------------------
// THE PER-ACCOUNT LEG OF THE EVENT BUDGET (money audit, finding M1).
//
// EVENT_DAILY_BUDGET above is process-wide and has no caller dimension, and it
// was the only spend counter in this repo built that way — utils/placesBudget.js
// and services/birdieUsage.js both carry a per-account leg and both explain at
// length why. What that missing dimension bought:
//
//   POST /api/crowd/batch fans one request out to twenty predictions, so one
//   request is up to twenty cache-missing Ticketmaster calls. 1500 / 20 = 75
//   requests, and apiLimiter allows 200 a minute — about twenty-three seconds
//   of ONE authenticated session. After that allowEventFetch() answered false
//   for every user until UTC midnight and every crowd surface in the product
//   silently lost its event enrichment: the card, the vote list, the
//   alternatives list, the marketing demo, the owner dashboard.
//
// So the ceiling that matters is per ACCOUNT, and it is deliberately set below
// two other numbers in this file. Both relationships are load-bearing; a test
// pins each (__tests__/crowdBatchAmplification.test.js):
//
//   EVENT_USER_DAILY (400) < EVENT_DAILY_BUDGET (1500)
//       One account can no longer exhaust the global allowance for everybody
//       else. It takes four cooperating accounts to do what one used to do in
//       twenty-three seconds, and the per-account hourly cap stretches that
//       over hours rather than seconds.
//
//   EVENT_USER_DAILY (400) < EVENT_CACHE_MAX (500)
//       This is the answer to the cache-FLUSH variant of the same attack, for
//       single-hour lookups: one call writes one entry, so an account's whole
//       day of them is 400 entries, fewer than the cache holds. It does not
//       hold for a strip's wide call, which writes an entry for each of its
//       hours: 21 strips in 21 areas fill the cache. What an evicted area costs
//       is buying it again the next time somebody opens it, inside the budgets
//       above. Keep this inequality if either constant is changed.
//
// WHY 200/HOUR AND 400/DAY and not something tighter. A cold area costs a real
// session about twenty calls for a vote list, plus up to twenty-five for the
// first venue card in that area (the card scores now plus a 24-hour forecast,
// and each forecast hour is its own UTC hour slot in the cache key). Everything
// after that in the same ~1 km bucket and the same hour is free. 200 an hour is
// therefore roughly eight cold venue cards an hour, which is well past what
// browsing looks like, and 400 a day leaves 2x headroom on top. Exceeding it
// degrades gracefully: getNearbyEvents returns "no events", the prediction
// still ships, nothing errors.
//
// WHO IS CHARGED. The per-account leg, only callers that HAVE an account.
// Background producers (services/crowdAlerts.js) pass no userId and are
// bounded by the global ceiling alone, which is right: they are our own
// traffic and there is no account to hold responsible. The unauthenticated
// marketing demo used to be lumped in with them, and EVENT_UNAUTH_DAILY above
// is the correction — it declares itself anonymous and is bounded by a share
// of the day rather than by the global ceiling alone. A userId that is
// supplied but MALFORMED is refused rather than waved through:
// createUserBudget.allow() fails closed on anything that is not a positive
// integer id, matching placesBudget.keyOf().
// ---------------------------------------------------------------------------
const { createUserBudget } = require('../utils/probeBudget');
const EVENT_USER_HOURLY = 200;
const EVENT_USER_DAILY = 400;
const eventUserBudget = createUserBudget({
  name: 'crowd-events',
  hourly: EVENT_USER_HOURLY,
  daily: EVENT_USER_DAILY,
});

// ---------------------------------------------------------------------------
// THE THREE PLACE-KEYED CACHES NOBODY METERED — found by the round-5 sweep
// ---------------------------------------------------------------------------
// The round-4 audit asked for every cache key and every spend counter to be
// enumerated against "which part of this can the caller pick" rather than for
// the reported instance to be patched again. Doing that turned up an instance
// nobody had reported, sitting in this file next to the one that was:
//
//   baselineCache      key `${placeId}_${dow}_${hour}`   miss = 1 Postgres query
//   feedbackCache      key placeId                        miss = 1 Postgres query
//   selfBaselineCache  key placeId                        miss = 1 Postgres query
//
// `placeId` on POST /api/crowd/batch is `v.place_id.slice(0, 256)` — routes/
// crowd.js deliberately does NOT shape-check it, and the comment that argues
// for that reasons only about paid Google calls and about writes. It does not
// account for cache thrash against Postgres. So the key space is every string
// up to 256 characters, against three 2,000-entry FIFOs, and NOTHING meters the
// database leg: twenty venues a request times three caches is up to sixty
// forced round trips per request that can never be served from memory, at
// apiLimiter's 3,000 requests per 15 minutes.
//
// That is R4-I2's arithmetic on a different set of maps, and it is worse in one
// respect: eventCache is protected by the pinned inequality
// EVENT_USER_DAILY(400) < EVENT_CACHE_MAX(500), so one account cannot flush
// what everybody else cached. These three had no equivalent, so the same loop
// also evicts real venues' baselines and feedback and makes THEIR next request
// pay a query too.
//
// TWO GATES, IN THIS ORDER, AND THE ORDER IS THE POINT.
//
//   1. SHAPE, free. A place id that cannot match PLACE_ID_RE cannot match a row
//      in ml_venue_baselines, venue_feedback or ml_venues, because everything
//      that writes those tables writes a real Google place id (the corpus
//      loader, and routes/feedback.js, which shape-checks). So refusing it is
//      not a degradation, it is answering a question whose answer is already
//      known — and it must be FREE, or junk would spend a real user's
//      allowance. This is what collapses the arbitrary-256-char half of the key
//      space, and it costs nothing to be wrong about: the failure contract
//      below is the one a genuine miss already returns.
//   2. BUDGET, charged. Shape alone is not enough and it is important to say
//      why: `spoof-000001`, `spoof-000002`, … are all perfectly well shaped, so
//      an attacker who reads this file simply generates shaped ids instead.
//      The bounded key space is a nice-to-have; the budget is the control.
//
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
//
// FAILING IS SAFE HERE, which is why a ceiling this loose is acceptable. Each
// of the three already has a documented degradation: getBaseline returns 0 (and
// predictBusyness then reads the venue's own popular_times, or hands the whole
// prediction to the rule engine), getUserFeedback returns noFeedback, and
// getSelfBaselines returns null so nothing is subtracted and the neighbour
// count is one too high rather than wrong in the model's favour. A refused
// lookup takes exactly the branch a database error already takes.
// ---------------------------------------------------------------------------
// The shape predicate is IMPORTED, not restated. utils/places.js already owns
// `/^[A-Za-z0-9_-]{6,128}$/` and eight other surfaces already gate on it; a
// second copy here would be two definitions of "could this match a row" free to
// drift apart, which is the same mistake NEIGHBOR_BOX_DEG has a test pinning
// against. (No require cycle: utils/places.js pulls in config/database and
// nothing else.)
const { isPlaceIdShaped } = require('../utils/places');
const VENUE_LOOKUP_USER_HOURLY = 1500;
const VENUE_LOOKUP_USER_DAILY = 5000;
const venueLookupBudget = createUserBudget({
  name: 'crowd-venue-lookup',
  hourly: VENUE_LOOKUP_USER_HOURLY,
  daily: VENUE_LOOKUP_USER_DAILY,
});

// True when this caller may spend one uncached place-keyed Postgres lookup.
// Callers with no account (services/crowdAlerts.js, the unauthenticated demo)
// pass no userId and keep the un-metered behaviour, exactly as allowEventFetch
// decides it; a SUPPLIED but malformed id is refused rather than waved through.
function allowVenueLookup(placeId, userId) {
  if (!isPlaceIdShaped(placeId)) return false;
  if (userId != null && !venueLookupBudget.allow(userId)) return false;
  return true;
}

// `userId` is optional; see WHO IS CHARGED above.
//
// ORDER MATTERS. The global ceiling is READ first and INCREMENTED last, with
// the per-account charge in between, so a call the global budget was going to
// refuse never eats one of the caller's units. Same all-or-nothing rule
// utils/placesBudget.js states: a partial charge must never leave the caller
// believing it may proceed.
function allowEventFetch(userId, opts) {
  const anonymous = !!(opts && opts.anonymous);
  const today = new Date().toISOString().slice(0, 10);
  if (today !== eventDayKey) { eventDayKey = today; eventDayCount = 0; eventUnauthDayCount = 0; }
  if (eventDayCount >= EVENT_DAILY_BUDGET) return false;
  // Checked before either counter moves, so a refused call is charged nothing
  // on either leg. This is the reserve: EVENT_DAILY_BUDGET - EVENT_UNAUTH_DAILY
  // calls a day that no volume of anonymous traffic can reach, through this
  // door or one added later, because every event fetch in the product comes
  // through this function.
  if (anonymous && eventUnauthDayCount >= EVENT_UNAUTH_DAILY) return false;
  if (userId != null && !eventUserBudget.allow(userId)) return false;
  eventDayCount++;
  if (anonymous) eventUnauthDayCount++;
  return true;
}

// ---------------------------------------------------------------------------
// HOW OFTEN DOES THE TRAINED MODEL ACTUALLY ANSWER. Added 2026-08-26, because
// nothing in this repo had ever counted it, and the crowd number is the one
// differentiated claim the product makes.
//
// predictBusyness has five exits and only one of them is the model. The other
// four are honest refusals that return crowdEngine's category curve, and the
// most common of them by a wide margin is `rule_engine_no_baseline`: a delta
// model reconstructs score = baseline + clamp(delta), so a venue with no row in
// ml_venue_baselines cannot be scored by it at all. With
// CROWD_NO_CURVE_FALLBACK on, that exit answers some of those venues from the
// artifact's category table instead (NO_CURVE_FALLBACK_METHOD), which is
// neither the model nor the rule engine and is counted as its own leg.
//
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
// Which venues to collect next is a product decision, not a bug to patch here.
// What was missing is the number to make it on: the split is invisible in the
// payload (a client sees one card either way), invisible in the logs (no line is
// written per prediction), and invisible in the database (nothing is stored).
// These counters are the cheapest thing that makes it visible.
//
// IN MEMORY AND PER PROCESS, deliberately, exactly like eventBudgetStatus above.
// A counter that needed a table would need a migration, a write on the hottest
// path in the API, and a retention policy, to answer a question a restart-scoped
// tally already answers. Read it, do not gate on it.
//
// VISIBLE SINCE 2026-08-26, AND THE WIRE HAS ITS OWN GUARD. GET
// /api/admin/costs serves this block (routes/admin.js, through
// meterBlockOrNull, after the meterOrNull null-bug costModel.test.js
// documents), and the admin Revenue screen renders it
// (frontend/src/screens/RevenueScreen.js, the predictionCoverage panel). The
// paragraph that stood here said the counter was read by nothing but its own
// test; that was true on the morning of 2026-08-26 and false by that evening,
// and it kept saying it for two more days, which is its own small lesson in
// comments that describe wiring.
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

// Takes one count back, for an answer that was replaced before anybody was
// served it (agreeWithStrip, through uncountAnswer below), so one venue-hour
// is still counted once. A key that falls to zero goes, so byMethod reads as
// if it had never been counted.
function uncountPrediction(method) {
  const key = typeof method === 'string' && method ? method : 'unknown';
  if (!(predictionMethodCounts[key] > 0)) return;
  predictionMethodCounts[key] -= 1;
  if (predictionMethodCounts[key] === 0) delete predictionMethodCounts[key];
}

// HOW MANY OF THE `ml` ANSWERS A SWITCH MADE (CROWD_SERVE_MODE,
// CROWD_NOWCAST_ENABLED). `ml` above still counts every venue-hour the corpus
// path answered, whichever arithmetic it used, because what that tally exists
// to show is the corpus path against the rule engine. These say how much of it
// the model's own delta did NOT produce, so the panel that reads "answered by
// the model" can say so when it was the curve instead.
const switchedCounts = { curveOffset: 0, nowcastByLag: { 1: 0, 2: 0, 3: 0, 4: 0 } };

function countSwitchedArithmetic(curveOffset, nowcast) {
  if (curveOffset) switchedCounts.curveOffset += 1;
  if (nowcast && switchedCounts.nowcastByLag[nowcast.bucket] !== undefined) {
    switchedCounts.nowcastByLag[nowcast.bucket] += 1;
  }
}

// WHAT ONE ANSWER ADDED TO THE COUNTERS ABOVE, read off the answer itself:
// its method (countPrediction) and, for a number a switch made, the arithmetic
// countSwitchedArithmetic recorded. A model answer carries that as serveMode
// and nowcast whenever either switch is on; with both off it added no
// switched count and carries neither field, so the two cannot disagree. Read
// off the answer rather than off the switches as they stand now, which may
// not be what they were when it was counted.
function countsAddedBy(answer) {
  return {
    method: answer ? answer.predictionMethod : undefined,
    curveOffset: Boolean(answer && answer.serveMode === 'curve_offset'),
    nowcast: (answer && answer.nowcast) || null,
  };
}

// Takes back everything countsAddedBy says an answer added, for an answer
// replaced before anybody was served it (agreeWithStrip): the method count,
// its curve_offset answer and its nowcast lag bucket. Taking back the method
// alone left a replaced curve_offset answer counted twice in
// curveOffsetAnswers and in nowcastAnswersByLag, while total and ml counted
// the venue-hour once. Nothing goes below zero.
function uncountAnswer(added) {
  uncountPrediction(added.method);
  if (added.curveOffset && switchedCounts.curveOffset > 0) switchedCounts.curveOffset -= 1;
  const bucket = added.nowcast ? added.nowcast.bucket : null;
  if (switchedCounts.nowcastByLag[bucket] > 0) switchedCounts.nowcastByLag[bucket] -= 1;
}

// Non-consuming read, for routes/admin.js. `modelShare` is the fraction of
// predictions this process answered with the trained model, null while nothing
// has been scored yet rather than 0, because "no data" and "the model never
// answers" are the two readings this panel exists to tell apart.
function predictionCoverage() {
  const byMethod = { ...predictionMethodCounts };
  const total = Object.values(byMethod).reduce((a, b) => a + b, 0);
  const ml = byMethod.ml || 0;
  // The no-curve fallback's answers (CROWD_NO_CURVE_FALLBACK): the category
  // table's typical level, which is neither a venue's own data nor the rule
  // engine, so it is a leg of its own and the three legs still add up to the
  // total. Read by its exact name: it starts with rule_engine for the shipped
  // app builds' sake (crowdEngine NO_CURVE_FALLBACK_METHOD), and a prefix
  // count would put it in the rule engine's leg. Zero whenever that switch is
  // off.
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
    // This used to be the switch alone, and the money hub then said the table
    // was answering beside a server with no model loaded, or with an artifact
    // the table was never measured on, where the gate serves nothing. The
    // switch itself, the reason a set switch serves nothing, and the version
    // the table needs travel beside it, so the panel can say which.
    noCurveFallback: fallback.serving,
    noCurveFallbackSwitch: fallback.switchSet,
    noCurveFallbackOff: fallback.offReason,
    noCurveFallbackFittedOn: NO_CURVE_FALLBACK_FITTED_ON,
    curveOffsetAnswers: switchedCounts.curveOffset,
    nowcastAnswersByLag: { ...switchedCounts.nowcastByLag },
    inMemory: true,
  };
}

// Non-consuming read, for routes/admin.js's cost panel. This ledger is the
// THIRD Ticketmaster counter in the repo (routes/events.js has one at 2000/day
// and services/nightContext.js one at 200/day) and it was the only one with no
// reader, so the panel and services/costModel.js both priced a repo-wide
// Ticketmaster ceiling that was missing 1500 calls a day. Same shape as
// placesBudgetStatus: never gate on this and then call the upstream.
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
// the four event-cache writes each carried their own hand-inlined
// eviction, and two of them had it written out twice. THE DUPLICATE LINE WAS
// DEAD, not a double-eviction — the second `if` re-reads map.size, which the
// first delete has already put below the ceiling, so it never fires. (Checked,
// because the obvious reading of it is wrong and this comment is the only place
// that will say so.) What the duplication actually cost was a reader's
// confidence and four independent copies of a policy that has to match.
//
// Routing every write through the one bounded helper is what matters: the
// ceiling and the refresh-moves-to-the-back rule are now stated once, for this
// cache and the other three alike. (Declared above boundedSet is fine — this is
// only ever called at request time, long after the module body has run.)
function cacheEvents(key, data) {
  boundedSet(eventCache, key, { data, ts: Date.now() }, EVENT_CACHE_MAX);
}

// Baseline cache: key = "placeId_dow_hour" → baseline value
const baselineCache = new Map();
const BASELINE_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours (static data)

// ---------------------------------------------------------------------------
// THE PER-VENUE TRAILING DEVIATION OFFSET.
// ---------------------------------------------------------------------------
// One number per venue: the median of (observed - that venue's own curve) over
// its most recent live readings, precomputed nightly by
// scripts/ml/buildRecentDeviation.js into ml_venue_recent_deviation.
//
// It exists because the model's one measured weakness is how a SPECIFIC venue
// departs from its OWN pattern, which is not a generalisable rule and is
// learned only by watching that place. On the 8,895 provenance-verified live
// September rows production serves, adding it to the curve moved MAE 25.90 to
// 24.53, within-10 32.8% to 35.7% and band-exact 32.1% to 38.0%, improving
// band-exact on 5 of 5 days and in both cities independently.
//
// Five minutes, not 24 hours, unlike the baseline cache above. A baseline is
// static; this tracks a level that moves, and the whole reason a TRAILING
// window beats the static per-venue intercept (which measured HARM at depth
// >= 50) is that it does not average across drift. Caching it for a day would
// reintroduce exactly the staleness the design exists to avoid.
const deviationCache = new Map();
const DEVIATION_CACHE_TTL = 5 * 60 * 1000;

// HALF, and the half is measured rather than cautious. At w=1.0 the gate slice
// shows within-10 +4.3pp but MAE +0.289 with a confidence interval that crosses
// zero; at w=0.5 all three of MAE, within-10 and band-exact move the right way
// with every interval excluding zero. w=0.5 is the weight that clears the bar
// every refuted candidate failed, so it is the weight that ships.
const DEVIATION_WEIGHT = 0.5;

// One reading is an anecdote. Two is the smallest number from which a median
// means anything, and it is where the measured depth table starts gaining.
const DEVIATION_MIN_READINGS = 2;

// If the builder has not run in a week, the stored single offset (`data`, the
// number served with both switches off) describes a level the venue may have
// left. Refusing it is free: the prediction falls back to exactly what it
// published before this feature existed.
//
// The limit applies to that offset only, not to the strict one. The row's
// updated_at moves only when a collector run writes at least one live row, so
// on a silent feed this limit dropped every venue's strict offset seven days
// after the last productive run, three weeks before the readings themselves
// expire: each reading already ages out on its own clock inside the 28-day
// window of trailingOffsetBefore. Replayed on 28 outage onsets, that drop cost
// 3.75 points of exact level [3.40, 4.18] on days 7 to 13 of a silence.
const DEVIATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// A GUARD ADDED HERE, not part of what the research measured, and SIZED AGAINST
// THE REAL DISTRIBUTION after the first build rather than guessed.
//
// It was written as +/-30 with the claim that it would "bind on almost
// nothing". That was wrong, and measuring the first production build is what
// caught it. Across the 1,048 venues that clear the two-reading floor:
//
//   |offset| > 30   221 venues  21.1%
//   |offset| > 40   110         10.5%
//   |offset| > 50    44          4.2%
//   |offset| > 60    17          1.6%
//
// Worse than the rate, +/-30 was ASYMMETRIC in effect. The distribution is
// skewed negative (mean -11.1, median -10.0, p05 -49.1, p95 +29.1), so a
// symmetric 30 clipped most of the negative tail and almost none of the
// positive one. It would have systematically suppressed corrections in the one
// direction the data says is most common, silently, on a fifth of venues, and
// none of that was in the measurement the feature rests on.
//
// 50 matches DELTA_CLAMP_HI, which is this file's existing precedent for
// bounding a correction to a 0-100 score, and it binds on 4.2% instead of 21%.
// A venue genuinely running fifty points under its own curve is a venue whose
// curve is wrong, which is a corpus problem to fix rather than a number to
// clip.
const DEVIATION_CLAMP = 50;

/**
 * The venue's recent deviation, or null when there is nothing usable.
 *
 * Never throws: a failure here must degrade to the number this function did not
 * exist to change, not take a prediction down with it.
 */
async function getRecentDeviation(placeId) {
  const entry = await recentDeviationEntry(placeId);
  return entry ? entry.data : null;
}

// The statement the offset has always been read with. With the nowcast off it
// is sent byte for byte as it was, so a switched-off server asks the database
// exactly what it asked before the nowcast existed.
const RECENT_DEVIATION_SQL = `SELECT offset_pct, n_readings, updated_at
         FROM ml_venue_recent_deviation
        WHERE google_place_id = $1`;
// With either switch on, the same row and two more columns, both written by
// scripts/ml/buildRecentDeviation.js after every hourly sweep: the venue's
// newest live readings for the nowcast (migration 092), and the readings the
// offset is a median of, each with its slot and its deviation (migration 093),
// from which a switched number recomputes its offset strictly before the hour
// it scores (trailingOffsetBefore). Still one indexed read on the primary key,
// cached with the offset, so the switches add no query.
const RECENT_DEVIATION_SWITCHED_SQL = `SELECT offset_pct, n_readings, updated_at, recent_readings, offset_readings
         FROM ml_venue_recent_deviation
        WHERE google_place_id = $1`;

// Whether either switch is on, which is when the row is read with its
// readings and a number's offset is the strict one. The same test
// predictBusyness makes, so the cache and the arithmetic never disagree.
// CROWD_SERVE_MODE counts as on for any mode but 'model': curve_offset, and
// model_when_fresh, which needs the readings to choose its side and serves
// either side's switched arithmetic.
function switchedArithmeticOn() {
  return serveMode() !== 'model' || nowcastEnabled();
}

// The cached row: `data` is the offset exactly as getRecentDeviation has
// always returned it. Present only when the entry was read with a switch on:
// `readings`, the parsed recent-readings list or null; `offsetReadings`, the
// parsed offset readings or null; and `fresh`, whether the row was read. The
// strict offset's readings carry their own 28-day window, so the row's age is
// not a second gate on them (see DEVIATION_MAX_AGE_MS).
//
// HOW STALE A READING CAN BE HERE. The builder runs once an hour, after the
// sweep that starts at :07 (and after a full baseline refresh, on the rare run
// that has one; the targeted one runs before the sweep), so a
// reading taken in hour H is in the table by the end of hour H in the usual
// case. A stale entry never reaches the number as a wrong age: the nowcast
// measures a reading's age from its own venue-local slot to the slot being
// scored and weighs it by that lag, so a reading that arrived late is weighed
// as the older reading it is, and a builder that stops running ages every
// reading past NOWCAST_MAX_LAG_HOURS within half a day. What a stale entry
// costs is the newer reading: one read at :57 carried the reading from two
// hours back into the next hour's numbers until :02, when the hour-old one
// was already in. So since 2026-11-23 an entry never lives past the next
// turn of the hour, nor, read in the first minutes after one, past the minute
// that hour's readings are in by (utils/liveReadingsClock.js).
async function recentDeviationEntry(placeId) {
  if (!pool || !placeId) return null;

  // With a switch on, or for an artifact that takes the live features as
  // inputs (artifactReadsLiveFeatures). Neither, and the statement is the one
  // it has always been.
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
    // THE LABEL QUARANTINE (services/labelQuarantine.js, 2026-11-27). The
    // stored single offset (offset_pct) is a median the builder writes apart
    // from the reading list beside it, so the list cannot vouch for it: it is
    // refused whenever the 28 days before the builder's run could hold a
    // quarantined reading (overlapsQuarantine, widened a day each way for the
    // venue's time zone), and also whenever the list it was read with holds
    // one. The cost is a clean median refused until 28 days after a window
    // closes (about 25 December for the November one), answered with no offset.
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
    // The readings do not share the offset's floor or its age limit: one
    // reading an hour ago is the nowcast's best evidence and an anecdote to
    // the median, and the nowcast has its own limit, on the reading's age.
    if (withReadings) {
      // Quarantined readings leave both lists here, at the one read production
      // makes, not inside the parsers: bandEval.js and the tests call those on
      // lists they build themselves, and the corpus they read is quarantined
      // where it is read (bandEval.readCorpus).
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

// The stored list, read defensively: pg hands JSONB back parsed, a string is
// parsed here, and an entry that is not a whole reading (a value outside 0-100,
// a date that is not a date, an hour outside the clock) is dropped rather than
// guessed at. Newest first, as the builder writes it; sorted again anyway, so
// the pick below never depends on the writer's ordering.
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

// A number field of a stored reading, or null when it is not one. Number()
// alone turns null, false, '' and [] into 0 and true into 1, which would read
// a missing hour as midnight and a missing deviation as "exactly the curve".
// Only a finite number, or a string that is a plain decimal numeral (how a
// hand-written or re-serialised row could carry one), is a value here.
const STORED_NUMERAL = /^\s*-?\d+(\.\d+)?\s*$/;
function storedNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && STORED_NUMERAL.test(raw)) return Number(raw);
  return null;
}

// Days since the epoch for a 'YYYY-MM-DD' venue-local date, or null. The
// nowcast counts lag in venue-local wall-clock hours, on the same slot numbers
// scripts/ml/train/bandEval.js replays them on. Only a string, and only a
// calendar date: String() would let ['2026-09-06'] through, and Date.UTC
// rolls '2026-02-31' over into March instead of refusing it.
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

// ---------------------------------------------------------------------------
// THE OFFSET A SWITCHED NUMBER READS: STRICTLY BEFORE THE HOUR IT SCORES.
//
// offset_pct is the median over the venue's newest readings as of the
// builder's last run, and the builder runs right after each hourly sweep. A
// card for hour H served after H's sweep therefore reads an offset that
// includes H's own live reading, the reading that number is scored against.
// With both switches off that is how the offset has always been served, and it
// stays that way here: changing it would change today's number. A number a
// switch made reads the offset recomputed from the stored readings with every
// reading at or after the target slot left out, which is exactly the offset
// scripts/ml/train/bandEval.js replays and measured the switches' weights and
// confidence figures on (it calls these two functions).
//
// The builder's window and depth, restated because requiring that module opens
// the database; __tests__/mlServeModes.test.js pins them against its source.
// It stores OFFSET_READINGS_SLACK readings beyond the depth so that the target
// hour's own reading (and a few more after it, for a card served for an hour
// already past) can be dropped with twenty still left to take the median of.
const OFFSET_WINDOW_HOURS = 28 * 24;
const OFFSET_MAX_READINGS = 20;
const OFFSET_READINGS_SLACK = 4;
const OFFSET_READINGS_KEPT = OFFSET_MAX_READINGS + OFFSET_READINGS_SLACK;

// The stored offset readings (migration 093), read as defensively as the
// nowcast's: pg hands JSONB back parsed, a string is parsed here, and an entry
// without a whole slot or a finite deviation is dropped. Newest slot first;
// entries in one slot keep the writer's order, so the take below is the same
// on every read.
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

// The trailing offset as of the start of `targetSlot`: the median deviation of
// the newest OFFSET_MAX_READINGS readings with a slot strictly before it and no
// more than OFFSET_WINDOW_HOURS before it, under the same floor and clamp as
// the stored offset. Null when fewer than DEVIATION_MIN_READINGS qualify, or
// when there is no list to read (the builder has not written one yet), in
// which case a switched number carries no offset rather than a leaky one.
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

// these maps are keyed by caller-supplied place ids/coords (the batch
// endpoint), so without a ceiling they grow forever. Oldest-first eviction —
// Map iteration order is insertion order.
//
// DELETE THE KEY FIRST. Map.set on an existing key keeps its ORIGINAL
// position in the insertion order, so an oldest-first policy over a map that is
// refreshed in place evicts the entries that get re-read the most — exactly
// backwards, and exactly the bug services/weatherService.js setCache already
// documents finding in itself. It costs money in this file too: an evicted
// baseline or neighbour entry is another database round trip, and an evicted
// event entry is another paid Ticketmaster call.
//
// Evicting BEFORE the insert also has to account for the key already being
// present, or refreshing an entry while the map is full throws away a second,
// unrelated entry for no reason and the map settles one below its ceiling.
const PREDICTOR_CACHE_MAX = 2000;
function boundedSet(map, key, value, max = PREDICTOR_CACHE_MAX) {
  map.delete(key);
  while (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, value);
}


// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

// the ship gate written by scripts/ml/train/quick_eval.py was read
// by nobody — init() promoted whatever artifact was on disk. It is now
// honored, and the decision is logged at startup either way.
//
// The gate that matters is `overall_pass`, which quick_eval derives from the
// REALTIME-ONLY holdout slice: rows where the actual busyness differs from the
// popular_times baseline, i.e. the only rows where a delta model can show real
// signal. (The aggregate holdout is ~84% weekly rows where label == baseline by
// construction; its numbers are meaningless as a gate. Pre-round-10 metadata
// wrote overall_pass from those aggregate slices, which is why v2.5.0-starling
// carries overall_pass:false despite quick_eval printing "VERDICT: SHIP".)
//
// an absent or malformed gate used to return promote:true, so any
// hand-edited, truncated or pre-gate metadata bypassed the check silently —
// exactly the case the gate exists to catch. Missing gate now FAILS closed:
// the rule engine serves and the refusal is logged at error level.
//
// Escape hatch: ML_SHIP_GATE_OVERRIDE=true promotes a failing artifact anyway,
// loudly. Intended for local debugging, not production.
function evaluateShipGate(meta) {
  const gate = meta && meta.ship_gate;
  if (!gate || typeof gate !== 'object') {
    // No verdict means nothing has verified this artifact. Do not promote it.
    return { promote: false, reason: 'no valid ship_gate in metadata — the artifact is unverified' };
  }
  // WAS THIS ARTIFACT GATED THROUGH SOMEBODY ELSE'S QUANTILE MAP?
  //
  // quick_eval.py records `score_qmap_fitted_on` on the verdict it writes, and
  // its own comment (train/quick_eval.py, above QMAP_ENABLED) states the
  // exposure plainly: "nothing here compares QMAP_FITTED_ON to the model under
  // test, and it cannot, because export_model.py stamps model_version AFTER
  // this script runs. So a v2.7 candidate would be gated through v2.6's
  // quantile grid and then served unmapped by mlPredictor's version check, and
  // the two numbers would describe different products."
  //
  // The gate cannot catch it. THIS can, because by the time an artifact is
  // loaded both facts exist side by side: the version stamped at export, and
  // the version whose grid the gate actually scored through. A mismatch means
  // the PASS on record was measured on arithmetic this server will not perform,
  // so the verdict is about a different product and is not a verdict about this
  // one. Refusing is the fail-closed direction and costs a rule-engine night;
  // promoting on it ships a model whose only evidence describes something else.
  //
  // Null is not a mismatch: the map was off for that run, which is a state the
  // gate records honestly and both sides agree on.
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

// The ONNX graph consumes POSITIONS. metadata.feature_names is the only record
// of which position means what, and metadata.feature_count is a third copy of
// the same fact — so the artifact and the file describing it can disagree, and
// until an earlier change nothing compared them.
//
// Two failure shapes. If the widths differ, onnxruntime throws on EVERY
// prediction: the catch in predictBusyness swallows it into
// 'rule_engine_fallback' and the product runs on the rule engine indefinitely
// while the logs fill with one identical line per request — a total outage of
// the ML path that looks like the ML path working. If the widths happen to
// match but the ORDER does not, nothing throws at all and every number served
// is confidently wrong; the order itself is unrecoverable from the graph, but
// __tests__/mlPipeline.test.js pins feature_names against the sorted order
// prepare_features.py emits, which is the half that can be checked.
//
// Returns a list of problems; empty means the pair is coherent.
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
  // predictBusyness reads session.outputNames[0] and then .data[0], i.e. it
  // assumes a single-value regression head. An artifact re-exported as a
  // classifier ('label' + 'probabilities') runs without error and hands back a
  // class index that gets clamped into 0..100 and shipped as a busyness score.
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
  // A MODEL THAT CANNOT SAY HOW ACCURATE IT IS MUST NOT BE PROMOTED.
  //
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

// ---------------------------------------------------------------------------
// THE NUMBER ON THE VENUE CARD THAT SAYS HOW OFTEN THIS IS RIGHT.
//
// It used to be metadata.training_metrics.within_15, published verbatim. That
// figure is measured over EVERY training row, and scripts/ml/MODEL-METRICS.md
// section 2 counts what is in that population: 1,565,912 of 1,934,988 rows are
// weekly popular_times snapshots whose label EQUALS the baseline by
// construction. A delta model's correct answer on such a row is zero, and it
// gets it free. Four rows in five are that kind, so the blend is mostly a count
// of how many easy questions were on the test.
//
// The two numbers, from the same run, on the same model:
//
//   blended (all_rows)      within-15  87.3%   <- what users were told
//   realtime_served          within-15  33.3%  <- what production scores
//
// A factor of 2.6. scripts/ml/WITHIN-CITY-EVAL.md then scored the serving
// population a second way, within-city and forward in time, and got within-10
// 20.7% against the blend's 85.1% — so the gap is not an artifact of one split.
// DESIGN-STANDARD.md rule 5 is "never claim what the shipping build cannot support",
// and publishing 87 when the measured figure is 33 is the largest instance of
// that in this repo.
//
// Those are v2.6.0-starling's figures. 2.8.0-starling, the November 2026
// retrain, carries the same two populations: realtime_served within-15 92.6%
// on 1,481,472 rows, and a blended 96.8% over all 3,533,480, of which
// 2,052,008 are weekly snapshots. The rule is the same one: the blend is never
// published. And since 2026-11-27 2.8.0-starling's served slice is not
// published either: 89.3% of its rows are readings the data provider generated
// from its own weekly forecast, so the card carries the figure measured on
// real readings instead (REAL_READINGS_MEASURED, below this function).
//
// SO THIS READS THE SERVED SLICE AND NOTHING ELSE. The trainer writes
// training_metrics_by_population with three keys (all_rows, realtime_served,
// weekly_anchor); realtime_served is `is_realtime == 1 AND baseline > 0`, the
// same serving_population_mask prepare_features filters training with and
// quick_eval.py gates on, and it is the predicate this file's own no-baseline
// guard enforces at request time. It is therefore the population predictBusyness
// is actually asked to score, not an approximation of it.
//
// THREE STATES, AND THE MIDDLE ONE IS THE POINT.
//
//   measured    the slice is there and usable -> publish it, say what it is
//   unmeasured  no slice at all (every artifact exported before 2026-08-15,
//               including models/incumbent/model_metadata.json, which is what
//               production runs) -> LOAD ANYWAY, and say the accuracy is
//               unmeasured instead of quoting the blend
//   malformed   a slice that exists but is garbage (a string, NaN, out of
//               range, a row count of zero) -> refuse at load, fail closed
//
// WHY `unmeasured` LOADS, written down because the first version of this change
// refused it and that was wrong. Refusing an artifact does not merely drop the
// delta layer — it unloads this whole module, and getBaseline with it. The
// per-venue curves in ml_venue_baselines (the ones migration 023 put back on the
// venue-local clock) are the good layer: KOME in Lehigh reads 65 at 6 PM off its
// own measured curve, and crowdEngine's generic restaurant category prior is
// what answers instead. So the cost of refusing is not WITHIN-CITY-EVAL's +0.3
// points of within-10; it is every venue in the corpus falling back to a
// category shape. That is a large, user-visible downgrade, and shipping it to
// fix a LABEL would be trading a real regression for a copy fix.
//
// The label is fixable without it. An old artifact still serves its baselines;
// it just does not get to call anything an accuracy. See predictBusyness: the
// published `confidence` for an unmeasured artifact is crowdEngine's own
// input-completeness ladder, the same number and the same meaning the rule
// engine publishes for the same venue, and confidenceMeasurement.means says
// 'input_completeness' so nothing downstream can mistake it for a hit rate.
//
// Malformed still fails closed, because garbage in this field is not an older
// honest artifact, it is a broken write, and refusing it is how every other gate
// in this file behaves.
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

  // A percentage measured over no rows is not a measurement. `rows` absent is
  // tolerated (nothing is claimed about the sample size); `rows` present and
  // not a positive count means the slice was computed over an empty or
  // nonsensical population, which is worse than silence.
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

// ---------------------------------------------------------------------------
// THE FIGURE MEASURED ON REAL READINGS, FOR AN ARTIFACT WHOSE OWN FIGURE
// DESCRIBES SOMETHING ELSE (2026-11-27).
//
// readServedAccuracy reads what the trainer measured, and for 2.8.0-starling
// that is the wrong thing to publish. The trainer's realtime_served population
// mixes in readings the data provider generated from its own weekly forecast.
// From 2026-10-23, when its live answers came back after the outage of
// 10-12..10-23, the provider's "live" readings were no longer measurements:
// each venue got one value per weekday and hour derived from the provider's
// weekly forecast, the same number as seven days earlier in 89% to 99% of
// pairs. 1,323,204 of the 1,481,472 rows behind the artifact's 92.6 (89.3%)
// are of that kind. A model scores well on such rows by reproducing the
// provider's numbers, so the artifact's own figure describes agreement with
// the provider, not how often a card is right about a room.
//
// So an artifact in this table publishes the figure measured on real
// readings, with that population and that row count, wherever the published
// figure is chosen: servedConfidence reads this table by the artifact's
// version, so predictBusyness and the replay (scripts/ml/train/bandEval.js)
// publish the same figure, and so does the load log (logServedAccuracy).
//
// 2.8.0-starling: the only real readings it never trained on are Miami's,
// read at 11:00 and 19:00 at 591 venues on 38 dates (2026-09-05..10-12).
// What it publishes is measured in the state the app serves in now. Since the
// label quarantine (services/labelQuarantine.json, 2026-11-28) no generated
// reading reaches the offset or the nowcast, and none has been collected since
// 2026-11-25, so every number the model makes has no reading input. Served
// that way, on Miami's 9,893 real readings at hours with a curve: within 15
// points 37.4% (95% date-block interval 36.1 to 38.6), within 10 points
// 26.3%, mean absolute error 25.8; the stored weekly curve on the same
// readings is within 15 points 38.5%, with a mean error of 28.4. (As served
// with the offsets of Miami's older real readings, on 9,912 of them, it was
// 38.3, the figure published from 2026-11-27 to 11-28. Until the quarantine
// the offsets actually served were built from generated readings, a state no
// real reading measures.)
//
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
//
// AN ARTIFACT NOT IN THIS TABLE publishes exactly what it did before: its own
// figure (readServedAccuracy), or the quantile map's. v2.6.0-starling's 33.3
// was measured on spring readings (2026-03-10..05-18) that behave like real
// ones: a reading equals the same slot a week earlier 16.0% of the time, as
// real readings do. The load gate still reads the metadata alone: a malformed
// slice is refused whatever this table says, and an artifact that carries no
// slice still loads.
// ---------------------------------------------------------------------------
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

// The figure the artifact publishes for a model number nothing else changed:
// the table's, in readServedAccuracy's shape, for a version the table names;
// otherwise readServedAccuracy's own answer, untouched. Never turns a
// malformed slice into a figure: that artifact is refused at load, and under
// the override predictBusyness refuses to publish for it.
function artifactFigure(accuracy, version) {
  if (!accuracy || accuracy.status === 'malformed') return accuracy;
  if (typeof version !== 'string' || !Object.prototype.hasOwnProperty.call(REAL_READINGS_MEASURED, version)) {
    return accuracy;
  }
  const m = REAL_READINGS_MEASURED[version];
  return { status: 'measured', percent: m.within15, metric: 'within_15_real_readings', population: m.population, rows: m.rows };
}

// Concurrency: init() used to flip a `loadAttempted` flag SYNCHRONOUSLY and only
// then await InferenceSession.create(). Everything before that await is
// synchronous, so a second caller entering during the load saw the flag already
// set, read `useML` while it was still false, and was told there is no model.
// On a Railway cold boot — or the public demo scoring twenty venues in one
// Promise.all — that meant some venues on one screen were scored by the model
// and the rest by the rule engine, with nothing anywhere saying so. Callers now
// share the load promise, so the answer is "wait", not "no".
//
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
  // A two-head artifact (see loadTwoHead) is model_metadata.json plus
  // profile.onnx and deviation.onnx; there is no crowd_model.onnx for it to
  // be missing. Every other artifact is checked exactly as before.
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

    // The two-head candidate shape. Unreachable until a metadata whose
    // label_type is 'two_head' is placed in models/; the shipped delta
    // artifact never enters this branch. Everything below it is the
    // single-head path, unchanged.
    if (candidate.label_type === 'two_head') {
      return loadTwoHead(ort, candidate, version, gate, overridden);
    }

    // feature-coverage parity check. Any trained feature that this
    // file cannot compute would be silently zero-filled on EVERY prediction —
    // confidently wrong numbers with no error anywhere. That is strictly worse
    // than the rule engine, so it fails closed (same override hatch as the
    // ship gate, for local debugging of a half-migrated feature set).
    const missing = missingFeatureNames(candidate);
    if (missing.length > 0 && process.env.ML_SHIP_GATE_OVERRIDE !== 'true') {
      console.error(`[MLPredictor] REFUSING to promote model v${version}: ${missing.length} trained feature(s) have no inference-side implementation and would be silently zero-filled: ${missing.join(', ')}. Serving rule engine instead.`);
      metadata = null;
      return false;
    }
    if (missing.length > 0) {
      console.warn(`[MLPredictor] ML_SHIP_GATE_OVERRIDE=true — promoting despite ${missing.length} missing feature(s): ${missing.join(', ')}`);
    }

    // Confidence honesty gate. This one refuses GARBAGE only: a served slice
    // that exists and cannot be read is a broken write, and a broken artifact
    // is refused here exactly like a broken graph. An artifact that never had
    // the slice is not broken and still loads — it keeps serving ml_venue_baselines,
    // which is the layer users feel, and gives up only the right to call
    // anything an accuracy (see readServedAccuracy and predictBusyness).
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

    // artifact/metadata coherence. See verifyModelShape — a mismatch
    // is either an ML outage disguised as a working product or a silently
    // wrong vector, so it fails closed like the two gates above.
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

// What InferenceSession.create is handed for the single-head graph. While
// crowd_model.onnx exists it is that path, exactly as before the .gz existed.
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

// The figure is the one servedConfidence publishes for a model number nothing
// else changed (artifactFigure): the real-readings table's for a version it
// names, the artifact's own otherwise.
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

// ---------------------------------------------------------------------------
// TWO-HEAD ARTIFACTS (metadata.label_type === 'two_head').
//
// The v2.7 candidate shape, trained by scripts/ml/train/train_two_head.py. A
// PROFILE head predicts the venue's typical busyness for the slot from the
// clock, the venue's attributes, the category curves and the stored baseline;
// a DEVIATION head predicts how a live reading departs from that profile,
// given every feature the delta model sees plus the stored baseline and the
// profile head's own output (feature name TWO_HEAD_PROFILE_FEATURE). The
// served score is profile plus the clamped deviation: reconstructTwoHeadScore
// below, which train/train_two_head.reconstruct_two_head mirrors and
// __tests__/mlTwoHeadReconstruction.test.js pins.
//
// Each head is its own ONNX graph with its own positional contract:
// metadata.two_head.<head>.feature_names orders that head's vector, and the
// two lists are checked against the graphs at load the way verifyModelShape
// checks the single head. metadata.feature_names stays the union so any
// reader asking "does this model consume temperature" gets the right answer.
//
// Nothing here runs unless a two_head metadata is in models/. The shipped
// delta artifact takes the single-head path above, byte for byte as before.
// ---------------------------------------------------------------------------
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

// One head's declaration, validated. Returns { file, path, featureNames,
// inputName, shapeMeta } or throws with the reason, which loadTwoHead turns
// into a refusal to promote.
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

// The two heads' feature names that buildFeatureMap cannot produce. The
// profile feature is exempt because this file supplies it between the two
// runs; everything else has to come from the map, same rule as the single
// head's missingFeatureNames.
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

// The live and sports feature names a two-head artifact lists, at the top
// level or in either head. scoreTwoHead builds its map WITHOUT the live and
// sports context (predictBusyness gathers it only for the single head), so
// both heads would read those columns at their no-context defaults, and a
// top-level recent_offset would also switch off the post-model offset
// (artifactLearnsOffset) that no head actually received. Rather than serve
// that silently, such an artifact is refused at load; wiring the context
// into two-head scoring is the change that would lift this.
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

// One head's raw output, or a throw for anything that is not a finite number,
// which the caller's catch turns into the rule engine. Same guard as the
// single-head path, applied to each head in turn.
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
// No extremes push and no score quantile map: both were fitted to the delta
// model's output distribution and belong to it.
function reconstructTwoHeadScore(profile, deviation, clamp) {
  const [lo, hi] = clamp;
  const curve = Math.max(0, Math.min(100, profile));
  const correction = Math.max(lo, Math.min(hi, deviation));
  return Math.max(0, Math.min(100, Math.round(curve + correction)));
}

// ---------------------------------------------------------------------------
// Baseline Lookup (from precomputed ml_venue_baselines table)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// THE ml_venue_baselines HOUR-AXIS BUG — DATA FIX SHIPPED 2026-08-15; ONLY
// THE RETRAIN REMAINS. Found 2026-08-14 chasing a user report of a well-known
// dinner restaurant reading ~20% at 6 PM. The `hour` column this function
// reads IS a venue-local hour now (see STATUS below); the record of what was
// wrong is kept here because it is the best one that exists.
//
// THE WRITE SIDE, as it was. scripts/ml/collectWeekly.js iterated BestTime's
// `day_raw` array and wrote the ARRAY INDEX into ml_training_data.hour:
//
//     for (let hour = 0; hour < day.hours.length && hour < 24; hour++) {
//       const busyness = day.hours[hour];        // day.hours = day.day_raw
//       ... venue.id, jsDayOfWeek, hour, ...
//
// BestTime's day_raw does not start at midnight — its day runs 06:00 to 05:59,
// so day_raw[0] is the venue's 6 AM and day_raw[18] is the venue's MIDNIGHT.
// scripts/ml/buildBaselines.js then copied that column verbatim into
// ml_venue_baselines.hour. So the stored key was a bucket index:
//
//     stored_hour = (venue_local_hour - 6) mod 24
//
// THE PROOF, from the shipped artifact rather than from the vendor's docs.
// scripts/ml/models/model_metadata.json carries category_baselines derived from
// that column before the fix. Read literally they are impossible: restaurants
// peak at 12:00-14:00 every day of the week and bottom out at midnight; bars
// peak at 13:00-15:00; nightclubs peak at 17:00 and are emptiest at 00:00; gyms
// peak at noon. Add six hours and every one of them lands where it belongs —
// restaurants 18:00-20:00, bars 19:00-21:00, nightclubs 22:00-23:00, gyms
// 18:00, museums 14:00, and every trough at 04:00-07:00. 84 of the 91
// (category, day) peaks fall in stored buckets 6..15, i.e. local noon to 9 PM.
// __tests__/dinnerPeakAccuracy.test.js pins that arithmetic — against the
// ARTIFACT, which is still the pre-fix vintage, so it still holds today.
//
// WHAT IT COST. This model is `label_type: 'delta'`: predictBusyness returns
// baseline + clamp(delta, ±30), so the baseline IS the answer and the model
// only nudges it. A 6 PM request read stored slot 18, which held the venue's
// LOCAL MIDNIGHT busyness. For a restaurant the pre-fix corpus average at that
// slot was 45 against 60 for the true 6 PM slot and 65 at the real dinner peak
// — and a single venue that genuinely empties out overnight read far lower
// than any of those. That is exactly the reported symptom: a dinner venue
// reading a small-hours number at dinner.
//
// WHY THE FIX COULD NOT LIVE HERE, and why no shift was ever applied to this
// lookup. The obvious patch was to shift the read by six. It was wrong,
// because the corpus did not have ONE clock: collectWeekly.js wrote the
// BestTime bucket index while collectRealtime.js wrote the TRUE venue-local
// hour, collectRealtime's baseline refresh averaged both conventions into the
// same slot, and the DELTA LABEL the model was trained on was itself computed
// against a slot six hours off. No shift applied here was right for both
// halves, and there was no holdout on this side to check a guess against. So
// the fix went to the data, not to the read — which is what has now happened:
//
// STATUS 2026-08-18 — ALL FOUR STEPS SHIPPED. The collector, the backfill, the
// single baseline writer and now the weights are all on the venue-local clock.
//   1. DONE. scripts/ml/collectWeekly.js writes (index + 6) % 24 as the hour,
//      rolls day_of_week forward for slots 18-23, and declares
//      hour_axis = 'venue_local' on every row it writes.
//   2. DONE. Migration 023_backfill_ml_weekly_local_hours.sql applied the same
//      transform to every existing weekly row and rebuilt ml_venue_baselines
//      from the corrected rows. Applied in production 2026-08-15, verified
//      against schema_migrations 2026-08-16: 3,454,955 weekly rows on
//      hour_axis = 'venue_local', ZERO rows left on the BestTime index. The
//      query below therefore reads a real wall clock.
//   3. DONE. scripts/ml/collectRealtime.js's baseline refresh now delegates to
//      buildBaselines.refreshCollectedBaselines() (one writer, one definition,
//      with the collection_mode = 'weekly' filter), and its per-row baseline
//      stamp filters on collection_mode = 'weekly' AND
//      hour_axis = 'venue_local'. The two-clock blend cannot recur.
//   4. DONE 2026-08-18. v2.6.0-starling is trained on the corrected corpus and
//      exported from the fresh 44-column re-export, so the WEIGHTS now sit on
//      the same wall clock this query reads. The proof is in the artifact, not
//      in this comment: category peaks in local 17:00-23:00 went from 2 of 91
//      to 53 of 91 and lunchtime peaks from 35 to 9, and
//      __tests__/dinnerPeakAccuracy.test.js PART 3 fails if a pre-fix artifact
//      is ever served again. The predecessor (v2.5.0-starling) was trained on
//      the mixed-axis corpus and is the artifact that flag exists to catch.
// All four layers now agree, so crowdEngine.ML_BASELINE_AXIS_VERIFIED is TRUE
// as of v2.6.0-starling and describePredictionSupport may return basis
// 'model_holdout' with supported: true for the ML path. It stays true under
// 2.8.0-starling, the November 2026 retrain: the same venue-local corpus with
// the live readings up to 2026-11-11 added, and the same PART 3 holds on it.
// routes/crowd.js still publishes the provenance of every number it serves,
// because the point was never the hedge — it was that an ML answer is labeled
// by what stands behind it rather than asserted, and that is as true when the
// label is good news.
//
// WHAT THE FLIP DOES NOT COVER, because the caution still applies here: the
// confidence integer. It is training_metrics_by_population.realtime_served
// .within_15 (33.3% on v2.6.0-starling), NOT the blended figure (87.3%, then
// 96.8%) that mixes in weekly rows whose label equals the baseline by
// construction (see readServedAccuracy below). For 2.8.0-starling it is not
// the served slice's 92.6% either, which rests mostly on readings the data
// provider generated from its own weekly forecast, but the 37.4% measured on
// real readings (REAL_READINGS_MEASURED, beside readServedAccuracy).
// A verified axis makes the measurement describable; it does not make a
// different, larger number true.
//
// TURN THE FLAG BACK TO false if the served artifact is ever rolled back to a
// pre-2026-08-18 model, because then the weights are on the old axis again.
// ---------------------------------------------------------------------------
// The three slots a baseline answer is blended from: the hour itself and the
// hour either side of it, each carrying its own weekday because 23:00 and
// 00:00 belong to different days. Extracted so the single-slot query below and
// the whole-curve prime further down cannot drift apart on the arithmetic.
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

// The blend itself, over exactly the three rows the query returns: current
// hour 60%, each neighbour 20%, a missing neighbour standing in as the current
// hour so a closed hour either side does not drag the number down. Returns the
// cache ENTRY body rather than a bare number, because the provenance of the
// anchoring row is what baselineProvenanceFor publishes and it must be decided
// here, in the one place that knows which row was the anchor.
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

// ---------------------------------------------------------------------------
// ONE QUERY FOR A WHOLE WEEK, INSTEAD OF ONE PER HOUR.
//
// getBaseline is keyed per (place, day, hour) and reads three rows per call.
// That is right for the crowd card, which asks about one hour. It is badly
// wrong for the callers that walk a venue's entire week: services/
// advisorFacts.js buildWeekAhead scans every open hour of all seven days, so a
// venue open ten hours a day cost SEVENTY sequential round trips, and a 24/7
// venue a hundred and sixty-eight — and it had already fetched the whole curve
// in one query on the line above the loop, then thrown it away and re-read the
// same table an hour at a time. GET /api/advisor/cards paid that twice over
// and POST /api/advisor/ask pays it on every chip tap, both on the request
// path, both against the twenty-slot pool.
//
// This takes the curve the caller already has and computes every slot's answer
// from it with the SAME blend the query path uses, so the loop that follows is
// a hundred cache hits and no queries at all. Nothing here queries, nothing
// here is charged to the venue-lookup budget, and nothing here can be reached
// with a place id the caller did not already pay to read: it only ever writes
// what the caller's own rows say.
//
// Slots the curve has no row for are deliberately NOT primed. getBaseline then
// misses and takes its normal path, which is the honest answer for an hour the
// venue has no data on, and it keeps this function incapable of teaching the
// cache that a slot is zero when nobody looked.
function primeBaselineCache(placeId, rows) {
  if (!placeId || !Array.isArray(rows) || rows.length === 0) return 0;

  const blended = blendCurveRows(rows);
  const ts = Date.now();
  let primed = 0;
  for (const [slot, entry] of blended) {
    boundedSet(baselineCache, `${placeId}_${slot}`, { data: entry.data, ts, meta: entry.meta });
    primed += 1;
  }
  // Rows of the venue's own curve, so the venue has one: the no-curve
  // fallback's question, answered from rows the caller already paid for. This
  // is also how the strip's remembered curve answers it on a replay
  // (primeVenueCurve), as the read that fetched it did. Nothing while the
  // switch is off.
  if (primed > 0) noteCurvePresence(placeId, true, ts);
  // A caller's rows that the remembered read lacks make that read stale (a
  // replay passes the remembered rows themselves, which never contradict).
  if (primed > 0) forgetContradictedCurve(placeId, [...blended.keys()]);
  return primed;
}

// EVERY SLOT OF A WEEKLY CURVE, BLENDED THE WAY ONE SLOT'S QUERY BLENDS IT.
// A map of "day_hour" to the entry blendBaselineRows makes for that slot from
// the slot's own row and its two neighbours out of the same rows, for each slot
// the rows hold and no other. Pure, so the prime above and a caller that wants
// the curve itself (usualDayCurve) read one arithmetic.
function blendCurveRows(rows) {
  const out = new Map();
  if (!Array.isArray(rows) || rows.length === 0) return out;

  // `Number(null)` is 0 and `Number('')` is 0, so a null hour would key itself
  // as midnight and a null weekday as Sunday — a row silently relocated rather
  // than skipped. ml_venue_baselines makes both columns part of its primary
  // key so the query path cannot produce one, but this function takes rows from
  // its caller, and the cheap check is the one that keeps that true.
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

// ---------------------------------------------------------------------------
// ONE CURVE READ PER VENUE PER BURST, NOT ONE PER STRIP.
// ---------------------------------------------------------------------------
// predictHourlyForecast primes the cache above from one whole-week read, which
// is right. What was wrong is that it ran that read EVERY time, having asked
// nothing about what the cache already holds, and one caller builds several
// strips for the same venue inside one request: routes/venueDashboard.js GET
// /intelligence scores today and then each of the next six days, so a single
// cache miss there ran the identical up-to-168-row read SEVEN times and
// replayed primeBaselineCache over the same rows seven times. Six of the seven
// could only ever write what the first had already written.
//
// WHAT IS REMEMBERED IS THE ROWS, NOT THE FACT THAT A PRIME HAPPENED, and that
// distinction is what makes skipping the read safe. baselineCache is bounded
// (PREDICTOR_CACHE_MAX slots, shared with every other venue the consumer app is
// scoring), so "this venue was primed ten minutes ago" is NOT evidence its slots
// are still resident — an evicted curve plus a skipped prime would send every
// hour of the strip back to its own three-row query, which is a worse outcome
// than the read this exists to avoid. Replaying remembered rows through
// primeBaselineCache costs no query and leaves residency exactly as it is today.
//
// COALESCE FIRST, CHARGE SECOND — the rule getNearbyEvents and
// getNeighborActivity already state. A cache is a memory of a FINISHED read, and
// the days of a week view can be asked for concurrently, so without the
// in-flight map six simultaneous misses on one venue would still be six reads.
// allowVenueLookup sits on the far side of both checks, so one read is charged
// where the route paid up to seven: the same reading of "charge what you spend"
// getBaseline applies to its own cache hits, not a discount.
//
// TEN MINUTES, not the 24 hours baselineCache gives a slot. The window only has
// to cover one request's fan-out and a burst of them, and keeping it short is
// what stops a remembered curve from outliving the rows it came from by anything
// material, since every replay restamps the slots it writes. Fifty venues is
// likewise a deliberate ceiling rather than a generous one: these entries hold
// real rows (up to 168 each), so this is the one map in the file where a large
// ceiling would cost memory instead of saving a round trip.
const CURVE_CACHE_TTL = 10 * 60 * 1000;
const CURVE_CACHE_MAX = 50;
const curveCache = new Map();    // placeId -> { ts, rows }: the curve itself
const curveInflight = new Map(); // placeId -> Promise<rows>: reads in flight

// Returns the number of slots primed, the same number primeBaselineCache
// returns, so a caller can tell a prime from a refusal. Callers must treat this
// as the optimisation it is and wrap it: a failed read rejects (see the finally)
// and must never be the reason a strip fails.
async function primeVenueCurve(placeId, userId) {
  if (!pool || !placeId) return 0;

  const cached = curveCache.get(placeId);
  if (cached && Date.now() - cached.ts < CURVE_CACHE_TTL) {
    return primeBaselineCache(placeId, cached.rows);
  }
  const inflight = curveInflight.get(placeId);
  if (inflight) return primeBaselineCache(placeId, await inflight);

  // A refusal primes nothing and is NOT remembered: an account that cannot
  // query must also be unable to teach this map that the curve is covered,
  // which is the rule getBaseline follows when it declines to cache a refused
  // miss.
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
    // The same read says whether the venue has a curve at all, which is the
    // no-curve fallback's question (noteCurvePresence): a yes for any row,
    // and a no for none that stands only if nothing newer has landed since
    // this read was sent. A remembered empty curve replayed above writes
    // nothing, so it never makes an old no look fresh.
    noteCurvePresence(placeId, rows.length > 0, askedAt, sentAfter);
    return rows;
  });
  curveInflight.set(placeId, pending);
  try {
    // primeBaselineCache writes only slots the curve actually has a row for,
    // so an hour this venue has no data on still misses and takes the honest
    // path. It cannot teach the cache that an unmeasured slot is zero.
    return primeBaselineCache(placeId, await pending);
  } finally {
    // Deleted whatever happened, so a read that failed cannot leave a poisoned
    // key behind. Every caller awaits this promise inside its own try/catch,
    // which is why a rejection here cannot escape as an unhandled one.
    curveInflight.delete(placeId);
    if (curveInflightState.get(placeId) === inflightState) curveInflightState.delete(placeId);
  }
}

// THE STRIP'S UNMEASURED HOURS, ANSWERED FROM THE READ THAT JUST HAPPENED
// (2026-11-22).
//
// primeBaselineCache writes only the slots a curve has a row for, and that is
// right for rows a caller hands it: it cannot know a missing slot is empty. But
// primeVenueCurve's read is the venue's WHOLE curve, so a slot it did not
// return has no row, and getBaseline's three-row query for that slot can only
// say what this says: {data: 0, meta: null}, reason 'none', cached for the
// slot's TTL (blendBaselineRows answers 0 whenever the slot's own row is
// missing, whatever its neighbours hold). Before this, the strip asked that
// question again for every such hour, one after another, because the loop
// awaits each hour: a cold card for a venue with no curve ran 24 sequential
// round trips after the read that already knew the answer (production,
// 2026-11-22 18:35:56Z: a 1,491 ms card, about 24 queries at ~58 ms in a row
// on one connection, against 13 ms for the same card warm).
//
// Only THIS strip's slots, at most 24, never the whole week: baselineCache is
// shared and bounded, and 168 zeros per curve-less venue would evict other
// venues' real slots. Only from a fresh read (the one primeVenueCurve just made
// or replayed); a refused or failed read left nothing in curveCache and fills
// nothing. Never over an entry the cache already holds, so a newer positive
// answer from a per-slot read is never replaced by a zero. The entry is stamped
// with the read's own time, not now, so a replayed read cannot stretch a zero
// past the life a per-slot read would have given it.
//
// ONLY FROM A YOUNG READ, AND NEVER FROM A CONTRADICTED ONE (review of
// bb5bb9b7, 2026-11-22). The remembered read can be ten minutes old, and rows
// the collector wrote since are invisible to it: a strip that replayed an empty
// read filled zeros where the per-slot path would have found the rows. So the
// fill trusts only a read made in the last FILL_READ_MAX_AGE_MS, which covers
// one request's fan-out (the card's strip right after its read, the venue
// dashboard's seven strips) and nothing longer; an older read leaves each
// unheld hour to its own query, as before. And a remembered read that any
// newer read has contradicted (a slot read, a caller's rows or a corpus count
// that found rows it lacks) is dropped at once (forgetContradictedCurve), so
// the next strip reads again rather than filling from it.
const FILL_READ_MAX_AGE_MS = 30 * 1000;

// A whole-curve read still in flight when another read sees rows (an earlier pass) was sent before them and may not hold them, but it lands
// after, so the delete below cannot reach it. Its own state says so instead,
// and it is remembered unfillable (primeVenueCurve); its rows still prime the
// slots they hold. One entry per read in flight, created when it is sent and
// deleted when it settles, so nothing can evict it (a bounded map of
// marks lost a held read's mark to fifty other reads).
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
  // An empty remembered read that a later read has contradicted (some read in
  // this process has seen the venue's rows since: curveSeen, which holds
  // nothing while the no-curve fallback is off) is not evidence any more, so
  // it fills nothing and each hour asks for itself, as before.
  if (read.rows.length === 0 && curveSeen(placeId)) return 0;
  const measured = blendCurveRows(read.rows);
  // Every slot is decided BEFORE anything is written. The cache is bounded, so
  // each write can evict its oldest entry, and that can be a later slot of this
  // same strip: deciding as it wrote, the loop found that slot's fresh positive
  // entry gone and wrote a zero over a real baseline (a full cache and a
  // remembered empty read turned a cached 70 into rule_engine_no_baseline;
  // review of bb5bb9b7, 2026-11-22). Decided first, an evicted slot is simply a
  // miss, which its own query answers in the loop, as before.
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

// THE CURVE THE STRIPS JUST READ, for a caller that needs its open hours
// (routes/venueDashboard.js, the week's nights, 2026-11-03). Through
// primeVenueCurve, so it is the same read, the same charge and the same cache:
// a route that has already built a strip for this venue sends no second query.
// Null when the read was refused or the venue has no rows remembered.
async function venueCurveRows(placeId, userId) {
  if (!placeId) return null;
  await primeVenueCurve(placeId, userId);
  const cached = curveCache.get(placeId);
  return cached && Date.now() - cached.ts < CURVE_CACHE_TTL ? cached.rows : null;
}

// ---------------------------------------------------------------------------
// HOW BUSY A VENUE USUALLY IS ON ONE WEEKDAY (2026-11-06).
// ---------------------------------------------------------------------------
// For a day past the next twelve hours, where nothing in this file forecasts:
// Birdie asked about a place "on the 13th" had no crowd answer at all and said
// so in words nobody uses ("Crowds only read twelve hours out"). This is the
// answer it can give instead, made only from the two sources the crowd routes
// already serve and name:
//   'venue_pattern'     the venue's own weekly curve (ml_venue_baselines),
//                       each hour blended with its neighbours exactly as a
//                       slot lookup blends it (blendCurveRows), read through
//                       venueCurveRows, so it is the strips' read, charge and
//                       cache;
//   'category_typical'  for a venue with no curve at all, the category table
//                       (noCurveFallbackValue), on the same gates and only
//                       while CROWD_NO_CURVE_FALLBACK can serve it. A venue
//                       with a curve is never given the table, on any hour.
// No model runs and no live reading enters: a usual night is not a forecast,
// and the callers say so.
//
// THE NIGHT, NOT THE CALENDAR DAY. The day runs from 6 AM to 5 AM the next
// morning, the convention crowdEngine sameNightOffset keeps (the hours before
// 5 AM belong to the night before), so Friday night's 1 AM is Friday's.
// Hours the venue is closed at (crowdEngine isOpenAt, the card's hours) are
// left out.
//
// Returns { source, weekday, hours: [{ day, hour, score }] } in night order,
// or null when nothing can be said: a refused or failed curve read, or a venue
// with no curve the table may not answer for. A venue with a curve and no open
// hour on that weekday comes back with no hours.
const USUAL_NIGHT_FIRST_HOUR = 6;
// A week in which every weekday's date and hour exist on any host clock, for
// asking the category table about a weekday and an hour (it reads getDay and
// getHours, as buildFeatureMap does). January 4, 2026 is a Sunday, and January
// has no clock change anywhere.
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

// `userId` (optional) is the account a cache MISS is charged to — see
// allowVenueLookup. Hits are answered above the gate and cost nothing.
// `miss` (optional): an object this call writes its own miss reason into
// ('none' | 'refused' | 'error', or null on a usable number), so the caller
// reads the reason for ITS zero. The shared map behind baselineMissFor is
// keyed on the slot alone, and two requests for one slot in flight together
// overwrote each other's reason there: a refused lookup was labelled as a
// corpus gap by the neighbouring request's query, which is the one
// misattribution that map was built to end (audit,
// 2026-09-05). The map stays for the cached path, where the reason really is
// a property of the slot.
async function getBaseline(placeId, dayOfWeek, hour, userId, miss = null) {
  if (!pool || !placeId) return 0;

  const cacheKey = `${placeId}_${dayOfWeek}_${hour}`;
  const cached = baselineCache.get(cacheKey);
  // `miss.rowMeta`: the provenance of the entry THIS call answered with (null
  // when it has none: no row for the hour, or no lookup at all), so a caller
  // can tell whether the hour's own row is behind the number it got. Read
  // back out of the cache later it could be another request's newer entry.
  if (cached && Date.now() - cached.ts < BASELINE_CACHE_TTL) {
    if (miss) miss.rowMeta = cached.meta || null;
    return cached.data;
  }

  // Refused misses take the same branch a query error takes, and crucially do
  // NOT write a cache entry — an account that cannot query must also be unable
  // to evict a real venue's baseline. They DO record why, in a separate map,
  // for the reason above noteBaselineMiss.
  if (!allowVenueLookup(placeId, userId)) {
    // TWO DIFFERENT REFUSALS BEHIND ONE GUARD. A place id that is not shaped
    // like one is a standing property of the venue: there is no row for it and
    // there never will be, which is exactly the corpus gap `no_baseline`
    // already names. A budget refusal is momentary and is the one that means
    // "we could not ask". Calling both 'refused' would move every place-id-less
    // venue onto the outage tag and undo the split.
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
      // `source, updated_at` join the SELECT so the answer can say how old it
      // is — see BASELINE_STALE_AFTER_MS. They are read, never filtered on: a
      // stale baseline is still the best number this venue has, and refusing to
      // serve it would drop the venue to the rule engine, which is worse. The
      // fix is to LABEL it, not to withhold it.
      `SELECT day_of_week, hour, baseline, source, updated_at FROM ml_venue_baselines
       WHERE google_place_id = $1 AND (
         (day_of_week = $2 AND hour = $3) OR
         (day_of_week = $4 AND hour = $5) OR
         (day_of_week = $6 AND hour = $7)
       )`,
      [placeId, dayOfWeek, hour, prevDay, prevHour, nextDay, nextHour]
    );

    // Any row is a row of the venue's own curve, so the venue has one, even
    // when this hour blends to zero (noteCurvePresence; nothing while the
    // no-curve fallback is off). No row says nothing about the other hours.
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

    // Weighted average: current hour 60%, neighbors 20% each. The blend and
    // the provenance of the row it anchors on both come from
    // blendBaselineRows, which primeBaselineCache also uses — the two paths
    // must produce the same number for the same rows or a venue's forecast
    // would change depending on which one warmed the cache.
    const entry = blendBaselineRows(rows, dayOfWeek, hour);
    // A usable number clears any recorded miss: the slot is answered now, and
    // leaving the old reason behind would let a resolved outage keep labelling
    // a venue that has since been scored.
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

// WHY THE ZERO CAME BACK.
//
// getBaseline returns 0 for three unrelated reasons — this venue has no row,
// this caller was refused the lookup, or the query threw — and predictBusyness
// reported all three to the coverage counter as `rule_engine_no_baseline`.
// That tag is a claim about the CORPUS, and it is the dominant entry on the
// admin Revenue panel, so a database wobble or a rate-limited account read as
// "the collector has not reached these venues yet". The one number built to
// answer "should we go collect more baselines" answered it wrongly whenever
// the real problem was that we could not ask.
//
// Its own map rather than a field on the baseline cache entry, because the
// refused path must not write a baseline cache entry at all: an account that
// cannot query must not be able to evict a real venue's number. Same TTL, so
// the two expire together and a reason can never outlive the lookup it
// explains. Bounded the same way as every other cache in this file.
const baselineMissCache = new Map();

function noteBaselineMiss(cacheKey, reason) {
  boundedSet(baselineMissCache, cacheKey, { reason, ts: Date.now() });
}

// null when there is nothing recorded, which includes the case where the entry
// aged out — the caller then falls back to the corpus reading, which is the
// safe default because it is the only one of the three that is a standing
// property of the venue rather than a momentary failure.
function baselineMissFor(placeId, dayOfWeek, hour) {
  if (!placeId) return null;
  const e = baselineMissCache.get(`${placeId}_${dayOfWeek}_${hour}`);
  if (!e || Date.now() - e.ts >= BASELINE_CACHE_TTL) return null;
  return e.reason || null;
}

// Drops a slot's cached miss (the zero getBaseline keeps for BASELINE_CACHE_TTL
// when the slot read found no row), so the next lookup of that slot reads the
// table again. A slot holding a usable number is left as it is. Only
// agreeWithStrip calls this, for an hour the category table answered on a miss
// recorded before a read in this process saw the venue's rows: answered from
// that miss again, the hour could never take the rows into account. The miss
// reason beside it is not touched; the lookup that follows writes its own.
function forgetBaselineMiss(placeId, dayOfWeek, hour) {
  if (!placeId) return;
  const cacheKey = `${placeId}_${dayOfWeek}_${hour}`;
  const cached = baselineCache.get(cacheKey);
  if (cached && !(cached.data > 0)) baselineCache.delete(cacheKey);
}

// ---------------------------------------------------------------------------
// BASELINE FRESHNESS
//
// THE DEFECT THIS EXISTS FOR. ml_venue_baselines had no freshness anywhere:
// storeGoogleBaselines wrote ON CONFLICT DO NOTHING, so a row written once was
// never written again, and no read path looked at its age. Realtime collection
// stopped 2026-05-18. Checked read-only against production 2026-08-18: all
// 3,454,955 baseline rows are source='collected', covering 20,569 venues, and
// there is not one source='google' row. A user in December would have been
// served a spring number with nothing on the card saying so.
//
// WHAT `updated_at` ACTUALLY MEANS, because publishing it as "data age" without
// this caveat would be a second dishonesty on top of the first. It is when the
// ROW was last written, not when the venue was last observed. Every collected
// row in production carries 2026-08-15, which is when migration
// 023_backfill_ml_weekly_local_hours.sql rebuilt the table from the corrected
// weekly corpus — months after the observations behind it were taken. So this
// timestamp is an UPPER BOUND on freshness: the underlying data can only be
// older than the row that holds it, never fresher. `basis` says exactly that in
// the payload so nobody has to re-derive it from a migration file.
//
// 90 DAYS, because a baseline is a WEEKLY pattern and a weekly pattern is
// stable across weeks and unstable across seasons: a college bar in August and
// the same bar in November are different venues. One quarter is the shortest
// interval over which the thing being modelled reliably changes. It is a
// labelling threshold, not a gate — nothing stops being served for being stale.
const BASELINE_STALE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

// 30 DAYS for a Google-sourced row to be rewritten from a fresh popular_times
// payload. Google's popular_times is itself a multi-week aggregate of Google's
// own history, so rewriting it faster than it moves would spend writes on
// noise; a month is inside the 90-day staleness threshold with room to spare,
// so a venue that is looked at even once a month can never go stale by neglect.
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

// Provenance of the baseline getBaseline just answered with, read back out of
// the same cache entry. Split out rather than folded into getBaseline's return
// because that return is a NUMBER on which the whole delta reconstruction and
// every existing caller depends; widening it would be a shape change for a
// label. Returns null when there is nothing to say (no row, refused lookup,
// query error, or the entry aged out between the two calls).
function baselineProvenanceFor(placeId, dayOfWeek, hour) {
  if (!placeId) return null;
  const cached = baselineCache.get(`${placeId}_${dayOfWeek}_${hour}`);
  if (!cached || Date.now() - cached.ts >= BASELINE_CACHE_TTL) return null;
  return cached.meta || null;
}

// Store Google popular_times as baselines, and REFRESH them once they age out.
//
// This was `DO NOTHING`, which made every row here write-once-forever: the
// first request that ever touched a venue with no collected baseline fixed its
// numbers permanently, and no later request could correct them however much the
// venue changed. `DO NOTHING` was the right instinct for the wrong clause — the
// thing that must not be overwritten is a COLLECTED row, not an old google one.
//
// Hence the WHERE. A collected row is measured data on the corrected clock
// axis, and it is what the delta model's `baseline_busyness` label was computed
// against (see the axis note above getBaseline); overwriting it with Google's
// coarser popular_times would move the anchor out from under the trained
// weights and bias every score for that venue. A google row has no such claim
// on it, so once it is older than GOOGLE_BASELINE_REFRESH_DAYS the fresh
// payload — which is already in hand, fetched for this very request — replaces
// it. Rows fresher than that are left alone, so a busy venue does not pay 168
// writes per request.
//
// `updated_at` is NULLABLE (the column only has a DEFAULT), and a NULL there
// is read as infinitely old rather than skipped. A row whose age is unknown is
// exactly the row that most needs rewriting, and the alternative — NULL makes
// the predicate NULL, so the row is never touched — is the write-once bug
// again, in a corner where nothing would ever have surfaced it.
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
          // The refresh horizon is BOUND, not interpolated: no SQL in this
          // repo is built by string concatenation, and a constant is not an
          // exception worth making.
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

// Read the current dow/hour baseline straight out of a venue's Google
// popular_times payload, so the FIRST request for a venue can use the ML
// model instead of waiting for storeGoogleBaselines() to land for next time.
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

// ---------------------------------------------------------------------------
// User Feedback Lookup
// ---------------------------------------------------------------------------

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
      // ONE ROW PER REPORTER, AND ONLY RECENT ONES.
      //
      // buildCalibrationAdjustment, which moves the PUBLISHED score, carries a
      // three-reporter minimum, a 28 day window, a per-account leverage cap and
      // a DISTINCT ON (user_id) in its own SQL. This query, which feeds FOUR
      // MODEL FEATURES (avg_user_crowd, log_user_feedback_count,
      // has_user_feedback, avg_prediction_error), carried none of them. So the
      // public number was protected from one account and the model's input was
      // not: routes/feedback.js allows one row per person per venue per two
      // hours, so a single verified account tapping the NFC at its own bar
      // every evening for a month is 300 rows, is 100% of that venue's feature
      // values, and nothing ages them out. The header below already named the
      // property ("this average has no time bound, so one bad row steers the
      // venue's anchor for good") and then acted on the owner case only.
      //
      // KEEP THIS IN PARITY WITH scripts/ml/train/export_training_data.js. The
      // training aggregate had the same shape and now has the same guards; a
      // feature computed one way in training and another at inference is the
      // distribution mismatch this file spends its whole feature-assembly
      // section preventing.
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

// ---------------------------------------------------------------------------
// Feature Engineering (mirrors prepare_features.py)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Live Ticketmaster Event Lookup
// ---------------------------------------------------------------------------

// The event arithmetic lives in services/eventFeatures.js, shared with the
// hourly collector so a live reading stores the values serving computes.
const {
  distanceKm, EVENT_DURATION_HOURS, EVENT_MAX_DURATION_H, HOUR_MS, mapTmEventType,
  MAX_EVENT_ATTENDANCE, estimateTmAttendance, hasCoordinates, EVENT_ZERO,
  eventsObserved, eventsUnavailable, buildEventResult,
} = require('./eventFeatures');

// callers pass a "venue wall clock encoded in server
// time" Date (crowd.js builds clientTime with weekdayOffset + setHours so
// .getHours()/.getDay() read venue-local — that is the feature contract).
// But the Ticketmaster query window is built with .toISOString(), which
// treats that fake Date as a real instant: on a UTC server, "8 PM in Tokyo"
// was queried as 20:00Z — 5 AM Tokyo, up to a half-day off. Same
// wall-clock-vs-instant confusion family as the crowd card's six-day bug.
// When the venue carries Google's utcOffsetMinutes we can recover the true
// instant: wallFields = fake read in server tz, so
//   trueEpoch = fakeEpoch − (serverOffsetWestMin + venueOffsetEastMin) · 60s
// (getTimezoneOffset is west-positive, utcOffsetMinutes east-positive).
// Without an offset we keep the old behavior — wrong-window events are still
// better than none, and most callers with real venues do have the offset.
//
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

// The venue's IANA zone, or null. Read under a guard because a venue object is
// whatever its caller built, and a zone is an improvement, never a reason for
// a prediction to fail.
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

// The real instant a venue wall-clock timestamp stands for: through the zone
// when the venue has one (the offset in force at THAT hour), through the one
// offset it carries otherwise. `nowMs` settles the one hour a year the wall
// clock shows twice; see utils/venueZone.js instantForWallClock.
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

// ---------------------------------------------------------------------------
// THE STRIP'S HOURS: WHICH WALL-CLOCK HOURS, AND THE INSTANT EACH STANDS FOR.
//
// Each slot is { ts, instantMs }. `ts` is what gets scored and labelled (one
// timestamp for both, which is the rule the label note in
// predictHourlyForecast exists for). `instantMs` is the real moment that hour
// starts at the venue, and it is what the slot's weather and event lookups use.
//
// WITH A ZONE, the walk goes from each hour's real start to the next one's on
// the venue's own clock (utils/venueZone.js zoneHourSlots, which the rule
// engine's strip uses too):
//   * spring forward (New York, 2027-03-14): 1 AM is followed by 3 AM. There is
//     no 2 AM on that wall clock, so there is no 2 AM slot.
//   * fall back (2026-11-01): the clock shows 1 AM twice. The strip shows it
//     ONCE, at its first showing (or at the second when the strip starts
//     during it), and the next slot is 2 AM. A person reads that night as
//     having one 1 AM, the model scores a wall-clock hour and would give both
//     showings the same number, and every consumer that counts hours from the
//     first label (crowdEngine's day arithmetic, the per-bar open flags, the
//     charts) keeps working because no label repeats.
//   * a clock that moves by half an hour (Lord Howe Island): the step is to
//     the top of the next hour on the clock, not a fixed 3,600,000 ms. The
//     fixed step fell on the half hour after either change, so every later
//     slot was labelled on the hour while its weather and events were read at
//     half past.
// `count` is the number of slots returned, so a 24-hour strip across the
// spring change covers 25 wall-clock hours and one across the autumn change
// covers 24 wall-clock hours in 25 real ones.
//
// WITHOUT A ZONE, the venue's clock is the one offset it carries (or the
// server's own clock when it carries none), which has no changes to walk, and
// the slots are consecutive wall-clock hours exactly as before. On a UTC host
// that is the old `base + i hours` walk, timestamp for timestamp.
//
// Either way a wall-clock hour this process cannot represent (a DST gap in the
// SERVER's zone, never on Railway) is skipped rather than scored as the hour
// after it under the wrong label.
// ---------------------------------------------------------------------------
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
//
// ZERO IS A COORDINATE. It is the equator and the prime meridian, and the
// crowd batch route snaps caller coordinates to two decimals, so every venue
// within a few hundred metres of either line arrives as an exact 0 (the O2 in
// Greenwich sits at longitude 0.003). The read used to be
// `a || b || c || 0` behind `!lat || !lng` guards, which filed all of those
// venues as having no location: no event listing, no neighbour baseline, and
// on the strip no weather. Only null, undefined and non-finite values are
// missing now. Numbers only: a string coordinate never worked downstream (the
// event cache key calls toFixed on it), so it is treated as absent rather than
// coerced.
function venueCoordinate(...candidates) {
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return null;
}



// `userId` (optional) is the account this cache MISS is charged to. Passing it
// is what gives the Ticketmaster budget a caller dimension — see the block above
// allowEventFetch. Cache HITS are answered before the gate and cost nothing,
// which is the rule utils/placesBudget.js states: charging for a call you did
// not make masks the real burn rate.
// The cache key for one venue at one hour. Lifted out so the range prefetch
// below and getNearbyEvents cannot disagree about where an answer is stored.
function eventCacheKeyFor(lat, lng, ms) {
  const d = new Date(ms);
  const slot = Number.isNaN(d.getTime())
    ? new Date().toISOString().slice(0, 13)
    : d.toISOString().slice(0, 13);
  return `${lat.toFixed(2)},${lng.toFixed(2)},${slot}`;
}

// The stored answer for one key while it still counts as one, or null.
//
// A remembered FAILURE expires in a minute, a remembered ANSWER in an hour.
// Failures are cached at all for the reason weatherService's WX_NEGATIVE_TTL
// states: an outage that is not remembered re-charges the budget on every
// request, so a broken upstream is the fastest way to spend a day. But an
// hour was the wrong length once the advisor started reading `observed`,
// because it holds the venue advisor silent about the street for an hour
// after Ticketmaster has already recovered. Sixty seconds keeps the
// hundredfold reduction and follows a recovery almost immediately.
//
// One helper because two readers ask, and they disagreed. An expired entry
// stays in the map until it is overwritten or evicted. getNearbyEvents checked
// its age and prefetchEventRange did not, so a strip built more than an hour
// after the last one nearby prefetched nothing it needed and then asked for
// each hour in turn: 23 calls, one after another, where a first strip makes 1.
// Production, 2026-12-17 to 12-19: in three slow homepage demo builds the
// featured card, which builds this strip, took 2.0 to 2.8 of 2.6 to 3.6 s.
function eventAnswerInHand(cacheKey) {
  const cached = eventCache.get(cacheKey);
  if (!cached) return null;
  const ttl = cached.data && cached.data.observed === false
    ? EVENT_NEGATIVE_TTL
    : EVENT_CACHE_TTL;
  return Date.now() - cached.ts < ttl ? cached : null;
}

// WHEN TICKETMASTER IS DOWN, ASK TWICE AND STOP.
//
// A remembered failure covers one venue area at one hour, and a strip is 24
// different hours scored one after another. So a Ticketmaster that had stopped
// answering was asked 25 times for one card, each call waiting out its own
// deadline (utils/upstream.js, 6 s): two and a half minutes, against the app's
// 15 s. Every venue card would have failed for want of the one input it can do
// without.
//
// So the provider has a memory of its own. After EVENT_DOWN_AFTER failures in a
// row nobody asks until EVENT_NEGATIVE_TTL after the last one, and each caller
// gets the answer a failed call gives: not observed, with the reason. Whoever
// asks after that asks for real: one more failure closes it again, one answer
// of any kind opens it. Requests that arrive together at that moment each ask,
// as they all did before this existed. One reserved test call would be fewer,
// but a card's own single-hour lookup would take it, and its strip would then
// skip the wide call and buy its hours one by one.
//
// Two, not one, so a single dropped call still leaves the strip its one hour to
// find out with (buyEventRange).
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

// A refused status is about the provider (it broke, or it turned our key away)
// or about this one question. A 400 or a 404 is the second kind, and it is also
// Ticketmaster answering. True for the first kind.
function noteEventRefusal(status) {
  const broken = status >= 500 || status === 401 || status === 403 || status === 429;
  if (broken) noteEventFailure('provider_error');
  else noteEventAnswer();
  return broken;
}

// Both names, because which one arrives depends on the fetch implementation:
// AbortSignal.timeout aborts with a TimeoutError, and undici has historically
// surfaced a plain AbortError for the same event.
function eventErrorReason(err) {
  return err && (err.name === 'AbortError' || err.name === 'TimeoutError') ? 'timeout' : 'lookup_failed';
}

// An answer somebody else brought while this lookup was out, or null. A card
// asks for its current hour and prefetches its strip in the same tick, so the
// strip's answer can arrive first. It stands: two callers of one hour read one
// answer, and "we could not look" never replaces what we saw.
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
// The single hour used to ask for 20, sorted by start, so on a crowded street
// the page could end before the shows that were on.
const EVENT_PAGE = 200;

// The events in a response body. With none, Discovery leaves `_embedded` out;
// a body that is not a listing at all is thrown, and so counted as a failure.
function listedEvents(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Ticketmaster sent no listing');
  const events = body._embedded?.events ?? [];
  if (!Array.isArray(events)) throw new Error('Ticketmaster sent no event list');
  return events;
}

// AN EVENT WITH NO START TIME, IN A LIST THAT SPANS A DAY.
//
// buildEventResult counts such an event at whatever hour it is asked about,
// because its caller's window is four hours wide and the event matched it. The
// wide call's window is a day and more, so there the same event was at every
// hour of the strip, 4 AM included. Here it gets the start training gave it
// (scripts/ml/collectEvents.js): its listed local hour, or 19:00, on its listed
// date, on its own clock. Midnight is the exception: training read a listed
// 00:00 as 19:00 too, and here it is midnight. One with no date or no zone is
// left out, as training left out an event with no date.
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

// ONE CALL FOR A WHOLE STRIP.
//
// predictHourlyForecast scores up to 24 hours and each hour used to ask
// Ticketmaster for itself. The windows overlap by three of their four hours, so
// the strip re-bought most of the same events 24 times over, and with the card's
// own lookup that is 25 calls for one venue. EVENT_DAILY_BUDGET is 1500, so
// sixty cold cards a day emptied the budget for the entire product and event
// enrichment then silently vanished for everybody.
//
// The union of those windows is one contiguous range, and buildEventResult is
// pure in the hour, so a single fetch answers every slot. `size` is raised for
// the range because a 27 hour window in a dense city can hold far more than
// Discovery's default 20; it allows up to 200 on one page. When even that page
// fills up, a second call starts where it ended.
//
// AFTER A FAILED CALL, ONE HOUR IS ASKED. Every hour used to ask for itself, so
// one dropped request cost a strip 24 more. The first hour nobody has an answer
// for yet says which it was. If it fails too, the provider counts as down and
// nothing more is asked (eventProviderDown). Otherwise the wide call is made
// once more for the rest, and only if that fails as well does each hour ask for
// itself: a provider that cannot answer the wide question may still answer
// small ones.
//
// A FAILED WIDE CALL SEEDS NOTHING ON PURPOSE. It caches nothing and throws
// nothing. One refused as a bad question is not repeated: the hours ask for
// themselves. `retry` false is that second wide call, which gets no third.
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

  // Strips built side by side want the same list: the owner dashboard scores
  // the owner's competitors together (routes/venueDashboard.js scoreOne), and
  // each of them reached this line before any had an answer. The first one
  // buys it and the rest wait for it, charged once, the way getNearbyEvents
  // shares a single hour.
  //
  // Shared only when the hours missing are the same ones, every one of them. A
  // strip missing others would wait and then buy those hour by hour.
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

// The half of prefetchEventRange that asks. Never call this directly: it does
// not look at what is already held or being bought, and its first call is one
// the caller has already been charged for.
//
// Whatever is left to ask goes back through prefetchEventRange, for the same
// look at what is in hand, the same sharing and the same budget. It always
// starts at a later hour, so it never waits on the call it came from.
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
    // Only from a later hour than this call started at. A page that filled up
    // before the first hour was over would fill up again the same way, and
    // those hours ask for themselves.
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

  // the key used to be hour-only, so the 6-day owner forecast served
  // day 1's events for every future date — the upstream query window is built
  // from the full timestamp (startDateTime/endDateTime), so the key has to
  // carry the date too. UTC "YYYY-MM-DDTHH" matches the request window exactly.
  const keyTs = timestamp ? new Date(timestamp) : new Date();
  // A time that cannot be read is the caller's mistake: no answer of another
  // hour, no call, no charge, and nothing to hold against Ticketmaster.
  if (Number.isNaN(keyTs.getTime())) return eventsUnavailable('lookup_failed');
  // Built by eventCacheKeyFor so this and prefetchEventRange cannot
  // disagree about where an answer is stored.
  const cacheKey = eventCacheKeyFor(lat, lng, keyTs.getTime());
  const cached = eventAnswerInHand(cacheKey);
  if (cached) return cached.data;

  // IN-FLIGHT COALESCING — the half of the cache that a cache alone cannot do.
  //
  // Found while pinning the batch route (money audit, M1): bucketing
  // the coordinates makes twenty venues in one metro area share ONE cache key,
  // but routes/crowd.js scores those twenty venues in a Promise.all, so all
  // twenty reach this line before any of them has written a cache entry. A
  // cache is a memory of a FINISHED call; twenty simultaneous misses on the
  // same key were still twenty Ticketmaster calls, and the cache only ever saw
  // the last one. So the worst case of one request stayed at twenty upstream
  // calls no matter how well the key space collapsed.
  //
  // A promise per key closes that: the first caller starts the call, the other
  // nineteen await the same promise and are answered with the same object. It
  // is charged ONCE, because the budget gate lives on the far side of this
  // check — which is the correct reading of "charge what you spend", not a
  // discount.
  //
  // Deleted in a finally, so a rejection (impossible today — the fetch is
  // wrapped below — but not something this line should depend on) cannot leave
  // a permanently poisoned key behind. The map is therefore bounded by
  // concurrency rather than by time and needs no eviction policy of its own.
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


// The uncoalesced half of getNearbyEvents. Never call this directly: it neither
// reads the cache nor dedupes concurrent callers, so a direct call is an
// unshared paid Ticketmaster request.
async function fetchNearbyEvents(cacheKey, lat, lng, ts, userId, opts) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  // Before the budget, so a question nobody asks is charged to nobody. Nothing
  // is cached: the provider's own state is the memory, and it ends by itself.
  const down = eventProviderDown();
  if (down) return eventsUnavailable(down);
  // Budget applies only to cache MISSES (real upstream calls). A refusal here
  // is the cheapest of the four unobserved cases: no call was made, so nothing
  // is cached and the next request in a new budget window asks for real.
  if (!allowEventFetch(userId, opts)) return eventsUnavailable('budget_exhausted');

  try {
    // TRAINING'S WINDOW, NOT "COMING SOON" (train/serve skew hunt 2026-08-19).
    // This used to ask Ticketmaster for events STARTING in [t, t+3h] — but
    // training (scripts/ml/enrichWithEvents.js) counted events ONGOING at the
    // row hour: startHour through startHour + duration, inclusive. Two
    // divergences at once: a 20:00 arena show was invisible at 21:00, mid-show
    // (which also suppressed the eventAlert banner during the show itself),
    // while a show starting at 23:00 was counted at 20:00, three hours before
    // training would have counted it. The window now opens EVENT_MAX_DURATION_H
    // back from the prediction HOUR (hour floor, matching training's integer-
    // hour comparison) and closes at the end of that hour, so every candidate
    // whose active window can contain this hour is fetched; the per-event
    // duration filter in the loop below does the exact per-type arithmetic.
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

    // event enrichment sits on the crowd-prediction path — without a
    // deadline a slow Ticketmaster held every scored request open. The catch
    // below already degrades to "no events". See utils/upstream.js.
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

// ---------------------------------------------------------------------------
// Feature Engineering (mirrors prepare_features.py)
// ---------------------------------------------------------------------------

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

// v2.4 neighbor activity — same quantity the training pipeline computes
// (mean same-hour baseline of venues within ~1km, excluding self), served
// from ml_venues + ml_venue_baselines.
// PERF: cached per LOCATION with all dow/hour slots fetched in ONE query.
// The first version keyed the cache by (location, dow, hour), so a single
// venue view (now + 12h + 24h forecasts = ~37 predictions at different
// hours) fired ~37 sequential SQL round trips — the "10 seconds to load a
// venue" bug. Now it's one query per venue per 24h.
//
// ---------------------------------------------------------------------------
// THE CACHE KEY MUST NOT CONTAIN A VALUE THE CALLER PICKS (audit, I3-2)
// ---------------------------------------------------------------------------
// 2878da5 bucketed the caller's coordinates to 2 decimals in
// POST /api/crowd/batch so this cache and the event cache would collapse. It
// did not work here, because the key was
// `lat.toFixed(3)_lng.toFixed(3)_place_id` and `place_id` on that route is
// deliberately not shape-checked. A caller sending 20 arbitrary place ids per
// request therefore missed 20 times per request, forever — and a miss is the
// lat/lng RANGE SCAN below, the dominant database cost on this path. The audit
// measured ~4,000 range scans a minute from one account.
//
// WHY IT IS SAFE TO SHARE ONE ENTRY ACROSS EVERY VENUE IN A BUCKET. The query
// is a geographic range scan: its WHERE clause names only latitude, longitude
// and the ml_venues/ml_venue_baselines join. The ONLY thing the venue's own
// identity ever did in it was the `v.google_place_id != $3` exclusion, i.e.
// "do not count myself as my own neighbour". So the expensive half of the
// answer — which venues surround this point, and what their same-hour
// baselines are — genuinely depends on the coordinates and the time slot
// alone, and two venues inside the same ~1.1 km bucket have the same
// neighbourhood by construction.
//
// SO THE EXCLUSION IS ARITHMETIC, NOT A FILTER. The cached entry now holds the
// COUNT and the SUM over the whole box, self included, and self is subtracted
// at read time. That is exactly what the training pipeline does — read
// scripts/ml/train/prepare_features.py add_neighbor_features:
//
//     neighbor_count               = w_cnt - 1
//     neighbor_baseline_same_hour  = (w_sum - bl) / neighbor_count
//
// window totals first, self taken off afterwards. Serving it the same way is
// parity by construction rather than by coincidence.
//
// Dropping the exclusion instead would NOT have been immaterial, and this is
// worth stating because it is the tempting shortcut: a venue alone in its box
// would go from `{count: 0, mean: 0}` to `{count: 1, mean: <its own
// baseline>}`, which feeds the venue's own baseline into a feature the model
// learned means "the activity around me". The model has never seen that during
// training. It is a train/serve skew and a self-referential feature at once.
//
// The self lookup that pays for the subtraction is keyed on google_place_id,
// so it is an INDEX SEEK returning at most 168 rows, not a range scan, and it
// is cached per place for 24h (negative results included, which is the
// fabricated-id case). An attacker cycling place ids still pays one seek each
// — the same class of per-id cost getBaseline and getUserFeedback already
// carry on this path — but the range scan, which is the finding, now happens
// once per bucket per day no matter how many ids are thrown at it.
//
// The query coordinates are the BUCKETED ones, not the raw ones. Before, the
// key was rounded but the box was centred on whichever caller happened to
// populate the entry, so the cached value was not actually a function of its
// own key. It is now.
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

// ---------------------------------------------------------------------------
// HARVESTED VENUES ARE NOBODY'S NEIGHBOUR YET (2026-09-28).
// ---------------------------------------------------------------------------
// scripts/ml/harvestVenueFilter.js can add thousands of venues at once from
// BestTime's Venue Filter, as ml_venues rows with besttime_status 'harvested'.
// buildBaselines can give each one a curve (since 2026-11-21 only when run by
// hand: the hourly run's rebuilds leave harvested venues out, and their curves
// were set aside until the ship step, scripts/ml/setAsideHarvestedCurves.js),
// and without this clause every one with a curve would join the box below: log_neighbor_count and
// neighbor_baseline_same_hour are inputs of the shipped model, so every
// existing venue's score would move within a cache TTL, by an amount no
// evaluation had measured. So the box leaves them out, on both statements (the
// totals and the self lookup, so a harvested venue is not subtracted from a
// box it was never counted in), and train/export_training_data.js leaves them
// out of the CSV by default for the same reason: training and serving see the
// same neighbourhood. A harvested venue with a curve gets its own model-backed
// score (one without, the no-curve answer); only its effect on OTHER venues waits. When a
// retrain that included them (export --include-harvested) ships, their status
// is changed in the same step (scripts/ml/RETRAIN.md, "Venue Filter harvest"),
// which lets both sides see them at once.
const HARVESTED_STATUS = 'harvested';
const NOT_HARVESTED_SQL = `v.besttime_status IS DISTINCT FROM '${HARVESTED_STATUS}'`;

// ---------------------------------------------------------------------------
// THE BUCKET IS STILL THE CALLER'S NUMBER — audit, R4-I2
// ---------------------------------------------------------------------------
// An earlier change took `place_id` out of the key above and the round-4 audit confirmed
// the correctness half of that held in every case it could construct. The
// DENIAL half did not, and the reason is one sentence: the key stopped being
// the caller's STRING and became the caller's NUMBER.
//
//     {"venues":[{"place_id":"x","location":{"latitude":40.11,"longitude":-74.01}},
//                {"place_id":"x","location":{"latitude":40.12,"longitude":-74.01}}, …]}
//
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
// So the two halves below, in the order getNearbyEvents already uses for the
// identical problem on the Ticketmaster leg (M1):
//
//   1. IN-FLIGHT COALESCING. routes/crowd.js scores twenty venues in a
//      Promise.all, so twenty callers on one bucket all reach the miss branch
//      before any of them has written an entry. A cache is a memory of a
//      FINISHED query; without coalescing, twenty simultaneous misses on one
//      key were still twenty range scans and the cache only ever saw the last.
//      This is the half that makes the legitimate case free: a vote list in one
//      downtown collapses to ONE scan.
//   2. A PER-ACCOUNT BUDGET ON MISSES ONLY. Hits are answered above the gate
//      and cost nothing — charging for a query you did not run masks the real
//      burn rate (utils/placesBudget.js states the same rule). A refused miss
//      does not run the scan AND does not write a cache entry, so the same
//      gate closes the eviction-churn variant: an account that cannot scan
//      cannot evict anybody either.
//
// WHY 120/HOUR AND 400/DAY. The unit is one uncached ~1 km bucket, not one
// request and not one venue. A batch of twenty venues in one metro collapses to
// a handful of 0.01-degree buckets after routes/crowd.js's rounding, and the
// entry then lives 24 hours, so a real session in a new city costs single
// digits and a session in a city the user already browsed costs zero. 120 an
// hour is therefore roughly twenty cold vote lists an hour, far past what
// browsing looks like, and 400 a day leaves headroom for a heavy day of travel.
// It cuts the walk from ~4,000 range scans a minute to 2, a ~2,000x reduction,
// and unlike apiLimiter a fresh lane costs a fresh account rather than a fresh
// proxy.
//
// WHY REFUSAL RETURNS `none` AND NOT AN ERROR, and why that is not train/serve
// skew. `{count: 0, mean: 0}` is already this function's failure contract on
// every other path — no pool, no coordinates, a thrown query — and it is also
// what a genuinely empty box returns. buildFeatureMap consumes it as
// log_neighbor_count = log1p(0) and neighbor_baseline_same_hour = 0, values the
// model saw during training for isolated venues. The subtraction arithmetic
// above is UNTOUCHED by this change: parity with prepare_features.py's
// add_neighbor_features (window totals first, self removed afterwards) is
// decided entirely inside the hit branch, which a budget refusal never reaches.
//
// WHO IS CHARGED. Only callers that HAVE an account, exactly as allowEventFetch
// decides it: background producers (services/crowdAlerts.js) and the
// unauthenticated marketing demo pass no userId and keep the un-metered
// behaviour, because routes/publicCrowd.js already gates the demo per IP and
// buckets its coordinates. A userId that is SUPPLIED but malformed is refused
// rather than waved through — createUserBudget.allow() fails closed on anything
// that is not a positive integer id.
// ---------------------------------------------------------------------------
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

// The venue's own contribution to the box it sits in: its coordinates (so the
// caller can check it really is inside the box the totals were taken over) and
// its baseline per dow/hour. Returns null when the venue is not in the corpus
// at all — the common case for a fabricated place id — and for a harvested
// venue, which the box totals never counted (HARVESTED_STATUS), and null on failure, in
// which case nothing is subtracted and the neighbour count is one too high
// rather than wrong in the model's favour.
// `userId` (optional) is the account a cache MISS is charged to — see
// allowVenueLookup. A refusal returns null, which is the same value a failed
// query returns and which the caller reads as "subtract nothing", so the
// neighbour count comes back one too high rather than wrong in the model's
// favour. The self-subtraction arithmetic itself is untouched.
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
      // The venue's own curve rows, so it has a curve (noteCurvePresence;
      // nothing while the no-curve fallback is off). No rows here says
      // nothing: the join and the harvest filter drop venues that have one.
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

// The box's totals for one weekday. One statement, named, because
// services/neighborBoxProbe.js times this same text under EXPLAIN to see
// where a slow scan's time goes; a copy there could drift from what scores
// actually run.
const NEIGHBOR_BOX_SQL = `SELECT b.day_of_week AS dow, b.hour, COUNT(*)::int AS cnt, COALESCE(SUM(b.baseline), 0) AS sum_bl
       FROM ml_venues v
       JOIN ml_venue_baselines b ON b.google_place_id = v.google_place_id
       WHERE v.latitude BETWEEN $1 - $3::float AND $1 + $3::float
         AND v.longitude BETWEEN $2 - $3::float AND $2 + $3::float
         AND ${NOT_HARVESTED_SQL}
         AND b.day_of_week = $4
       GROUP BY b.day_of_week, b.hour`;

// The uncoalesced, unmetered half of getNeighborActivity. Never call this
// directly: it neither reads the cache nor dedupes concurrent callers, so a
// direct call is an unshared bounding-box range scan on the primary pool.
// Returns null when the scan did not happen or failed, which the caller reads
// as `none` — see the `none` note in the block above. Reads one weekday
// (getNeighborActivity says why) and keeps it beside the box's other
// weekdays, each with its own age.
async function scanNeighborBox(key, bLat, bLng, dow, userId) {
  // Budget applies only to cache MISSES (real range scans), and it is read
  // BEFORE the query so a refused caller neither scans nor writes an entry.
  //
  // `userId != null` is the same optional-identity contract allowEventFetch
  // uses, and the guard has to be written this way round: allow() fails CLOSED
  // on anything that is not a positive integer id, so `!allow(undefined)` would
  // have refused every background producer and the whole unauthenticated demo.
  // A SUPPLIED but malformed id still goes to allow() and is still refused.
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

// `userId` (optional) is the account a cache MISS is charged to — see the
// R4-I2 block above. Omitting it keeps the un-metered behaviour, which is the
// right answer for background producers and the unauthenticated demo.
async function getNeighborActivity(placeId, lat, lng, dayOfWeek, hour, userId) {
  const none = { count: 0, mean: 0 };
  if (!pool || !hasCoordinates(lat, lng)) return none;
  // The key IS the box. Query on the bucketed coordinates so the cached entry
  // is a function of nothing else.
  const bLat = (+lat).toFixed(3);
  const bLng = (+lng).toFixed(3);
  const key = `${bLat}_${bLng}`;
  // ONE WEEKDAY A READ (2026-11-10). The box's totals are read and kept a
  // weekday at a time: a score needs one hour, and the read used to fetch all
  // 168 for every venue in the box. Measured on production that day, a cold
  // Chicago box was 11,088 baseline rows and 1,152 ms of a 3.5 s demo build;
  // the weekday's 24 hours are a seventh of the rows. Every count and sum is
  // the same statement's, restricted to that weekday, so the totals a score
  // reads are unchanged, and a strip of 24 hours spans at most two weekdays.
  // A weekday that is not 0 to 6 never had a slot to read, so it reads none.
  const dow = Number(dayOfWeek);
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) return none;
  let day = neighborCache.get(key)?.byDow.get(dow);
  if (!day || Date.now() - day.ts >= NEIGHBOR_CACHE_TTL) {
    // Coalesce first, charge second. Nineteen of the twenty callers on one
    // bucket and weekday await the same promise and are charged nothing,
    // because the gate lives on the far side of this check. That is the
    // correct reading of "charge what you spend", not a discount: only one
    // scan is spent.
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

  // Take self back out, the way add_neighbor_features does. Only if this venue
  // really is one of the rows the totals counted: it needs a baseline for THIS
  // slot and its stored coordinates have to fall inside the box.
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

// ---------------------------------------------------------------------------
// A WEATHER OUTAGE MUST NOT BECOME A FABRICATED READING.
//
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
//
// WHY A CLIMATE NORM AND NOT A SENTINEL. The model has never seen "missing".
// prepare_features.add_weather_features() imputes a null temperature with the
// city-month median and then the global median before training, so
// `temperature` is always an ordinary number inside the training distribution;
// there is no NaN, no -999 and no 0 for the model to recognise as absence. A
// sentinel would therefore be a value it has never been shown, and 0 would be
// a second, colder lie. The train-consistent substitute is the CLIMATE NORM for
// this venue's latitude band and month — the `temp_norms` table the training
// run itself saved into metadata, and precisely what add_climate_anomaly()
// fills a missing temperature with. It also makes temp_anomaly resolve to 0,
// i.e. "nothing unusual about the weather", which is the neutral the rule
// engine expresses by zeroing its weather factor.
//
// The remaining honesty is at the caller: the imputed value is NOT evidence, so
// predictBusyness leaves 'weather' out of dataSourcesUsed and takes the same 15
// confidence points off that the rule engine adds for having a reading.
// ---------------------------------------------------------------------------

function hasTempReading(weather) {
  const t = weather?.temp ?? weather?.temperature;
  return typeof t === 'number' && Number.isFinite(t);
}

// Mean of the whole norms table = prepare_features' `global_mean`, the value it
// fills an unseen latitude band / month with. Recomputed whenever the metadata
// object identity changes (i.e. never, in practice — it is loaded once).
let tempNormMean = { src: null, value: null };
function globalTempNorm() {
  const norms = (metadata && metadata.temp_norms) || {};
  if (tempNormMean.src === norms) return tempNormMean.value;
  const vals = Object.values(norms).map(Number).filter(Number.isFinite);
  const value = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  tempNormMean = { src: norms, value };
  return value;
}

// Training's fill for a category the baseline table has never seen:
// prepare_features.add_baseline_features does fillna(cat_maps['global_mean'])
// — the corpus mean of busyness_pct — never 0. An artifact that carries the
// exact number publishes it as `category_global_mean` (none does yet); until
// then the mean of the category_baselines table is the closest train-consistent
// stand-in, the same construction globalTempNorm uses for temp_norms. The old
// `|| 0` here was worth 11 points if ever reached (measured 2026-08-18 on the
// shipped artifact: 59 vs 70). Latent — no live caller produces an
// out-of-vocab category today — which is exactly why it must not wait to be
// found live. Memoised per table identity, like globalTempNorm.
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

// The training run's climatology for this venue: same 5-degree latitude banding
// as prepare_features.add_climate_anomaly, same global-mean fallback. Units are
// whatever the training rows were in, which is °F.
function climateNorm(lat, month) {
  const exact = monthClimateNorm(lat, month);
  if (exact != null) return exact;
  return globalTempNorm();
}

// ---------------------------------------------------------------------------
// THE SEASONAL NORMAL FOR THIS MONTH, OR NOTHING. Split out of climateNorm
// 2026-08-26, because its two consumers need different answers and sharing one
// pinned temp_anomaly at its clip for most of the year.
//
// WHAT THE TABLE ACTUALLY CONTAINS. prepare_features.add_climate_anomaly builds
// temp_norms by grouping the TRAIN SPLIT on (5-degree latitude band, month) and
// taking mean temperature, so a key exists exactly when training rows exist for
// that band and month. The shipped v2.6.0-starling artifact carries thirty keys
// and every one of them is month 3, 4 or 5: the corpus is one spring, its last
// row is 2026-05-18, and all four season one-hots are declared constant slots
// in corpus_contract.dead_slots.
//
// WHAT THAT DID TO SERVING. climateNorm's miss fell through to globalTempNorm(),
// the mean of the whole table, which on this artifact is 66.01F. That number is
// a spring average taken across every latitude from -35 to 55, so outside March
// through May it is not a climatology at all, and it was the norm subtracted on
// EVERY prediction for nine months of the year:
//
//   band 40 (Lehigh), August, an 82F evening    anomaly +16.0, warm_evening 1
//   band 40 (Lehigh), December, a 34F evening   anomaly -25.0 (the clip floor)
//
// A normal December evening is not twenty-five degrees colder than normal, and
// a normal August evening is not sixteen degrees warmer than normal. The
// feature is DEFINED as the deviation from the seasonal norm, so with no norm
// for the season there is no deviation to state, and is_warm_anomaly_evening
// (anomaly > 5 AND hour >= 17) was stuck at 1 on every summer evening, which is
// the exact opposite of the patio signal it was added in v2.4 to carry.
//
// MEASURED on the shipped artifact, 72 venue-hours per month across bar, cafe
// and restaurant, comparing the served vector against the same vector with
// these two slots zeroed:
//
//   May (inside the corpus)   mean |delta| 0.035 pts, max 0.236
//   August                    mean |delta| 0.260 pts, max 0.755
//   December                  mean |delta| 2.049 pts, max 7.069
//
// So the feature is worth almost nothing when it is in distribution and up to
// seven points of pure fabrication when it is not.
//
// WHY ZERO IS THE RIGHT NO-INFORMATION VALUE, and why mirroring the training
// fill was not. The obvious objection is that prepare_features fills a missing
// norm with global_mean and serving must match it. It does not apply here: the
// norms table is BUILT from the train split, so the merge cannot miss on a
// training row and `fillna(global_mean)` never described a single one. It is a
// serve-time-only construct. Zero, by contrast, is the centre of the trained
// temp_anomaly distribution and is already what this file produces for an
// imputed temperature (see the block in buildFeatureMap), so it is a value the
// model has seen hundreds of thousands of times. Copying a Python line that
// never ran is not parity; landing in the distribution the weights were fit on
// is. Same lesson cold_outdoor's unit bug taught two rounds ago: check the
// values, not the source.
//
// WHAT REOPENS THIS. A retrain on a corpus that spans the year fills the table
// in and this branch stops firing on its own, with no code change. Nothing here
// invents a climatology, and nothing here should: the honest answer to "what is
// normal for a Lehigh Valley December" is that this artifact has never seen one.
// Pinned by __tests__/serveTrainSkew.test.js (e).
//
// Returns null rather than a number when the artifact has no norm for this
// (band, month). tempForFeature still goes through climateNorm above, because
// there the global mean is doing a different job: it is the only in-range
// temperature available to impute, and the alternative is the rule engine.
//
// THAT CHOICE HAS A PRICE AND IT IS NOW MEASURED, 2026-08-26. The sentence
// above was an argument with no number under it, and the number is not small.
// Outside March through May, climateNorm hands the model 66.01F as this venue's
// temperature, which is the same spring-average-of-every-latitude the anomaly
// slot was just stopped from using. Scored on the shipped graph, band 40,
// 60 venue-hours per month across bar, cafe and restaurant, comparing the
// served number against the same vector holding a plausible reading for that
// month (32F in January through 36F in December):
//
//   January   mean |delta| 4.57 pts, max 7      December  mean 1.35, max 3
//   February  mean 3.67 pts, max 6              April     mean 0.00, max 0
//
// So a January answer built on an imputed temperature is further from the
// answer a real reading would have produced than the December anomaly bug ever
// was (that one measured 2.05 mean, 7.07 max). It is NOT the same defect: this
// path fires only when the reading is missing entirely, which is a weather
// outage rather than every request, and unlike the anomaly there is no
// no-information value for a temperature, so imputing or refusing are the only
// two moves. But the refusal IS wired and reachable: tempForFeature returning
// null already lands on rule_engine_no_weather_norm below. Swapping this to
// monthClimateNorm would route every no-reading prediction for nine months of
// the year to the rule engine, which is a product decision about degraded mode
// and not one to make inside a comment. It is left as it is, with the cost
// written down instead of asserted away.
//
// AND THE PRESENCE CHECK IS NOT A CONFIDENCE CHECK. A (band, month) cell is
// trusted the moment it exists, however few training rows built it, and the
// artifact carries no counts to tell a cell built from thousands from one built
// from a handful. The shipped table shows the shape of the problem: months 3
// and 4 hold 8 and 9 bands, month 5 holds 13, and bands 0, 5, 15 and -25 exist
// in May and nowhere else. A retrain that emits row counts alongside the norms
// is what would let this ask the better question.
function monthClimateNorm(lat, month) {
  const norms = (metadata && metadata.temp_norms) || {};
  const band = Math.round((Number(lat) || 0) / 5) * 5;
  const exact = Number(norms[`${band}_${month}`]);
  return Number.isFinite(exact) ? exact : null;
}

// The temperature to hand the model: the real reading, else the climatology.
// Returns null only when metadata carries no norms at all, which predictBusyness
// treats as "cannot build a train-consistent vector" and answers with the rule
// engine rather than letting the vector zero-fill 0°F.
function tempForFeature(weather, lat, month) {
  if (hasTempReading(weather)) return weather.temp ?? weather.temperature;
  const norm = climateNorm(lat, month);
  return Number.isFinite(norm) ? norm : null;
}

// ---------------------------------------------------------------------------
// THE LIVE FEATURES: THE VENUE'S OWN RECENT READINGS AS MODEL INPUTS.
//
// The two serving switches (CROWD_SERVE_MODE=curve_offset,
// CROWD_NOWCAST_ENABLED) add a venue's trailing offset and its last earlier
// reading to the number with FIXED weights, after any model. A model trained
// with the same two quantities as inputs can learn how far to trust each one
// per hour, category and lag, which is how a retrain can beat those switches
// rather than trail them. Five features, each computed from readings strictly
// before the slot being scored:
//
//   last_live_dev    the venue's newest live reading from an EARLIER
//                    venue-local hour (pickNowcastReading, the nowcast's own
//                    choice), minus the served curve at the hour being scored:
//                    the reading carried forward as a LEVEL, the way the
//                    nowcast carries it (see the block above serveMode for why
//                    a level and not the reading's own-hour deviation).
//                    0 when there is none within NOWCAST_MAX_LAG_HOURS.
//   last_live_age_h  that reading's lag in hours (1..NOWCAST_MAX_LAG_HOURS),
//                    LIVE_MISSING_AGE_H when there is none.
//   recent_offset    the strict trailing offset (trailingOffsetBefore), the
//                    median a switched number adds; 0 when there is none.
//   recent_offset_n  how many readings it is a median of; 0 when there is none.
//   curve_prev_hour  the served curve one hour earlier (getBaseline at the
//                    previous clock hour): live readings lag the curve by
//                    about an hour (RETRAIN.md, cause 4). 0 with no row there.
//
// scripts/ml/train/prepare_features.py add_live_features computes the same
// five from the export; __tests__/mlLiveFeatureParity.test.js runs this
// function against it on a random grid and requires equality on every row.
// They are read only by an artifact whose feature_names lists them, so the
// artifact that does not (v2.6.0-starling) is served exactly as before, the
// statements it sends included (mlServeModes.test.js pins that).
// ---------------------------------------------------------------------------
const LIVE_FEATURE_NAMES = Object.freeze(['last_live_dev', 'last_live_age_h', 'recent_offset', 'recent_offset_n', 'curve_prev_hour']);
const LIVE_MISSING_AGE_H = 99;

function artifactFeatureNames(meta) {
  return meta && Array.isArray(meta.feature_names) ? meta.feature_names : [];
}

function artifactReadsLiveFeatures(meta = metadata) {
  const names = artifactFeatureNames(meta);
  return LIVE_FEATURE_NAMES.some((n) => names.includes(n));
}

// An artifact that takes the trailing offset as an input has already decided
// how much of it to use, so the fixed post-hoc add (DEVIATION_WEIGHT) would
// count it twice. It is skipped for that artifact in model mode only;
// curve_offset never runs a model and keeps its own weight.
function artifactLearnsOffset(meta = metadata) {
  return artifactFeatureNames(meta).includes('recent_offset');
}

// `entry` is recentDeviationEntry's answer read with its readings (or the
// replay's copy of it): { readings, offsetReadings, fresh }. `targetSlot` is
// venueSlotOf(ts); `baseline` the served curve at the slot; `curvePrevHour`
// the served curve an hour earlier.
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

// WHETHER A LIVE READING REACHED THE MODEL AS AN INPUT: whether the values
// liveFeatureValues handed the graph hold anything read from the venue's live
// readings, in a feature the artifact lists. The newest earlier reading is in
// last_live_dev and last_live_age_h, the strict offset in recent_offset and
// recent_offset_n. curve_prev_hour is the curve, not a reading, so an artifact
// that lists only it reads none. At LIVE_FEATURE_DEFAULTS nothing was read.
// Such a model takes no offset after it (artifactLearnsOffset) and, under a
// version the nowcast tables were not fitted on, no nowcast either, so without
// this its numbers said usedLiveReadings: false while the hour-old reading was
// one of their inputs.
function liveFeaturesUsedReadings(live, meta = metadata) {
  if (!live) return false;
  const names = artifactFeatureNames(meta);
  const reading = live.last_live_age_h !== LIVE_MISSING_AGE_H
    && (names.includes('last_live_dev') || names.includes('last_live_age_h'));
  const offset = live.recent_offset_n > 0
    && (names.includes('recent_offset') || names.includes('recent_offset_n'));
  return reading || offset;
}

// ---------------------------------------------------------------------------
// THE SPORTS FEATURES: IS A TRACKED TEAM PLAYING TONIGHT, AND HOW NEAR.
//
// prepare_features.add_sports_features builds six columns from
// train/sports_events.csv, which exportSportsEvents.js writes from
// ml_sports_events (migration 057). Until 2026-09-26 nothing here computed
// them, so they were ablation-only: a model trained with them would have read
// "no game" on every request. This is the same arithmetic over the same table:
//
//   * an arena is a distinct (venue_lat, venue_lon) of a HOME game;
//   * a venue is in market when its nearest arena is within SPORTS_LOCAL_KM,
//     and every column is zero (distance at its cap) outside the market;
//   * on a date with any tracked game (home or away): sports_game_today 1,
//     sports_games_count the games that date, sports_evening_game 1 when one
//     starts 17:00-23:59 local; with a home game that date, the distance to
//     the nearest of that date's home arenas, capped at SPORTS_DIST_CAP_KM,
//     and sports_home_within_10km under SPORTS_HOME_NEAR_KM.
//
// The date is the venue-local date buildFeatureMap reads the hour on, the
// observed_date training keys on. The table is read whole (a few hundred
// rows a season) at most every SPORTS_CACHE_TTL_MS, and only for an artifact
// that lists a sports feature, so serving adds no per-request query and the
// artifact that lists none sends nothing new. __tests__/mlSportsParity.test.js
// runs this against the Python on a random grid.
// ---------------------------------------------------------------------------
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

// The table, cached. A failed read answers null (every sports column at its
// no-game value) and is remembered for a minute so an outage cannot become a
// query per request; it is logged, because "no game" is then an assumption.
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

// split from buildFeatureVector so init() can verify that every
// name in metadata.feature_names is actually produced. The vector builder
// zero-fills any name it doesn't recognize (`features[name] || 0`), which is
// right for genuinely-zero features but silently feeds the model garbage when
// a trained feature is missing from this map (renamed, dropped, or a new
// training feature that never got its inference-side twin). That failure mode
// is confident wrong numbers — the worst one a prediction can have.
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
  // FILLED THE WAY THE LOADED MODEL WAS TRAINED, which is not the same answer
  // forever. prepare_features.py used to do review_count.fillna(0), so a venue
  // with no Google data was described to the model as having zero reviews -
  // the minimum of the range, meaning "nobody has ever been here", while
  // `rating` one line above was filled with the median. Two features about the
  // same unknown venue disagreeing about what unknown means is a learnable
  // signature for the collection path rather than the venue, which is why the
  // trainer now imputes the median and publishes it as median_review_count.
  //
  // Serving cannot simply follow suit. The artifact in models/ decides: a model
  // trained with the zero fill must be SERVED the zero fill, or every cold
  // venue moves under weights that never saw that value. So the presence of
  // median_review_count in the metadata is the signal, exactly as
  // median_rating is above, and v2.6.0-starling (which has no such key) keeps
  // the zero it was trained on. The first retrain after this ships the key and
  // the branch flips on its own.
  //
  // `??` rather than `||` because once the median fill is live the difference
  // matters: Google answering "0 reviews" is a measurement, and `||` would
  // throw that away and substitute the median for a venue we know is new.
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

  // Weather — accept BOTH naming styles. weatherService returns camelCase
  // (windSpeed/isRaining/conditionId); reading only snake_case silently fed
  // the model wind=0, rain=0, weather_group=unknown on every live prediction
  // (audit 2026-08-12), skewing all bad-weather forecasts.
  //
  // A MISSING reading is not a reading of 20. See tempForFeature: the old
  // `?? 20` told the model 20°F — below freezing — every time OpenWeatherMap
  // was down, because weatherService fetches units=imperial and the training
  // rows were collected through that same function.
  const temp = tempForFeature(weather, lat, month);
  const humidity = weather?.humidity ?? 50;      // prepare_features: fillna(50)
  const windSpeed = weather?.wind_speed ?? weather?.windSpeed ?? 0; // fillna(0)
  const isRaining = (weather?.is_raining ?? weather?.isRaining) ? 1 : 0; // fillna(0)
  const weatherCode = weather?.weather_condition_code || weather?.conditionId || weather?.id || null;
  // No code -> 'unknown', which is a real one-hot column the model was trained
  // on (prepare_features emits weather_unknown), so a missing reading lands in
  // a bucket the model has actually seen rather than being smeared into 'clear'.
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
  //
  // WHAT AN UNOBSERVED LOOKUP IS ALLOWED TO PUT IN THE VECTOR (2026-08-20).
  //
  // getNearbyEvents now says whether it actually heard from Ticketmaster
  // (`observed`), because four different failures used to arrive here wearing
  // the same zeros. The question this block has to answer is what those
  // fourteen event slots should hold when the answer is "nobody knows".
  //
  // They hold the same values a genuinely event-free hour holds, and that is a
  // decision rather than the old accident. There is no in-distribution way to
  // say "unknown" to this model: prepare_features.py ends with fillna(0) over
  // the feature columns, so every missing event value in the corpus was
  // trained as 0, and has_nearby_event is a hard 0/1 that every tree splits at
  // 0.5. A sentinel (-1, NaN, a fractional base rate) would be a value the
  // model has never seen, which is the same mistake as the `?? 20` that told
  // it 20F on every weather outage. Train/serve skew invented to express
  // honesty is still train/serve skew.
  //
  // What that produces is the right fallback anyway, and it is worth naming.
  // With every event slot at its no-information value the event pathway
  // contributes nothing, and this is a delta model: the answer reverts to
  // baseline plus what the non-event features say, which IS the venue's own
  // baseline expectation for that slot. The failure mode being fixed was never
  // the arithmetic. It was that the system could not tell it had done this,
  // so an outage was published with the confidence of a measurement and
  // written into venue_owner_report_context as one. predictBusyness now reads
  // `observed` and says so in the response, and drops the Ticketmaster claim
  // out of dataSourcesUsed. It does NOT invent a confidence penalty for it:
  // see the note above predictBusyness for why an unmeasured deduction would
  // be the same class of mistake one level up.
  //
  // REJECTED: answering from crowdEngine when events are unobserved, the way
  // the no-climatology weather path does. The rule engine has no event input
  // either, so it would trade every other feature away for nothing.
  //
  // The polarity here is deliberately the opposite of
  // services/ownerReportContext.js, which treats a shape with no `observed`
  // flag as unobserved. Writing a fact into a training corpus should fail
  // closed. Changing a live prediction's inputs should not fire on the absence
  // of a flag, only on a positive statement that the lookup failed.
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
    // 41, not 5. The threshold was written in Celsius against a Fahrenheit
    // column: weatherService fetches units=imperial, so `temp < 5` meant -15C.
    // It was false on every one of the 1.93M training rows (corpus minimum
    // 14.7F) and on essentially every live reading, so cold_outdoor was a dead
    // feature slot on BOTH sides. The parity gate stayed green throughout,
    // because both sides were wrong in exactly the same way — which is the
    // reason a unit error has to be caught by looking at the values, and is now
    // caught by prepare_features.py's dead-slot contract. 41F is the same 5C the
    // author meant, and the two files must keep the same number.
    // Number.isFinite first: with no reading AND no climatology to impute from
    // (see tempForFeature) `temp` is null, and `null < 41` is true — which would
    // turn "we have no idea what the weather is" into "it is freezing and
    // clear". Serving never reaches that state (predictBusyness answers with
    // the rule engine instead), and this makes the map itself safe anyway.
    cold_outdoor: (Number.isFinite(temp) && temp < 41 && weatherGroup === 'clear') ? 1 : 0,
    // Baseline + freshness — venue-specific if available, category fallback otherwise
    baseline_busyness: baseline || 0,
    // Fill chain mirrors prepare_features.add_baseline_features exactly:
    // category misses fill with the corpus global mean (categoryGlobalMean,
    // skew fix d — this was `|| 0`, an 11-point divergence if ever reached);
    // refined misses fall back to the category value, THEN the global mean.
    // Number.isFinite instead of `||` so a legitimate 0.0 table entry is a
    // value, not a miss — training's fillna only fills NaN.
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
    // Match the checked-in model's training distribution: only models whose
    // metadata declares mapped semantics get the mapped feature (see
    // getUserFeedback). v2.5-starling and earlier trained on the legacy one.
    avg_prediction_error: (metadata.feedback_error_semantics === 'mapped'
      ? feedback?.avgErrorMapped
      : feedback?.avgErrorLegacy) || 0,
    // v2.4 features (older models simply don't list these in feature_names)
    ...astronomyFeatures(lat, month, hour),
    ...(() => {
      // prepare_features.add_climate_anomaly: temp_norm is the latitude-band x
      // month mean and temp_anomaly is (temperature, itself filled with
      // temp_norm when missing) minus temp_norm, clipped to +/-25.
      //
      // monthClimateNorm, NOT climateNorm, and the difference is nine months of
      // the year. The long version sits above monthClimateNorm; the short one is
      // that this artifact's norms table covers months 3, 4 and 5 only, so
      // climateNorm's global-mean fallback was subtracting a spring average of
      // every latitude on earth from a live August or December reading and
      // publishing the difference as a seasonal anomaly. Null means the artifact
      // has no normal for this month, and with no normal there is no anomaly to
      // claim, so the slot carries 0: the centre of the trained distribution and
      // the same value an imputed temperature produces.
      //
      // THE IMPUTED-TEMPERATURE CASE STILL LANDS ON 0 EITHER WAY, which is why
      // no second special case appeared here. Inside the corpus months `temp`
      // falls back to this same (band, month) norm and the subtraction cancels.
      // Outside them `norm` is null and the branch below answers 0 directly.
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

  // Google types one-hot — ONLY THE FIRST THREE TYPES, because that is all the
  // training corpus has.
  //
  // this tested membership of the whole `types` array. The corpus
  // does not have a whole array: scripts/ml/train/export_training_data.js
  // rowToCsv writes exactly `types[0]`, `types[1]`, `types[2]` into
  // google_type_1/2/3, and prepare_features.add_venue_features builds every
  // gtype_* column by testing those three columns and nothing else. Anything at
  // position 4 or later was zero in every row the model ever saw.
  //
  // That is not a rare edge. Google returns its generic tail types last on
  // essentially every place — a bar comes back as
  // ["bar","restaurant","food","point_of_interest","establishment"] — and both
  // `point_of_interest` and `establishment` are in metadata.top_google_types.
  // So two of the thirty type one-hots were ~always 1 at inference and ~always
  // 0 in training: a systematic distribution shift on every single prediction,
  // in the direction the model has no experience of. Same class as the 0,0
  // coordinate bug — no error anywhere, just a different vector than the one
  // the weights were fit on.
  const trainedTypes = types.slice(0, 3);
  const topTypes = metadata.top_google_types || [];
  for (const t of topTypes) {
    features[`gtype_${t}`] = trainedTypes.includes(t) ? 1 : 0;
  }

  // The live and sports families (the two blocks above buildFeatureMap).
  // Always present, at their no-information values unless the caller read
  // them, so the load-time coverage check (missingFeatureNames) knows serving
  // can build them. predictBusyness reads them only for an artifact that
  // lists them; one that does not never sees these keys in its vector.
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

// Every feature the model was trained on must be computable at inference, or
// the vector silently zero-fills it. Returns the list of metadata
// feature_names that buildFeatureMap does NOT produce (empty list = healthy).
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

// Maps Google Places types to the venue_category the model was TRAINED on.
//
// This has to agree with how the corpus was labelled or the category feature is
// simply wrong at serve time. Training labels come from two places, and both
// emit categories this function could not:
//   - scripts/ml/discoverBestTime.js:84  mapCategory(), which emits nightclub
//     and park by name
//   - scripts/ml/config.js               per-query category assignment, which
//     emits entertainment for bowling alleys, arcades and amusement parks
//
// Until 2026-08-19 this function could emit only 10 of the model's 13 encoded
// categories. nightclub, entertainment and park were unreachable — they have
// encodings in category_encoding AND their own curves in category_baselines,
// and nothing live could ever select them.
//
// night_club was the expensive one, because it was actively routed to 'bar'.
// Those two curves are not close. Friday, from the shipped artifact:
//
//     bar        peaks 20:00 at 52.6   (23:00 -> 40.5)
//     nightclub  peaks 23:00 at 34.9   (20:00 -> 25.1)
//
// So a nightclub was told 52.6 at 20:00 where its own cohort says 25.1. A
// 27-point error from the category label alone, against a model whose whole
// realtime MAE is 29.4 — the mis-mapping was worth about as much error as
// everything else in the model combined, on the venue category most likely to
// pay for a dashboard.
//
// Order matters below: night_club is tested BEFORE bar, because Google returns
// both types on most clubs and the first match wins.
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

// ---------------------------------------------------------------------------
// Prediction Functions
// ---------------------------------------------------------------------------

// `options.userId` — the authenticated account this prediction is being served
// to, when there is one. It is threaded through for exactly one reason: it is
// the identity the Ticketmaster budget is charged against (see allowEventFetch).
// Optional and backward compatible: a caller that omits it gets the old
// global-only metering, which is the right answer for background producers and
// for the unauthenticated demo. Nothing else in the prediction depends on it,
// and it never reaches a cache key or the feature vector.
// ---------------------------------------------------------------------------
// THE DELTA RECONSTRUCTION, WITH THE DISPERSION-LAB CORRECTION (2026-08-19).
//
// The shipped model is too narrow: prediction sd 21.6 against an actual sd of
// 36.65 on the gate slice. The dispersion lab (scripts/ml/train/
// RETRAIN-V27-LOG.md, "Dispersion lab") ran every post-hoc widener — clamp
// widths, affine and quantile maps, isotonic in delta and score space, banded
// pushes — against the ship gate on the v2.6.0 holdout, prequentially (fit on
// the earliest 30% of gate dates, scored forward). Exactly ONE candidate
// cleared it: widen the clamp to ±50 and push the extremes by a single point.
// Date-block bootstrap, 2000 resamples: within-10 +0.262pp CI [+0.171,
// +0.365], MAE -0.0002 CI [-0.053, +0.031]. A real dispersion gain, MAE-
// neutral. Everything stronger buys its width with MAE the gate refuses.
//
// The ±50 DELIBERATELY OVERRIDES metadata.delta_clamp_range (±30). That key
// remains the training-time record — train_model.resolve_clamp still reads it
// for the training-side report — but the lab measured the SERVE clamp at ±50
// on the shipped artifact, and quick_eval.py's reconstruct() applies this
// same arithmetic so the ship gate scores the reconstruction production
// actually performs. If this function changes, quick_eval changes with it.
//
// The push reads the ROUNDED score and fires only outside [25, 65], one point
// toward the nearer rail, never across it. Pinned by
// __tests__/dispersionReconstruction.test.js.
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// SCORE-QMAP — ARMED 2026-08-28, BY PRODUCT DECISION. Flag: CROWD_QMAP_ENABLED.
//
// The decision this block used to wait for has been made: within-10 is the
// primary accuracy metric, because the one number on the card is the product
// ("I'm really big on the one number"), and the number being roughly right is
// what a person experiences. The map is ON unless CROWD_QMAP_ENABLED=false,
// which remains the instant kill switch. GATE-B in quick_eval.py armed the
// same day, so future retrains are judged under the arithmetic production
// actually serves. The evidence that forced the call, re-measured 2026-09-01
// against the shipped v2.6.0 artifact on the gate slice (the first figures
// written here were wrong on all four counts and one of them, "never served
// once", was categorically false): 51.6% of served scores sat in the 41-80
// middle against a reality that puts 24.2% there, and a score of 5 or less
// was served on only 2.5% of rows while 23.6% of real venue-hours are exactly
// that. The 23.6% agrees with the figure twelve lines below, which the earlier
// text contradicted.
//
// WHAT IT IS. A 41-knot monotone quantile lookup that rewrites the published
// score so its DISTRIBUTION matches the distribution of real busyness, instead
// of the compressed one a delta model produces. Fitted by matching quantiles:
// the score at the q-th percentile of what we publish is replaced by the actual
// busyness at the q-th percentile of what really happened.
//
// WHY IT EXISTS. Reality on the gate slice is bimodal — actual sd 36.65, 23.6%
// of served venue-hours at or below 5 and 22.1% at or above 90 — and the shipped
// number sits in the middle of it at sd 21.4, 0.58 of the truth's spread. A
// point estimate cannot be near both modes: MAE is minimised by the conditional
// median of a bimodal target, within-10 by committing to a mode. So this is a
// product choice between two metrics, not a bug fix, and it is a product call.
// Full write-up: scripts/ml/train/QMAP-DECISION.md.
//
// WHAT IT IS WORTH, re-derived 2026-08-20 against the reconstruction production
// performs TODAY (clamp ±50 + push, rounded — NOT the legacy ±30 arithmetic the
// 2026-08-19 dispersion lab used as its reference, which is why its +8.65pp is
// not this change's number). Prequential: fitted on the earliest 30% of gate
// dates (<= 2026-03-28, 21,148 rows), scored on the forward 46,101:
//
//     within-10   20.84%  ->  29.22%   (+8.38pp, CI95 [+7.17, +9.69])
//     within-15   30.12%  ->  36.42%   (+6.30pp)
//     within-20   39.08%  ->  43.61%   (+4.53pp, CI95 [+3.57, +5.55])
//     MAE         29.976  ->  33.126   (+3.15,   CI95 [+2.72, +3.57])
//     sd / actual  0.576  ->   0.927
//
// 2000-resample date-block bootstrap. It fails the ship gate's MAE arm on
// purpose; RETRAIN.md carries the drafted two-metric alternative that would let
// it through, also unarmed.
//
// WHERE IT SITS. AFTER reconstructScore and BEFORE getLabel, so the band on the
// card always describes the number on the card. Because the map is monotone it
// cannot reorder anything: measured on 21,905 within-venue-day hour pairs and
// 123,051 same-hour cross-venue pairs, ZERO order reversals. It does create
// ties (6.4% of hour pairs, 10.3% of venue pairs) where the rails flatten, which
// is why the hour-ordering axis staying on `baselineScore` matters more, not
// less, with this on.
//
// THE TABLE IS ARTIFACT-SPECIFIC. It was fitted on 2.6.0-starling's output
// distribution. Applying it to any other artifact would be calibrating one
// model with another's quantiles, so the flag refuses politely rather than
// doing that silently: QMAP_FITTED_ON is checked at the call site and an
// unmatched artifact serves unmapped.
// ---------------------------------------------------------------------------
const QMAP_FITTED_ON = '2.6.0-starling';
// x = published score (the quantile grid of what we publish), y = actual
// busyness at the same quantile. 41 knots requested at q = 0.005..0.995; 40
// survive after collapsing duplicate x, which is the table below. Strictly
// increasing in x, non-decreasing in y — both asserted at fit time and pinned by
// __tests__/dispersionReconstruction.test.js.
const QMAP_X = [0, 5, 8, 10, 12, 14, 16, 18, 20, 21, 23, 25, 27, 28, 29, 31, 32,
  34, 35, 36, 37, 39, 40, 42, 43, 45, 46, 48, 50, 51, 53, 55, 58, 60, 63, 67, 70,
  74, 80, 89];
const QMAP_Y = [0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 10, 10, 10, 15, 15, 20, 20, 25, 25,
  30, 30, 35, 40, 40, 45, 50, 55, 55, 60, 65, 70, 75, 80, 85, 95, 100, 100, 100,
  100, 100];

// The measurement of the MAPPED number, carried next to the map so the
// confidence field can stop quoting a figure that describes the unmapped one.
// Holdout-forward window, same 46,101 rows as the block above. It is NOT the
// same population as metadata's training-CV within_15 (369,076 training rows,
// 33.3%) — that is precisely why it is published with its own population string
// rather than substituted quietly.
const QMAP_MEASURED = Object.freeze({
  within10: 29.22,
  within15: 36.42,
  within15Unmapped: 30.12,
  mae: 33.13,
  rows: 46101,
  population: 'holdout gate slice, prequential forward window (fit <= 2026-03-28, scored 2026-03-29..05-18)',
});

function qmapEnabled() {
  // Default ON since 2026-08-28. 'false' is the kill switch; any other value,
  // including unset, serves the mapped number. Lowercased to match how
  // quick_eval.py reads the SAME variable, so CROWD_QMAP_ENABLED=FALSE cannot
  // disarm the eval while leaving serving mapped.
  return String(process.env.CROWD_QMAP_ENABLED || '').toLowerCase() !== 'false';
}

// np.interp semantics, deliberately: constant extrapolation at both ends, linear
// between knots. scripts/ml/train/quick_eval.py applies the SAME two arrays with
// np.interp so the gate scores the arithmetic production performs. The only
// difference is the final rounding, and it is the difference that already exists
// between reconstructScore and quick_eval's reconstruct(): serving publishes an
// integer, the gate stays float because every prior gate number was computed
// that way. If either table changes, both sides change together.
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

// ---------------------------------------------------------------------------
// TWO SWITCHES, BOTH OFF: CROWD_SERVE_MODE AND CROWD_NOWCAST_ENABLED.
//
// Both change the arithmetic that turns a venue's curve into the number on
// the card, for exactly the venue-hours the model path serves, and for no
// others: every rule-engine exit above them (no model loaded, no baseline, no
// weather norm, an exception) answers exactly as it does with both off. With
// both off the served number, its confidence and every field of the response
// are what they were before either switch existed; __tests__/mlServeModes
// .test.js pins that value for value against numbers recorded from the code
// before this block was written.
//
// Fitted, every weight below, by scripts/ml/train/bandEval.js replaying this
// file over the live readings of the local 2026-09-08 export (Lehigh and
// Miami, 7,920 model-served readings over 2026-09-01..08): each weight fitted
// on 2026-09-01..05 and scored on 2026-09-06..08, the 4,183 readings the
// retrain plan's prequential window already uses. The confidence figures the
// card publishes (SERVE_MEASURED, further down) were re-measured with the same
// weights on every model-served live reading from 2026-09-09 to 10-08
// (119,939), so they describe the month since the weights were set. One
// exception since 2026-10-14: the curve_offset nowcast weights at two and
// three hours were set to zero on that month's evidence (the block above
// NOWCAST_WEIGHTS).
//
// CROWD_SERVE_MODE=curve_offset. The venue's own weekly curve at the hour (the
// value blendBaselineRows serves) plus CURVE_OFFSET_WEIGHT times its trailing
// live offset, with no model delta and no quantile map. Unset is 'model',
// today's arithmetic; model_when_fresh (below) picks one of the two per
// number; and a value this file does not know is logged once and served as
// 'model' rather than guessed at.
//
// CROWD_NOWCAST_ENABLED=true. On top of either mode: the venue's most recent
// live reading from an EARLIER venue-local hour than the one being scored is
// blended into the number with a weight that falls with the reading's age,
// NOWCAST_WEIGHTS[base][lag bucket]. The target hour's own reading is never
// used, however it got into the table: the admin card pairs a served number
// with the live reading of that hour, and a number made of that reading would
// be scored against itself.
//
// WHAT THE NOWCAST CARRIES. The reading's deviation from the venue's curve AT
// THE HOUR BEING SCORED, so at weight a the number is
//     base + a * (reading - base)
// which in curve_offset mode is curve + a * (reading - curve) + (1 - a) *
// w * offset: the deviation carried forward, blended with the trailing
// offset. It is measured against the target hour's curve and not the
// reading's own hour's because BestTime's live value is sticky: 81% of
// consecutive-hour readings of a venue are identical, so a reading predicts
// the next one as a LEVEL. Carrying its deviation from its own hour's curve
// instead moves it by the curve's hour-to-hour change, which the next reading
// mostly does not make: on the 3,165 readings with a reading one hour earlier,
// within 10 points 85.9% as a level against 67.3% re-anchored to the curve,
// within one band 92.0% against 91.5%.
//
// CROWD_SERVE_MODE=model_when_fresh (added 2026-11-05, before the November
// export). Each number is made by one of the two modes above, chosen per
// venue-hour by one test: does the venue have the reading rule (b)'s nowcast
// would carry (isFreshReading: pickNowcastReading's choice at a lag the
// curve_offset table weighs above zero, which since 2026-10-14 means one hour
// old)? With it, the model path answers, computed exactly as
// CROWD_SERVE_MODE=model computes it with a switch on: the strict offset, and
// the nowcast only when CROWD_NOWCAST_ENABLED says so, so with the nowcast on
// it is the 'model' setting's number. Without it, the curve_offset path
// answers, exactly as CROWD_SERVE_MODE=curve_offset computes it: curve +
// CURVE_OFFSET_WEIGHT times the strict offset, which is also what rule (b)
// serves there, because its nowcast weighs nothing older than an hour. The
// reason is measured (RETRAIN.md, the 2026-11-05 decision): on the November
// rehearsal's held-out readings in the six gate cities, the retrain matched
// rule (b) within 10 where an hour-old reading existed (88.5% against 88.2%)
// and trailed it by 11 points where none did (65.7% against 76.8%). The
// response says which side answered (serveMode, freshMix), and the version
// and source labels follow the arithmetic that ran, so a curve_offset number
// carries '+curve_offset' as it does today.
// ---------------------------------------------------------------------------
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

// The trailing offset's weight in curve_offset mode. Fitted by mean absolute
// error over 0..1 in steps of 0.05; a weight above one extrapolates a median,
// which only wins within-10 by pushing numbers onto the rails the way the
// quantile map did. Against the full offset (1.0) on the scored days: 1.0 is
// 1.3 points better within 10 and 0.4 worse within one band on this mode
// alone, and 0.6 better within 10 and 0.3 worse within one band with the
// nowcast on (date-block intervals, three blocks). MAE picks 0.85; the fit on
// all eight dates picks 0.7.
const CURVE_OFFSET_WEIGHT = 0.85;

// Readings older than this carry nothing the fit could find: past three hours
// every weight it chose was 0.15 or less. Half a day also keeps one night's
// reading out of the next day's afternoon.
const NOWCAST_MAX_LAG_HOURS = 12;

// How many of a venue's newest readings the builder stores. Two would do for
// the current hour (the target hour's own reading, which is skipped, and the
// one before it); three leaves room for an hour the sweep missed.
const NOWCAST_READINGS_KEPT = 3;

// The weight on a reading 1, 2, 3 and 4-to-NOWCAST_MAX_LAG_HOURS hours old,
// per base arithmetic: the curve_offset number, the model's number with the
// quantile map applied, and without it. Fitted by mean absolute error over
// 0..1 in steps of 0.05, bucket by bucket.
//
// The two model bases were fitted on NOWCAST_MODEL_FITTED_ON's output, and a
// weight fitted on one model's errors is not a weight for another's, so for
// any other artifact the nowcast stands aside in model mode (the number is the
// model's, unblended) and still serves in curve_offset mode, whose arithmetic
// no artifact enters. Same refusal the quantile map makes (QMAP_FITTED_ON).
//
// THE curve_offset TABLE IS NO LONGER THE FITTED ONE AT TWO AND THREE HOURS
// (changed 2026-10-14). The fit chose 0.85 and 0.25 on 2026-09-01..05, when
// 81% of a venue's consecutive-hour live readings were identical, so an old
// reading still predicted the next one as a level. Over 09-26..10-08 about
// 45-48% were, and the old reading stopped helping. On all 119,939
// model-served live readings of 2026-09-09..10-08 (the 2026-10-08 export,
// replayed with bandEval), the 14,778 whose newest earlier reading was two
// hours old scored worse at 0.85 than with curve + offset alone: mean
// absolute error 28.56 against 25.83 (+2.73, date-block 95% interval 1.41 to
// 3.63), within one level 63.4% against 67.9% (-4.54, -6.12 to -2.41). At
// three hours (7,794 rows) 0.25 was a wash: exact level 30.5% against 31.0%,
// mean absolute error 25.86 against 26.16. So a reading one hour old is
// served as it is, and anything older leaves the number at curve +
// CURVE_OFFSET_WEIGHT times the trailing offset. Over the whole window that
// configuration scored within one level 78.95% against 78.37% for the old
// table, mean absolute error 17.68 against 18.00, band MAE 0.756 against
// 0.772, exact level 54.67% against 54.90%, within 10 points 54.93% against
// 55.23%. These weights were chosen on that window, so its figures are not
// out-of-sample for them; the pre-registered October holdout scores them
// next. The two model tables keep their fitted values: model mode is not
// what production serves.
const NOWCAST_MODEL_FITTED_ON = '2.6.0-starling';
const NOWCAST_WEIGHTS = Object.freeze({
  curve_offset: Object.freeze({ 1: 1.0, 2: 0.0, 3: 0.0, 4: 0.0 }),
  model_qmap: Object.freeze({ 1: 1.0, 2: 1.0, 3: 0.55, 4: 0.15 }),
  model: Object.freeze({ 1: 1.0, 2: 0.9, 3: 0.3, 4: 0.0 }),
});

// WHAT THE CONFIDENCE FIGURE IS WHEN A SWITCH MADE THE NUMBER. Within-15 of
// the served number, measured on the scored days for exactly the arithmetic
// that produced it, and published with its own population string the way
// QMAP_MEASURED is. A figure measured on different arithmetic would describe
// a number nobody is shown.
//
// Every figure here is for a number whose offset is the one recomputed
// strictly before the scored hour (trailingOffsetBefore), which is what a
// switched number reads. Re-measured after that became the served offset: the
// replay's switched offset equals its strictly-past median on all 7,920 rows,
// the fit returns these weights, and these figures reproduce to the decimal.
//
// Re-measured 2026-10-08 on every model-served live reading from 09-09 to
// 10-08 (119,939, weights unchanged). The three-day figures had a reading two
// hours old at 62.8% within 15; over the month it is 40.7%, level with curve
// and offset alone on the same rows, so the card no longer claims more for it.
//
// 2026-10-14: the curve_offset table now carries zero at two and three hours
// (the block above NOWCAST_WEIGHTS says why), so those buckets never move a
// number and carry no figure, the same as four hours and older. A number
// whose reading is two or three hours old is curve + offset, and its card
// publishes the curveOffset figure, measured on exactly that arithmetic. The
// one-hour figure is unchanged: that weight did not move. The population
// string says the curve_offset weights were chosen on this window.
//
// 2026-11-27: these figures stay published. Every reading under them was taken
// before the provider's feed went quiet on 2026-10-12, when its live readings
// were still measurements (the note above REAL_READINGS_MEASURED says what
// changed on 10-23).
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

// THE HEADLINE FOR THE CONFIGURATION AS A WHOLE, as opposed to SERVE_MEASURED's
// per-number within-15. servedAccuracy.json holds what bandEval measured for
// curve_offset + nowcast on the same readings (within one band, within 10,
// MAE, bias, the same readings as served before the switches, and under the
// nowcast weights served until 2026-10-14). The model never trained on those
// readings, but the current curve_offset weights were chosen on them, and the
// file's population string says so.
// It describes the numbers only while both switches are on, so this returns
// null otherwise and nothing that quotes it (Birdie's prompt) says it.
const SERVED_ACCURACY = Object.freeze(require('./servedAccuracy.json'));
function servedAccuracyHeadline() {
  return serveMode() === 'curve_offset' && nowcastEnabled() ? SERVED_ACCURACY : null;
}

// The venue-local slot a timestamp names: days since the epoch of its local
// date, times 24, plus its local hour. The same local getters buildFeatureMap
// reads the hour with, so the nowcast and the model always agree on which
// hour is being scored.
function venueSlotOf(ts) {
  const d = ts instanceof Date ? ts : new Date(ts);
  const ms = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Number.isFinite(ms) ? Math.round(ms / 86400000) * 24 + d.getHours() : null;
}

function nowcastBucket(lagHours) {
  if (!Number.isInteger(lagHours) || lagHours < 1 || lagHours > NOWCAST_MAX_LAG_HOURS) return null;
  return lagHours >= 4 ? 4 : lagHours;
}

// The newest stored reading from a slot strictly before the one being scored,
// or null. Strictly: the target hour's own reading is in the list whenever the
// venue was read that hour and the builder has run since, and it is skipped
// here rather than trusted to be absent. Only the newest earlier reading is
// eligible; an older one is never preferred to it.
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

// WHETHER A READING IS FRESH, for CROWD_SERVE_MODE=model_when_fresh: whether
// rule (b)'s nowcast would carry it. `pick` is pickNowcastReading's answer (the
// newest reading from an earlier venue-local hour, within
// NOWCAST_MAX_LAG_HOURS), and it is fresh when the curve_offset table gives its
// lag a weight above zero: one hour old under the table set on 2026-10-14. The
// mode has no definition of its own, so a change to that table moves it too,
// and the replay (bandEval.js) asks this same function about the same pick.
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

// The curve_offset number before any nowcast, from the served baseline and
// getRecentDeviation's answer: rounded and clamped exactly as the offset step
// in the model path rounds and clamps.
function curveOffsetScore(baseline, dev) {
  const level = Math.max(0, Math.min(100, Math.round(Number(baseline) || 0)));
  if (!dev || !Number.isFinite(dev.offset)) return level;
  return Math.max(0, Math.min(100, Math.round(level + CURVE_OFFSET_WEIGHT * dev.offset)));
}

// The nowcast step: `score` is the base number, `pick` a pickNowcastReading
// answer. Returns null when it does not apply (no reading, no table for this
// base, or a weight of zero), else the blended number and what moved it.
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

// A NUMBER A SWITCH MADE WHOSE ONLY FIGURE DESCRIBES GENERATED READINGS
// (2026-11-27). Every figure measured for the month average and for a
// zero-curve hour (MONTH_SUPPORT_MEASURED, ZERO_CURVE_ALSO_MEASURED) was
// measured on readings dated 2026-10-23 or later, which the data provider
// generated from its own weekly forecast (the note above
// REAL_READINGS_MEASURED). Those figures describe agreement with the
// provider's numbers, not real crowds, so a number either switch made is
// published the way a number with no figure is: the confidence is
// crowdEngine's input-completeness ladder and confidenceMeasurement says
// 'unmeasured'. No figure on real readings exists for either arithmetic.
// What is claimed changes and nothing else: zeroCurveServes and
// monthSupportServes read none of these figures, so both switches serve the
// same hours and the same numbers as before.
const SWITCHED_UNMEASURED = Object.freeze({ unmeasured: true });

// The measured figure for a number a switch produced, SWITCHED_UNMEASURED for
// one whose only figure describes generated readings, or null when no switch
// changed this number's arithmetic (the model path as it always was, whose
// figure is QMAP_MEASURED or the artifact's own, decided below).
// `monthSupport` and `zeroCurve` are CROWD_MONTH_SUPPORT's and
// CROWD_ZERO_CURVE_MODEL's account of this number (monthReachesNumber; the
// zero-curve hour). A reading carried at full weight replaces the month
// average entirely (monthReachesNumber says false), so that number keeps the
// nowcast's own figure below, measured in September.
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

// The version string a served number carries: the artifact's own, plus one
// qualifier per switch that changed THIS number. A nowcast that was on but had
// no reading to use changed nothing and adds nothing; nor does a month average
// under a reading carried at full weight (monthReachesNumber).
function servedModelVersion(version, curveOffset, nowcast, { monthSupport = false, zeroCurve = false } = {}) {
  return `${version}${curveOffset ? '+curve_offset' : ''}${monthSupport ? '+month_support' : ''}`
    + `${zeroCurve ? '+zero_curve' : ''}${nowcast ? '+nowcast' : ''}`;
}

// THE CONFIDENCE FIGURE FOR A NUMBER THE MODEL PATH SERVED, and what it is
// allowed to claim. One function, called by predictBusyness and replayed by
// scripts/ml/train/bandEval.js, so the figure the replay-parity test compares
// is the figure a card publishes rather than a copy of the rule for it.
//
//   accuracy     readServedAccuracy(metadata); never 'malformed' here, the
//                caller has already refused that
//   qmapApplied  whether the score went through the quantile map
//   hasWeather   whether the vector carried a live temperature reading
//   curveOffset  whether CROWD_SERVE_MODE=curve_offset made the number
//   nowcast      applyNowcast's account of this number, or null
//   monthSupport whether the month average is in the number
//                (monthReachesNumber), false by default
//   zeroCurve    whether the number is a zero-curve hour the model answered
//                (CROWD_ZERO_CURVE_MODEL), false by default
//   version      the artifact's model_version: an artifact in
//                REAL_READINGS_MEASURED publishes that figure in place of its
//                own (artifactFigure)
//   ladder       () => crowdEngine's input-completeness figure for the venue,
//                read only for a number with no figure to publish: an
//                artifact that cannot state an accuracy, or a number a switch
//                made whose only figure describes generated readings
function servedConfidence({ accuracy, qmapApplied, hasWeather, curveOffset, nowcast, monthSupport = false, zeroCurve = false, version, ladder }) {
  let confidence;
  let confidenceMeasurement;
  // WHEN A SWITCH MADE THE NUMBER, neither the artifact's figure nor the
  // quantile map's describes it: both were measured on the model's own
  // arithmetic. The figure is the one measured for the arithmetic that did
  // run (SERVE_MEASURED), with its own population string, or none at all
  // (SWITCHED_UNMEASURED). Null whenever the number is the model path as it
  // always was, which leaves the two branches after this one as they were.
  const switched = switchedMeasurement(curveOffset, nowcast, { monthSupport, zeroCurve });
  // The artifact's figure: measured on real readings where the table has one.
  const own = artifactFigure(accuracy, version);
  if (switched && !switched.unmeasured) {
    // The weather adjustment below exists because the MODEL runs on
    // climatology without a live reading. A number the model's output did
    // not enter (curve_offset, or a reading carried at full weight) was not
    // degraded by the missing reading, so it owes nothing for it.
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
    // WHEN THE QMAP IS ON, metadata's figure stops describing the published
    // number. `own` is the artifact's measured within-15 on the RAW
    // reconstruction; the qmap publishes a different number, and quoting the
    // old figure for it would be exactly the "publishing a measurement of
    // something else" failure readServedAccuracy was written to end. So the
    // map carries its own measurement and it is published with its own
    // population string, which is a smaller, later, holdout-side one. On the
    // rows where both were measured the direction is real and the same:
    // within-15 30.12% unmapped -> 36.42% mapped.
    const served = qmapApplied
      ? {
        percent: QMAP_MEASURED.within15,
        metric: 'within_15_score_qmap',
        population: QMAP_MEASURED.population,
        rows: QMAP_MEASURED.rows,
      }
      : own;
    confidence = Math.round(served.percent);
    // Without a live reading the temperature in the vector is climatology,
    // not evidence, and the weather one-hot sits in 'unknown'. The rule
    // engine adds 15 confidence for having weather; take the same 15 back off
    // here so a degraded prediction cannot report an undegraded number. It is
    // an adjustment, not a measurement, so it is published as one rather than
    // folded silently into the percentage.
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
    //
    // No weather penalty is applied on this branch and none is owed: the
    // ladder already adds 15 for a live reading (crowdEngine
    // calculateCrowdScore), so subtracting it again would double-count the
    // same outage.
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

// ---------------------------------------------------------------------------
// TWO MORE SWITCHES, BOTH OFF: CROWD_MONTH_SUPPORT AND CROWD_ZERO_CURVE_MODEL
// (2026-11-23).
//
// Neither adds a weight or a curve. Both change only what the model is asked,
// so the model still makes every number it made before, and with the second
// one it also makes a set of hours the rule engine used to answer. Both were
// measured on the November rehearsal export's live readings (2026-10-23..11-05,
// 31 cities) through scripts/ml/train/bandEval.js, which replays them with the
// functions below, and checked on two disjoint halves of the venues and by an
// independent replay (RETRAIN-NOVEMBER-RUNBOOK.md, 2026-11-23).
//
// CROWD_MONTH_SUPPORT=true. v2.6.0-starling was trained on readings from
// March, April and May only (its temp_norms cover exactly those months, and
// __tests__/mlServingFixes.test.js pins MONTH_SUPPORT to them), so from June
// on every vector carries a month the trees never saw. The graph's own split
// thresholds read November as May on the month and its sine and as March on
// its cosine. Outside the trained months the vector is scored once per trained
// month, with the month and its two angles set as buildFeatureMap sets them
// for that month and every other slot as built, and the model's answer is the
// mean of the three outputs: its answer averaged over the months it knows,
// rather than its answer for a combination of months that never occurred.
// On the 558,808 model-served readings of 2026-10-30..11-05 (the choice made
// on 10-23..10-29): within 10 points 78.64% -> 83.00% (+4.36, date-block 95%
// interval 3.64 to 5.03), mean absolute error 7.70 -> 6.89, bias +1.60 ->
// -0.16; better on every one of the 42 dates from 09-15 with 1,000 or more
// model-served readings (both label regimes), and on each half of the venues.
// Holding the month at April instead scored +3.54. It acts mostly as a level
// correction: the model's own output falls by about 8 points almost
// everywhere, which moves the published number wherever no reading replaces
// it (27.6% of those readings, all down, by 6.4 points on average; a reading
// carried at full weight is untouched). So the five cities the model did not
// over-predict (Bangkok, Cape Town, Delhi, Dubai, Singapore) end up one to
// two points under: per-city bias is worth a weekly look. Not for a vector
// whose month the artifact was trained on, not for any artifact but the one
// in MONTH_SUPPORT, and only in the configuration it was measured in
// (monthSupportServes): CROWD_SERVE_MODE model, CROWD_NOWCAST_ENABLED on and
// the quantile map off. The graph treats October to December alike and
// January and February differently, so the figures below are for October to
// December.
//
// CROWD_ZERO_CURVE_MODEL=true. An hour whose own curve row says zero, with
// neighbours that say zero or nothing, blends to a baseline of 0, and the
// no-baseline exit in predictBusyness handed it to the rule engine, which
// does not read the venue's curve and answered 31 points too high on average
// there. With the switch on, the model answers it at baseline 0, plus
// DEVIATION_WEIGHT times the strict offset (trailingOffsetBefore), and no
// nowcast, which was not measured there. On the 5,235 readings of such hours
// in 2026-10-30..11-05 (78% of them exactly 0): within 10 points 8.0% ->
// 80.6%, mean absolute error 33.8 -> 8.1 with the month average (72.7% and
// 10.2 without it); on every live reading as shown, both switches together
// +4.99 points within 10 (4.23 to 5.71). The gain is mostly the rule engine's
// error going away: the model's number at a baseline of 0 is 5 or less on 94%
// of these hours. In the week before the export's 10-12..10-23 feed outage
// only one such reading in ten was 0, and on those 111 readings the model's
// number was further off on average than the rule engine's (mean absolute
// error 35.6 against 30.6), so these hours' bias is worth watching. Only where
// the lookup found the hour's own row (storedZeroSlot); a venue with no row, a
// refused lookup and a failed one are answered exactly as before. And
// only in the configuration it was measured in (zeroCurveServes): an artifact
// it was measured under (ZERO_CURVE_FITTED_ON, and since the November 2026
// retrain ZERO_CURVE_ALSO_SERVES), CROWD_SERVE_MODE model, CROWD_NOWCAST_ENABLED on and
// the quantile map off. bandEval's model-served population stays the hours
// with a positive baseline, so these hours are counted only among every live
// reading as shown.
//
// WHAT THOSE MEASUREMENTS WERE TAKEN ON (2026-11-27). Every figure above for
// either switch, and both choices to serve them, rest on readings dated from
// 2026-10-23, which the data provider generated from its own weekly forecast:
// zero wherever its forecast is zero, which real readings were not (before the
// outage they were above zero at about 80% of such hours). So those figures
// are not published as accuracy any more (SWITCHED_UNMEASURED), and whether
// either switch should keep serving is a separate decision: both serve
// exactly as before.
//
// BOTH SWITCHES NAME THEMSELVES on the number they changed: '+month_support'
// and '+zero_curve' in modelVersion (servedModelVersion), which
// served_predictions records. Their confidence is unmeasured (above).
// ---------------------------------------------------------------------------
const MONTH_SUPPORT = Object.freeze({
  '2.6.0-starling': Object.freeze([3, 4, 5]),
});
const ZERO_CURVE_FITTED_ON = '2.6.0-starling';

// 2.8.0-STARLING ON THE SAME HOURS, MEASURED 2026-11-26, before it shipped.
// The switch was keyed to one artifact, so the retrain would have handed
// these hours back to the rule engine. Replayed through bandEval on the
// 10,759 zero-curve readings of 2026-11-12..11-25 (31 cities, the
// fortnight held out of that artifact's training; 77.5% of them exactly 0),
// the model at baseline 0 against the rule engine, within 10 points and mean
// absolute error:
//   every earlier reading visible          79.3% against 8.2%, 8.01 against 33.83
//   none newer than a week (today's feed)  80.5% against 8.2%, 7.40 against 33.83
//   none inside the offset's four weeks    79.9% against 8.2%, 7.72 against 33.83
// (date-block 95% interval on the middle row's difference: 70.2 to 74.8
// points). That artifact takes the offset as an input, so nothing is added
// after it here either, and it has no month to average. On that replay the
// switch serves under it (ZERO_CURVE_ALSO_SERVES). A later artifact is not
// on that list until somebody replays it.
//
// THOSE READINGS WERE GENERATED (2026-11-27). Every reading of that fortnight
// is one the data provider made from its own weekly forecast, and 77.5% are
// exactly 0 because its forecast is 0 there. So the figures below describe
// how closely the model reproduces the provider's zeros, not real crowds,
// and a zero-curve number publishes none of them (SWITCHED_UNMEASURED). They
// are kept as the record of what the decision to serve rested on. The list
// that decides serving is a separate constant, so this record can never
// change which hours the model answers.
//
// 3.0.0-STARLING ON REAL READINGS (2026-11-28), before it shipped: the 1,831
// real readings of 2026-09-29..10-12 in Philadelphia and Lehigh at hours whose
// stored curve is zero (the confirmation set of the 2026-11-27 zero-curve
// test, out of this artifact's training), the model at baseline 0 with no
// reading input against the rule engine: exact level 44.6% against 21.9%,
// within 15 points 39.9% against 25.2%, mean absolute error 35.2 against 30.7,
// the same trade 2.8.0 makes there (44.6%, 39.9%, 35.0). So the switch serves
// under it too. As with every zero-curve number, nothing here is published
// (SWITCHED_UNMEASURED).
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

// The trained months to average a vector over and where its month slots are,
// or null: an artifact MONTH_SUPPORT does not name, a vector with no month
// slot, or a month the artifact was trained on. Pure; the caller reads the
// switch and the quantile map.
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

// The mean of the first `n` outputs, summed in order and divided once, which
// is the arithmetic the measurement used. An output that is not a finite
// number is returned as it is, so the non-finite guard in predictBusyness
// refuses it as it refuses a single run's.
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

// Whether the month average may run, under this artifact and these switches:
// the artifact MONTH_SUPPORT names, in the configuration it was measured in.
// Its figures (MONTH_SUPPORT_MEASURED) were measured with the strict offset
// and the nowcast on, so with the nowcast off (the stored median, no reading)
// a number would publish a figure for arithmetic that did not run; and the
// quantile map was fitted on the outputs as they were. Pure, like the one
// below, so bandEval asks it the same question.
function monthSupportServes(meta, { serveMode: mode, nowcast, qmapApplies }) {
  return Boolean(meta)
    && Boolean(MONTH_SUPPORT[meta.model_version || ''])
    && mode === 'model'
    && nowcast === true
    && !qmapApplies;
}

// Whether a zero-baseline hour may be answered by the model, under this
// artifact and these switches. Pure, so bandEval asks it the same question
// about the configuration it replays.
function zeroCurveServes(meta, { serveMode: mode, nowcast, qmapApplies }) {
  return Boolean(meta)
    && zeroCurveMeasuredOn(meta.model_version || '')
    && meta.label_type === 'delta'
    && mode === 'model'
    && nowcast === true
    && !qmapApplies;
}

// Whether a zero baseline is the hour's own row blending to zero, read off
// THIS request's own lookup (getBaseline's `miss`): `rowMeta`, the provenance
// of the very entry its number came from (only blendBaselineRows writes one,
// and only for an hour with its own row), and `ownReason`. Never the cache
// read again afterwards: another request can write the slot in between (a
// positive baseline primed while this request's other lookups finish, and
// this zero would be served as a zero-curve hour). Nor the miss the slot
// RECORDED: an earlier failure's marker outlives the whole-curve read
// (primeBaselineCache) that later answered the slot. A refused or failed
// lookup reports no provenance; the reason is checked as well, so the rule
// holds if one ever does.
function storedZeroSlot(rowMeta, ownReason) {
  return Boolean(rowMeta)
    && rowMeta.basis === 'baseline_row_written'
    && ownReason !== 'refused'
    && ownReason !== 'error';
}

// WHAT EITHER SWITCH'S NUMBERS WERE MEASURED AT: within 15 of the served
// number, measured through bandEval.js on every reading of 2026-10-23..11-05
// that the arithmetic produced. Published until 2026-11-27 and not since
// (SWITCHED_UNMEASURED): every one of those readings is one the data provider
// generated from its own weekly forecast, which is why they "sat much closer
// to the venue's pattern" than September's real readings (a reading carried
// at full weight was within 15 points on 96.5% of them against the 83.0
// measured in September). Kept as the record of what the switches were
// chosen on; nothing reads these figures to publish or to serve.
const MONTH_SUPPORT_POPULATION = 'readings 2026-10-23..11-05 (31 cities, read-only rehearsal export of 2026-11-05), generated by the data provider from its own weekly forecast and not measurements; each number as CROWD_MONTH_SUPPORT and CROWD_ZERO_CURVE_MODEL serve it, offset and nowcast weights as shipped; the month average was chosen on 10-23..10-29 of this window';
const MONTH_SUPPORT_MEASURED = Object.freeze({
  readings: 'generated',
  // The model's number with the strict offset and no nowcast reading it uses.
  model: Object.freeze({ within15: 84.4, rows: 141664 }),
  // A reading two or three hours old blended in at the model table's weight.
  // One hour old is carried at full weight (its figure is SERVE_MEASURED's),
  // and four or more weigh nothing.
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

// ---------------------------------------------------------------------------
// A VENUE WITH NO CURVE OF ITS OWN: CROWD_NO_CURVE_FALLBACK, OFF UNLESS SET.
//
// The no-baseline exit in predictBusyness hands a venue with no row in
// ml_venue_baselines to the rule engine (crowdEngine.calculateCrowdScore), a
// hand-written curve per category scaled by review count. The shipped artifact
// carries a better answer to the same question: metadata.category_baselines,
// the mean label per category, weekday and hour over its training frame, keyed
// "<category>_<dow>_<hour>". buildFeatureMap already reads it for the
// category_baseline feature, so it is in memory at the exit and costs nothing.
//
// MEASURED offline on held-out live readings, each venue scored with its own
// curve withheld, for venues with 200 or more Google reviews:
//
//                          rule engine   category table
//   Lehigh (7,276 rows)
//     MAE                      28.88        25.17   the difference's two-way
//                                                   CI95 is [-4.95, -2.82]
//     within 10                20.7%        29.5%
//     exact band               22.4%        33.5%
//     within one band          61.7%        65.3%
//   Miami
//     MAE                      35.37        26.96
//
// Under 200 reviews the table loses within one band to the rule engine by 6.1
// points, so 200 reviews is the gate and the rule engine still answers below
// it.
//
// PHILADELPHIA, CHECKED 2026-10-14, and the switch turned on in production the
// same day (scripts/ml/train/noCurveFallbackEval.js; MODEL-METRICS.md, "The
// no-curve fallback, checked on Philadelphia"). On every live reading of
// 2026-09-01..10-12 whose venue this gate serves (75,715 readings, 557 venues,
// 42 dates), each venue's curve withheld, table minus rule engine with
// date-block 95% intervals: MAE 26.78 against 29.84 (-3.06 [-3.42, -2.73]),
// exact level 28.7% against 21.1% (+7.6 [6.9, 8.6]), within one level 62.5%
// against 60.1% (+2.4 [0.9, 4.0]). Lehigh and Miami on 09-09..10-08, the dates
// after the first study, which no choice here was made on: MAE -3.27 and
// -7.17, exact level +9.4 and +5.8, every interval clear of zero.
//
// 2.8.0-STARLING'S OWN TABLE, MEASURED 2026-11-26, before that artifact
// shipped. A retrain builds a new table from its own training frame, so the
// figures above say nothing about it. The same script, with
// --allow-version=2.8.0-starling --from=2026-11-12, over the Philadelphia,
// Lehigh and Miami rows of the November export: on every live reading of
// 2026-11-12..11-25 whose venue this gate serves (159,163 readings, 1,609
// venues, the fourteen days whose live readings were held out of that
// artifact's training), each venue's curve withheld, table minus rule engine
// with date-block 95% intervals: MAE 10.82 against 18.46 (-7.64 [-8.04,
// -7.26]), exact level 58.7% against 38.2% (+20.5 [17.7, 23.1]), within one
// level 95.2% against 85.3% (+10.0 [8.9, 11.1]). Each city clears both tests
// on its own: MAE -7.21 in Philadelphia, -7.29 in Lehigh, -12.97 in Miami,
// exact level +19.3, +20.9 and +26.5. So the constant below names
// 2.8.0-starling, and v2.6.0-starling's table is served beside nothing.
//
// THAT FORTNIGHT'S READINGS WERE GENERATED (2026-11-27). Every reading of
// 2026-11-12..11-25 is one the data provider made from its own weekly
// forecast, not a measurement, and 2.8.0-starling's table is itself built
// mostly from such readings. So the check above shows that the table is
// close to the provider's numbers, not that it beats the rule engine on
// real crowds, and the table's number publishes no measured figure
// (noCurveFallbackResponse). Whether it should keep serving is a separate
// decision; the gate below is unchanged and serves exactly as before.
// v2.6.0-starling's table did beat the rule engine on real readings (the
// figures above, 09-01..10-12), but it is a different table.
//
// 3.0.0-STARLING'S OWN TABLE, MEASURED 2026-11-28 ON REAL READINGS, before
// that artifact shipped. The same script, --allow-version=3.0.0-starling
// --from=2026-09-01 --to=2026-10-12, over Philadelphia, Lehigh and Miami: on
// the 146,217 real readings whose venue this gate serves (1,515 venues, 42
// dates), each venue's curve withheld, table minus rule engine with
// date-block 95% intervals: MAE 25.87 against 29.32 (-3.45 [-3.73, -3.18]),
// exact level 30.2% against 22.1% (+8.1 [7.4, 9.2]), within 15 points 37.2%
// against 29.2%. So the constant below names 3.0.0-starling. The number still
// publishes no measured figure (noCurveFallbackResponse), as before.
//
// WHAT IT TAKES, every one of these, or the rule engine answers exactly as it
// always has:
//   * the switch: "category_curve", exactly. Anything else that is set is
//     logged once and left off, the way serveMode treats CROWD_SERVE_MODE;
//   * the artifact the table was measured on (NO_CURVE_FALLBACK_FITTED_ON). A
//     retrain's table is a different table, and nobody has measured it until
//     the constant is moved on a measurement like the two above;
//   * 200 or more Google reviews, read off the two fields buildFeatureMap reads
//     but without its median fill: a count nobody gave us is not 200;
//   * the corpus gap. A refused or failed baseline lookup never found out
//     whether the venue has a curve, and a popular_times payload that answered
//     zero is the venue's own pattern saying zero;
//   * no ml_venue_baselines row for the venue at all (venueHasCurve). A venue
//     whose own curve is zero at this hour is closed or empty by its own
//     pattern, and its category's typical level must not be put over that;
//   * a category named by the venue's own first three Google types
//     (NO_CURVE_FALLBACK_TYPES_READ, noCurveFallbackCategory), never
//     guessCategory's catch-all 'restaurant' for a list it did not recognise;
//   * a finite value in the table for that category at the weekday and hour
//     buildFeatureMap reads off the same timestamp.
//
// WHAT IT IS CALLED, everywhere. predictionMethod NO_CURVE_FALLBACK_METHOD,
// 'rule_engine_category_table': never 'ml', which services/moneyHub.js and the
// coverage counter read as the venue's own data. It starts with rule_engine
// because that prefix is what the iOS builds already shipped read as "a
// category prior, not LIVE" (ConsumerVenueCard isLiveNow, before it let only
// 'ml' be LIVE), and they cannot be updated; the note at the constant in
// crowdEngine says why that is true of this number. The coverage counter still
// gives it a leg of its own, by the exact name. modelVersion is null because no
// model ran. crowdEngine.describePredictionSupport hedges it like any category
// prior ("Usually busy") and crowdEngine.describeServedArithmetic names it
// 'category_typical', so every surface words it as what is typical for that
// kind of place at that hour: not this venue's pattern, not the model, not a
// live reading.
// ---------------------------------------------------------------------------
const NO_CURVE_FALLBACK_SWITCH = 'category_curve';
const NO_CURVE_FALLBACK_METHOD = crowdEngine.NO_CURVE_FALLBACK_METHOD;
const NO_CURVE_FALLBACK_MIN_REVIEWS = 200;
const NO_CURVE_FALLBACK_FITTED_ON = '3.0.0-starling';

// WHAT THE TABLE'S NUMBERS WERE MEASURED AT: the table's own within-15 on the
// readings it serves, each venue scored with its own curve withheld, in the
// three cities the gate was studied in. It belongs to one artifact's table.
// v2.6.0-starling's was within 15 points 37.1% of the time on the 133,071
// real readings of 2026-09-01..10-12 (the policy's 35.6%; until 2026-10-14
// the card carried the gated policy's 41.3% on 4,248 readings from three days
// of Lehigh and Miami), and the card published it while that table served.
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

// THE FIRST THREE GOOGLE TYPES, because those are the types the table was
// measured on. The study read each venue's category with guessCategory over
// google_type_1..3, which train/export_training_data.js writes as types[0..2]
// of ml_venues.google_types: the same Places (New) array, in the same order,
// that the card and the vote list hand this function whole. A type further
// down that array can change the row. ['american_restaurant', 'restaurant',
// 'food', 'bar'] was measured as a restaurant, 39 ("Not Busy") on a Friday at
// 10 PM, and read whole it is a bar, 66. So the row is read off the same three.
const NO_CURVE_FALLBACK_TYPES_READ = 3;

// ONLY A KIND OF PLACE THE TABLE HAS A ROW FOR, named by the venue's own types.
// guessCategory answers 'restaurant' for every type list it does not recognise
// and for an empty one. That is right for the model's category feature, which
// needs some category, and wrong here: an airport, a hotel, a hospital or a car
// repair shop would be served the restaurant row as what is typical for that
// kind of place, with a figure measured on places none of which was one. Every
// row the study scored was a corpus venue in one of the table's thirteen
// categories. So the category has to come from a type that names it. Nothing in
// guessCategory tests for a restaurant (a restaurant is what is left over), so
// 'restaurant' is kept only when the types say restaurant: 'restaurant' itself
// or any '*_restaurant'. 'food' does not count; Google puts it on supermarkets.
// Null sends the venue to the rule engine, which has its own curves for the
// kinds of place the table has none for.
//
// Re-read on the study's own rows with this gate: the published policy's
// within-15 on the 4,248 score-window rows is 41.29 against 41.34 without it,
// so the 41.3 published until 2026-10-14 stood. The gate sends about 2 in 100 of the 200+
// review rows back to the rule engine: bars whose first three types are kinds
// of bar guessCategory does not name (bar_and_grill, gastropub, sports_bar),
// wineries, tea houses, a chocolate shop, a sporting goods store.
function noCurveFallbackCategory(types) {
  if (!types.length) return null;
  const category = guessCategory(types);
  if (category !== 'restaurant') return category;
  const saysRestaurant = types.some((t) => typeof t === 'string'
    && (t === 'restaurant' || t.endsWith('_restaurant')));
  return saysRestaurant ? category : null;
}

let unknownNoCurveFallbackLogged = false;

// "category_curve" and nothing else. A switch that is off by default must not
// be turned on by a near miss, so case and spacing count: ' category_curve'
// and 'CATEGORY_CURVE' are off, and say so once.
function noCurveFallbackEnabled() {
  const raw = process.env.CROWD_NO_CURVE_FALLBACK;
  if (raw === NO_CURVE_FALLBACK_SWITCH) return true;
  if (raw !== undefined && raw !== '' && !unknownNoCurveFallbackLogged) {
    unknownNoCurveFallbackLogged = true;
    console.warn(`[MLPredictor] CROWD_NO_CURVE_FALLBACK=${JSON.stringify(raw)} is not "${NO_CURVE_FALLBACK_SWITCH}"; a venue with no curve gets the rule engine.`);
  }
  return false;
}

// WHETHER THIS PROCESS CAN SERVE THE TABLE AT ALL, and if not, why not. The
// switch is only the first of three things it takes: predictBusyness answers
// every venue from the rule engine before it reaches the no-baseline exit
// when no model is loaded, and a loaded artifact other than the one the table
// was measured on (NO_CURVE_FALLBACK_FITTED_ON) carries a table nobody has
// measured. The gate (noCurveFallback) and the coverage block the money hub
// prints (predictionCoverage) both read this one answer, so the panel cannot
// say the table is being served while the gate refuses it.
//   serving    true only when all three hold;
//   switchSet  CROWD_NO_CURVE_FALLBACK is exactly "category_curve";
//   offReason  null, or why a set switch serves nothing: 'model_not_loaded'
//              or 'model_version' (the version found is
//              metadata.model_version, which predictionCoverage already
//              publishes as modelVersion).
function noCurveFallbackState() {
  if (!noCurveFallbackEnabled()) return { serving: false, switchSet: false, offReason: null };
  if (!useML || !metadata) return { serving: false, switchSet: true, offReason: 'model_not_loaded' };
  if (metadata.model_version !== NO_CURVE_FALLBACK_FITTED_ON) {
    return { serving: false, switchSet: true, offReason: 'model_version' };
  }
  return { serving: true, switchSet: true, offReason: null };
}

// The table's value for this venue at this hour, rounded and clamped to 0-100,
// or null when a gate that needs no query says no. Pure. `ts` is the venue wall
// clock predictBusyness scores on, read with the getters buildFeatureMap uses.
// Read only after noCurveFallbackState has said the table is served, which is
// where the artifact's version is checked.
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

// ---------------------------------------------------------------------------
// DOES THE VENUE HAVE A CURVE AT ALL: one ml_venue_baselines row, or none.
//
// The question the fallback turns on, and a different one from the slot lookup
// in front of it. getBaseline reads three rows around one hour, so its zero is
// either a venue with no curve or a venue whose curve is zero at this hour, and
// only the first may be given its category's typical level. One indexed probe
// answers it, asked only after every other gate has said yes, so with the
// switch off it never runs.
//
// Cached and charged like the place-keyed lookups at the top of this file:
// keyed on the place id, bounded at PREDICTOR_CACHE_MAX, and gated by
// allowVenueLookup in front of the query, so an unshaped id is refused for
// free, a refusal neither queries nor writes, and a failed query writes
// nothing. Both answer null, and the fallback needs a no: unknown is not one.
//
// A YES IS HELD A DAY, like the slot answers it is read beside
// (BASELINE_CACHE_TTL). A stale yes only keeps the rule engine, which is the
// answer every venue had before this existed.
//
// A NO IS TRUSTED FOR CURVE_ABSENT_RECHECK_MS, FIVE MINUTES, and asked again
// after that at the moment the gate would serve the table, which is the only
// place a no is ever read. A stale no is the one answer that could put a
// category value over a venue's own curve. The collector gives a venue its
// first rows at whatever hour it reaches it, and a headline that never builds
// a strip (a pin, a badge, a vote-list row) used to stand on the no from
// before that for the hour a no was held.
//
// WHY FIVE MINUTES. Measured 2026-10-06 on a local Postgres holding
// production's row count (3,455,592 rows over 20,569 venues, migration 006's
// table and index): the probe is an index-only scan touching 3 or 4 buffers,
// 0.04 to 0.07 ms inside Postgres and a 0.3 ms median, 0.7 ms p99, round trip,
// under the 0.44 ms slot lookup every cold headline already makes. Only a
// venue that passes every other gate is ever probed (the switch, the starling
// artifact loaded, no stored baseline at this hour, 200 or more reviews, no
// popular_times, a category its own types name), so the cost is at most
// twelve probes an hour for each such venue that people keep looking at,
// each one charged like the slot lookup to the venue-lookup budget of the
// account whose request reached the gate (1,500 an hour). Twenty such venues
// looked at all hour long is 240 of those units at five minutes, and would be
// 600 at two. In exchange, a no from before the collector reached a venue
// stands for five minutes at most. That is shorter than the ten minutes a
// strip remembers a curve for (CURVE_CACHE_TTL), which is why replaying a
// remembered empty curve writes nothing here (primeVenueCurve): replayed as
// a fresh no, it would keep restarting the five minutes.
//
// EVERY READ THAT SEES THE VENUE'S ROWS ANSWERS IT, AND AN OLDER NO NEVER
// OVERWRITES A NEWER ANSWER (noteCurvePresence): a strip's whole-curve read,
// the rows it remembers and replays (primeBaselineCache, which the advisor's
// curve read also goes through), a slot lookup that finds rows
// (getBaseline), the neighbour self-read (getSelfBaselines) and the count a
// venue profile save makes (services/venueCorpus.js, noteCurveRowsSeen). So
// once any read in this process has seen a venue's rows, no response puts the
// table beside them.
// ---------------------------------------------------------------------------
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

// THE ONE WRITER, AND THE RULE THAT KEEPS AN OLDER NO FROM UNDOING A NEWER YES.
//
// Every read of ml_venue_baselines for one venue answers the question the
// probe asks, and it costs nothing to keep, because the read was already made
// and charged; a refused or failed read never reaches this. `askedAt` is when
// that read was sent, and it is the answer's age: a no is trusted for
// CURVE_ABSENT_RECHECK_MS from it, so a read that took its time, or rows
// replayed from memory, never make a no look fresher than it is.
// `sentAfter` is curvePresenceWrites as it stood when that read was sent.
//
//   * A YES LANDS, unless a yes asked no earlier is already held. Rows were
//     there, the collector adds a venue's rows and almost never takes them all
//     away, and a yes held too long only keeps the rule engine.
//   * A NO LANDS ONLY IF NOTHING WAS WRITTEN AFTER ITS READ WAS SENT. The race
//     this closes: a headline's probe is sent while the venue has no rows and
//     is slow to come back, the collector writes the rows, a strip reads them
//     and writes yes, and the probe lands last. Written unconditionally, its
//     no stood for the whole window over a venue with a curve.
//
// Only while the switch is on, the only time anything reads this map, so with
// it off no read anywhere writes or keeps anything here.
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

// Whether a read in this process has seen the venue's rows, from memory
// alone: a yes still inside the day it is held. Asks nothing and costs
// nothing; with the switch off the map is empty and this is always false.
function curveSeen(placeId) {
  const held = placeId ? curvePresenceCache.get(placeId) : null;
  return Boolean(held && held.data && Date.now() - held.ts < BASELINE_CACHE_TTL);
}

// The table's value when every gate holds, or null for the rule engine. The
// switch is read first (noCurveFallbackState), so with it off this returns
// before anything else runs. Never throws: whatever goes wrong in here, the
// venue keeps the answer it had before this existed.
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

// The answer, in the rule-engine exits' shape plus two fields a model answer
// carries, for the reasons the notes in predictBusyness give:
// confidenceMeasurement, because the confidence integer never travels without
// what it is, and baselineScore, the ordering axis, because this table is what
// ranks this venue's hours for the best-time and peak lines. No factors: none
// of the rule engine's went in.
//
// THE CONFIDENCE IS UNMEASURED (2026-11-27). The only figure for the table
// served, 2.8.0-starling's, was measured on readings the data provider
// generated from its own weekly forecast (the note above
// NO_CURVE_FALLBACK_POPULATION), so it is not published as accuracy. The
// integer is `ladderConfidence`, crowdEngine's input-completeness figure for
// this venue (the rule-engine answer the exit already computed), and the
// block says 'unmeasured', the way servedConfidence reports a number with no
// figure. Only what is claimed changed: the number is the table's, as before.
function noCurveFallbackResponse(value, eventsSeen, eventsReason, ladderConfidence) {
  const ladder = Number(ladderConfidence);
  return {
    score: value,
    label: getLabel(value),
    confidence: Number.isFinite(ladder) ? Math.max(0, Math.min(100, Math.round(ladder))) : 0,
    factors: {},
    // What the number read: Google's types and review count (the category and
    // the gate) and the artifact's category table. Not the model, the weather,
    // the event listing or any live reading.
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

// WHY AN UNCHECKED STREET DOES NOT MOVE THE CONFIDENCE FIGURE.
//
// The obvious symmetry with weatherPenalty is wrong, and the reason is worth
// keeping. Weather's 15 is not a judgement call: it is the exact amount
// crowdEngine's input-completeness ladder ADDS for having a live reading, so
// taking it back off is arithmetic on a quantity that already exists. Nothing
// in this system has ever measured what an unchecked event listing is worth,
// so any number here would be one somebody made up and then published to a
// user as a measurement. __tests__/confidenceHonesty.test.js exists because
// this file already shipped such a number once (`|| 58`), and it re-scans the
// serving path for new ones on every run.
//
// So the fact is stated instead of priced: `eventsObserved` and
// `eventsUnavailableReason` ride on the response, and 'ticketmaster_events'
// leaves dataSourcesUsed when the listing was never reached. A caller that
// wants to discount the score can, on evidence it can see. Measure the cost
// first, then charge it.

// `slotInstantMs` is internal: predictHourlyForecast passes the real instant it
// already resolved for the slot (forecastSlots), so a slot's event window and
// its weather are read at the SAME moment. Every other caller leaves it out and
// the instant is resolved here from the timestamp and the venue's clock.
async function predictBusyness(venue, weather, timestamp, options = {}, slotInstantMs) {
  await init();
  const userId = options && options.userId != null ? options.userId : undefined;
  // `anonymous` marks a caller with no account behind it that is reachable from
  // the open internet (routes/publicCrowd.js, routes/badge.js). It charges the
  // unauthenticated share of the event ledger on top of the global one, so
  // public traffic cannot spend the whole day out from under signed-in callers.
  // See EVENT_UNAUTH_DAILY. Not the same thing as "no userId": background jobs
  // also pass no id and are deliberately outside this bucket.
  const eventOpts = options && options.anonymous ? { anonymous: true } : undefined;

  if (!useML) {
    const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
    result.predictionMethod = 'rule_engine';
    result.modelVersion = null;
    // No listing was queried on this path, so the field states that rather than
    // going absent. An undefined here reads as observed to every caller that
    // tests eventsObserved !== false, which is the inference this field exists
    // to remove.
    result.eventsObserved = false;
    result.eventsUnavailableReason = 'not_attempted';
    countPrediction(result.predictionMethod);
    return result;
  }

  // Declared OUT here, not inside the try, so the catch at the bottom can say
  // what it knows. The catch answers from the rule engine after an exception,
  // and until now it returned that answer with no provenance at all, which
  // every caller reads as observed: the one exit that fires when something
  // already went wrong was the one exit that claimed the street had been
  // checked. If the throw beat the lookup these keep their opening values,
  // which is the honest reading (nothing was attempted); if it came after, the
  // assignment below has already recorded what the lookup actually said.
  let eventsSeen = false;
  let eventsReason = 'not_attempted';

  try {
    // Fetch events, feedback, and baseline in parallel — all from local DB/cache
    // (null when the venue has no coordinate, and 0 is one: see venueCoordinate).
    const lat = venueCoordinate(venue.location?.latitude, venue.latitude, venue.lat);
    const lng = venueCoordinate(venue.location?.longitude, venue.longitude, venue.lng);
    const placeId = venue.place_id || venue.google_place_id || null;
    const ts = timestamp ? new Date(timestamp) : new Date();

    // Event lookup needs a REAL instant (UTC query window), not the venue
    // wall clock the feature builder consumes — see trueEventInstant, and
    // venueInstant for the venue whose zone gives the offset at THIS hour.
    const eventInstant = Number.isFinite(slotInstantMs)
      ? new Date(slotInstantMs)
      : venueInstant(ts, venue);

    // This request's own baseline lookup: why it came back zero (`reason`)
    // and the provenance of the entry it answered with (`rowMeta`); see
    // getBaseline.
    const baselineMiss = {};
    // How long each of the four lookups took, for noteSlowLookups. Timing
    // only: a lookup that rejects still rejects, and every value is the
    // lookup's own.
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

    // DID ANYONE ACTUALLY CHECK THE STREET. `observed === false` is
    // getNearbyEvents saying no answer reached it: a missing key, an exhausted
    // budget, a provider error, a timeout. The feature vector treats that as
    // no information (see the long note in buildFeatureMap), which is the right
    // input but the wrong thing to stay silent about, so it is stated in the
    // response and taken out of dataSourcesUsed. A shape with no flag at all is
    // read as observed, matching every caller that predates the contract.
    eventsSeen = eventData.observed !== false;
    eventsReason = eventsSeen ? null : (eventData.unavailableReason || 'unknown');

    // Best-available baseline: stored table first, else read it directly off
    // the venue's Google popular_times payload so even the FIRST request for
    // a venue runs through the ML model instead of the fallback.
    //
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
    // How old the number under this score is. Captured HERE, where the branch
    // that chose the baseline is still visible, because the two branches have
    // genuinely different ages: a stored row can be months old, while a
    // popular_times payload was fetched for this request.
    let baselineData = baselineProvenanceFor(placeId, ts.getDay(), ts.getHours());
    if ((!baseline || baseline <= 0) && venue.popular_times) {
      baseline = baselineFromPopularTimes(venue.popular_times, ts.getDay(), ts.getHours());
      baselineData = {
        source: 'google_popular_times',
        asOf: Date.now(),
        // Not 'baseline_row_written': this one did not come out of the table at
        // all, it came off the live Places payload, so its age is real rather
        // than an upper bound.
        basis: 'live_places_payload',
        stale: false,
        staleAfterMs: BASELINE_STALE_AFTER_MS,
      };
      // Persist for future requests/hours (async, non-blocking).
      storeGoogleBaselines(placeId, venue.popular_times).catch(() => {});
    }

    // No-baseline guard (delta models only): the delta model reconstructs
    // score = baseline + clamp(delta, ±30). With baseline 0 that caps the
    // score at ~30 ("Not Busy") no matter how packed the venue really is —
    // worse than the rule engine for a venue we know nothing about. Venues
    // with NO stored baseline AND no popular_times land here, and so does an
    // hour whose own row blends to zero; the rule engine answers, or, with
    // CROWD_NO_CURVE_FALLBACK on and no curve at all, the category table (see
    // the corpus-gap branch below). The exception is zeroCurveSlot, just
    // below: for an hour whose own row says zero, the model at baseline 0 was
    // measured far closer than the rule engine (CROWD_ZERO_CURVE_MODEL), and
    // it skips this exit when that switch serves.
    // (Retrain plan: teach the model an absolute head so this path dies.)
    // The two-head candidate's profile head takes the stored baseline as an
    // input and was trained only on venues that have one, so it is held to
    // the same guard; a cold venue is out of its training distribution.
    const baselineRequired = metadata.label_type === 'delta' || metadata.label_type === 'two_head';
    // Read here, above the no-baseline exit, because the zero-curve hour below
    // needs them to decide whether that exit answers; the weather guard after
    // the exit reads the same two values.
    const hasWeather = hasTempReading(weather);
    const weatherNormMissing = !hasWeather
      && (metadata.feature_names || []).includes('temperature')
      && tempForFeature(weather, lat, ts.getMonth() + 1) == null;
    // Which of the three zeros this was, when the baseline is one. This
    // request's own reason first; the slot's recorded reason only when this
    // call answered from the cache and wrote none.
    const miss = baselineMiss.reason !== undefined
      ? baselineMiss.reason
      : baselineMissFor(placeId, ts.getDay(), ts.getHours());
    // CROWD_ZERO_CURVE_MODEL (the block above zeroCurveServes): an hour whose
    // own curve row blends to zero is answered by the model at baseline 0,
    // when the switch, the artifact and the serving configuration are the ones
    // it was measured in. Everything else at a zero baseline takes the exit
    // below exactly as it did before the switch existed.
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
      // Which of the three zeros this was (`miss`, above). `no_baseline` stays
      // the name of the corpus gap so every existing reader of that tag keeps
      // its meaning; the two failures get their own names instead of
      // borrowing it.
      result.predictionMethod = miss === 'refused' ? 'rule_engine_baseline_refused'
        : miss === 'error' ? 'rule_engine_baseline_error'
        : 'rule_engine_no_baseline';
      result.modelVersion = null;
      result.eventsObserved = eventsSeen;
      result.eventsUnavailableReason = eventsReason;
      // THE CORPUS GAP, ANSWERED FROM THE CATEGORY TABLE when
      // CROWD_NO_CURVE_FALLBACK holds for this venue (the block above
      // noCurveFallbackEnabled). Only the corpus gap: a refused or failed
      // lookup never found out whether the venue has a curve. With the
      // switch off this returns before it reads anything, and the rule
      // engine's answer above is served exactly as it was.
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

    // Weather honesty. With no reading the vector carries the
    // training run's climatology for this venue (see tempForFeature). If the
    // metadata has no climatology at all there is no in-distribution number to
    // hand a model that was trained on `temperature`, and zero-filling it would
    // be 0°F — so the rule engine, which handles a null reading honestly,
    // answers instead of the model guessing cold. (hasWeather and
    // weatherNormMissing are read above the no-baseline exit.)
    if (weatherNormMissing) {
      const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
      result.predictionMethod = 'rule_engine_no_weather_norm';
      result.modelVersion = null;
      result.eventsObserved = eventsSeen;
      result.eventsUnavailableReason = eventsReason;
      countPrediction(result.predictionMethod);
      return result;
    }

    // CROWD_SERVE_MODE (off unless set; see the block above serveMode). Here,
    // after every rule-engine exit has had its say, so curve_offset serves
    // exactly the venue-hours the model path would have and no others. It
    // needs a positive baseline to be a curve at all, which every delta
    // artifact guarantees at this line except on a zero-curve hour
    // (CROWD_ZERO_CURVE_MODEL, which serves only in 'model' mode); under an
    // artifact that serves without one, the model answers as it always has.
    //
    // model_when_fresh chooses per number, so only that mode reads the venue's
    // row here, before any model runs: a fresh reading (isFreshReading) sends
    // the number down the model path, anything else down the curve_offset
    // path. The row it read is the one the offset and the nowcast use below
    // (mixEntry, read once), so the reading that chose the side is the reading
    // the rest of the arithmetic sees. Every other mode reads nothing new here.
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
      // The venue's own curve at this hour, the value blendBaselineRows
      // served. No model delta and no quantile map; the trailing offset joins
      // it below at CURVE_OFFSET_WEIGHT.
      score = Math.max(0, Math.min(100, Math.round(baseline)));
    } else if (twoHead) {
      // Two graphs, profile then deviation; see scoreTwoHead. A non-finite
      // output from either head throws into the catch below like the single
      // head's guard does. No live or sports context is gathered here: a
      // two-head artifact listing those features is refused at load
      // (twoHeadContextFeatureNames), so neither head can ask for one.
      score = await scoreTwoHead(ort, venue, weather, timestamp, eventData, feedback, baseline, neighbors);
    } else {
      // The live and sports inputs, read only for an artifact that lists
      // them (see the blocks above buildFeatureMap). The offset row and the
      // curve are the cached reads the rest of this function already makes;
      // the schedule is one cached table.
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
      // CROWD_MONTH_SUPPORT (the block above monthSupportFor): outside the
      // months the artifact was trained on, the vector once per trained month
      // in one run, and the outputs' mean, only in the configuration it was
      // measured in (monthSupportServes).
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
      // A model output that is not a finite number must not reach the arithmetic
      // below: NaN (or an empty output tensor's undefined, or an int64 head's
      // BigInt) sails through clamp-and-round as NaN, getLabel(NaN) falls through
      // every band to 'Packed', and the response ships score:null with
      // predictionMethod 'ml'. verifyModelShape can only check the head shape
      // when onnxruntime exposes outputMetadata, so this is the runtime backstop:
      // throw, and the catch below answers with the rule engine, honestly labelled.
      if (typeof rawOutput !== 'number' || !Number.isFinite(rawOutput)) {
        throw new Error(`model emitted a non-finite output (${String(rawOutput)})`);
      }
      if (metadata.label_type === 'delta') {
        // Delta-trained model: reconstruct absolute as baseline + clamp(delta)
        // + the dispersion-lab extremes push — see reconstructScore above for
        // why the clamp is ±50 and not metadata.delta_clamp_range's ±30.
        score = reconstructScore(rawOutput, baseline || 0);
      } else {
        score = Math.max(0, Math.min(100, Math.round(rawOutput)));
      }
    }

    // score-qmap, ON unless CROWD_QMAP_ENABLED=false. After the reconstruction,
    // before getLabel, so the band never describes a different number than the
    // one shown. The version check is not defensive padding: the table is one
    // artifact's quantile grid and would be meaningless applied to another's.
    let qmapApplied = false;
    if (!curveOffsetMode && qmapEnabled() && (metadata.model_version || '') === QMAP_FITTED_ON) {
      score = applyScoreQuantileMap(score);
      qmapApplied = true;
    }

    // THE PER-VENUE TRAILING OFFSET, applied last and before the word.
    //
    // After the reconstruction and after the quantile map, because it is a
    // correction to the PUBLISHED number and that is the number it was measured
    // against. Before getLabel, for the same reason the qmap is: the band must
    // never describe a different figure than the one on the card.
    //
    // It is a median over readings that already happened, taken from a table
    // this request does not write. Past-only relative to the request, but not
    // always relative to the hour scored: served during hour H after H's
    // sweep, the stored median includes H's own reading. The switched path
    // below leaves it out; the switched-off path keeps today's behaviour.
    //
    // In curve_offset mode the same offset, at the weight fitted for a curve
    // rather than for the model's number (CURVE_OFFSET_WEIGHT).
    //
    // WITH EITHER SWITCH ON, the offset is the one recomputed strictly before
    // the hour being scored (trailingOffsetBefore), not the stored median,
    // which after this hour's sweep includes this hour's own reading. That is
    // the offset bandEval.js measured the switches on. With both off the
    // stored median is served as it always has been, that leak included; see
    // the block above OFFSET_WINDOW_HOURS.
    let deviationApplied = null;
    // WHETHER A SWITCH CHANGED THE NUMBER THROUGH THE OFFSET ALONE. With the
    // nowcast on and no reading it can use, nothing else marks the number as
    // switched, yet the strict offset can differ from the stored median the
    // switched-off server would have added (a stored median of 40 against a
    // strict one of 20, or a stored offset against none at all). Recorded
    // here, by computing the stored offset's number beside the served one, so
    // crowdEngine.describeServedArithmetic can attribute it. Only read while a
    // switch is on; the switched-off response never carries it.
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

    // CROWD_NOWCAST_ENABLED (off unless 'true'; see the block above
    // serveMode). Last, on whichever number the mode produced, and before the
    // word, for the reason the quantile map and the offset are: the band must
    // describe the number on the card. It reads the readings the offset's row
    // already brought back, so it costs no query, and it never reads the
    // target hour's own reading (pickNowcastReading).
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

    // THE CONFIDENCE FIGURE, AND WHAT IT IS ALLOWED TO CLAIM.
    //
    // The `|| 58` that used to end this line is gone: a number with no
    // provenance, shipped to a user as a measurement. What replaces it depends
    // on what the artifact can actually support (readServedAccuracy).
    const accuracy = readServedAccuracy(metadata);
    if (accuracy.status === 'malformed') {
      // Only reachable under ML_SHIP_GATE_OVERRIDE; the load gate refuses this
      // artifact otherwise. Same shape as the non-finite-output guard: throw,
      // and the catch below answers with the rule engine, honestly tagged.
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

    // `ticketmaster_events` is a claim that the listing was consulted, so it
    // needs `observed`, not just `hasEvent`. A quiet night that Ticketmaster
    // actually answered for IS a source and now says so; an outage never is.
    //
    // In curve_offset mode the number reads neither the model, the weather nor
    // the listing (all three were still looked up, for the fields below), so
    // it names what it did read: the venue's curve and its live readings.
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
      //
      // `means: 'measured_accuracy'` describes THE NUMBER's provenance, not the
      // card's standing. Those are two separate questions and they are answered
      // in two places: this field says which metric produced the integer, and
      // crowdEngine.describePredictionSupport says whether anything vouches for
      // the axis it sits on. Since v2.6.0-starling flipped
      // ML_BASELINE_AXIS_VERIFIED to true they happen to agree for the ML path
      // (basis 'model_holdout', supported: true) — but they are still not the
      // same claim, and they come apart again the moment a pre-2026-08-18
      // artifact is served or a venue has three verified reporters, which
      // outrank the holdout and return basis 'user_reports'.
      confidenceMeasurement,
      // WHETHER THE NEARBY-EVENT INPUT IS A READING OR A BLANK. Always
      // present and always a boolean, so nothing downstream has to infer it
      // from the absence of `eventAlert`, which is the inference that let an
      // outage read as a quiet street. False means the event slots in the
      // vector held no information and this score is the venue's baseline
      // expectation for the slot rather than an event-aware number.
      eventsObserved: eventsSeen,
      eventsUnavailableReason: eventsReason,
      // HOW OLD THE NUMBER UNDER THE SCORE IS. This model is `label_type:
      // 'delta'` — score = baseline + clamp(delta, ±30) — so the baseline is
      // most of the answer, and until now nothing anywhere said when it was
      // measured. `asOf` is absolute and `stale` is a boolean, so a client can
      // caption the card without doing date arithmetic against a migration
      // history. Null when there is nothing honest to say (no stored row and no
      // popular_times), which cannot co-occur with a served ML score under a
      // delta model but is possible under an absolute-head one.
      baselineData: baselineData || null,
      // THE NUMBER THAT ORDERS THE HOURS (2026-08-20). `score` above is the
      // model's level and stays the published one; this is the smoothed
      // popular-times anchor the delta was added to, and it is what
      // crowdEngine's best-time and peak lines RANK on, because ranking is the
      // one thing the trained layer was measured to be worse at
      // (scripts/ml/HOUR-RANKING-EVAL.md: baseline 63.1% vs model 62.7% on
      // within-night hour pairs, bootstrap of the difference -0.49pp with a
      // CI95 that excludes zero).
      //
      // It is deliberately the SMOOTHED value getBaseline returns, not the raw
      // ml_venue_baselines cell and not popular_times[hour]: the evaluation's
      // baseline arm was the smoothed anchor, so serving anything else would
      // ship a predictor nobody measured. Internal to the serve path — routes
      // strip it before it reaches a client.
      baselineScore: Number.isFinite(Number(baseline)) && Number(baseline) > 0
        ? Number(baseline)
        : null,
      // Whether the score above went through the dispersion quantile map. Null
      // rather than false when the flag is off, so nothing downstream has to
      // decide what a `false` on a pre-flag response would have meant. Internal
      // to the serve path; routes strip it, same as baselineScore.
      scoreCalibration: qmapApplied ? 'score_qmap_v26' : null,
      // The per-venue trailing offset, if one was applied. Null when the venue
      // has no usable recent history, which today is most of them: of 268
      // served place ids only 73 carry the two readings the floor requires.
      // Reported rather than hidden for the same reason predictionMethod is: a
      // correction nobody can see is a correction nobody can debug, and this
      // one moves the published number.
      //
      // It does not reach a client today, and by a stronger mechanism than
      // baselineScore's: routes/crowd.js builds its response by NAMING the
      // fields it wants off this object rather than spreading it, so a new key
      // here is invisible until somebody adds it there on purpose. Keep it that
      // way. A per-venue offset published to clients is an invitation to
      // re-derive the venue's private level from the difference.
      recentDeviation: deviationApplied,
    };

    // Whether the model's own live features held a reading, present only for
    // an artifact that lists them and only on a number its graph made, so an
    // artifact that lists none (v2.6.0-starling) carries exactly the keys it
    // did. Internal like recentDeviation. With the serving switches off it is
    // how liveReadingsReached knows a live reading is in such a number, since
    // that model takes no offset after it.
    if (liveFeatureReadings !== null) response.liveFeaturesUsedReadings = liveFeatureReadings;

    // The two switches' own account of this number, present only while either
    // is on, so a switched-off response carries exactly the keys it always
    // did. Internal, like recentDeviation: routes name the fields they
    // publish, and a reading's value here is a venue's recent level.
    if (serveMode() !== 'model' || nowcastEnabled()) {
      response.serveMode = curveOffsetMode ? 'curve_offset' : 'model';
      response.nowcast = nowcastApplied;
      // True when the strict offset (trailingOffsetBefore) put a different
      // number here than the stored median would have, before any nowcast.
      response.offsetChangedBySwitch = offsetChangedBySwitch;
      // WHETHER ANY LIVE READING REACHED THIS NUMBER, said as a yes or a no
      // rather than left to be inferred from describeServedArithmetic. That
      // answer is null whenever the strict offset happens to land on the
      // stored one's score, and a live offset may still be in such a number,
      // so its absence cannot mean "no live readings". True when an offset of
      // live readings or a nowcast reading moved the number, or when the
      // model read one as an input (liveFeaturesUsedReadings), false otherwise.
      response.usedLiveReadings = Boolean(deviationApplied || nowcastApplied || liveFeatureReadings);
      // Under model_when_fresh, which side answered and the age in hours of
      // the newest earlier reading it was decided on (null when there is none
      // within NOWCAST_MAX_LAG_HOURS). serveMode above names the same side;
      // this says why. Internal like the rest of this block.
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

    // Counted HERE and not at the top of the try, because everything above can
    // still divert to the rule engine and the tally has to record the exit that
    // was actually taken.
    countPrediction(response.predictionMethod);
    countSwitchedArithmetic(curveOffsetMode, nowcastApplied);
    return response;
  } catch (err) {
    console.error('[MLPredictor] Prediction error, falling back:', err.message);
    const result = crowdEngine.calculateCrowdScore(venue, weather, timestamp);
    result.predictionMethod = 'rule_engine_fallback';
    result.modelVersion = null;
    // The fourth exit. The three above were given these fields when the
    // contract landed; this one was missed, and it is the exit that answers
    // after an exception, so the shape that reached callers on the worst path
    // was the shape that asserts the most.
    result.eventsObserved = eventsSeen;
    result.eventsUnavailableReason = eventsReason;
    countPrediction(result.predictionMethod);
    return result;
  }
}

// ---------------------------------------------------------------------------
// PER-SLOT WEATHER for the 24h strip (train/serve skew hunt 2026-08-19).
//
// Every training row carried the weather OF ITS OWN HOUR; the 24h forecast
// used to hand all 24 slots ONE current reading, so 3 AM was scored with
// 3 PM's temperature and "raining now" rained on tonight's dinner slot —
// worth 2-3 points on tail hours. weatherService.getHourlyForecast (the OWM
// 3-hour list) supplies dated entries; this picks the one nearest the slot's
// REAL instant.
//
// The live reading still wins near now: it is an observation where the
// forecast is a model, and OWM's first list entry can itself be hours out.
// 90 minutes is half the vendor's 3-hour step — past it the nearest forecast
// entry is closer in time to the slot than "now" is, and inside it the
// observation is. The same 90 minutes bounds a match at the far end: a slot
// past the 5-day horizon falls back to the live reading (the pre-fix
// behavior, kept as the honest degradation), never to a five-day-old entry.
// ---------------------------------------------------------------------------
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

// WHETHER A STRIP'S HOURS SAY WHAT MADE THEM: while any switch that changes
// what an hour can be made of is on. That is the two serving switches, and
// CROWD_NO_CURVE_FALLBACK, which puts the category table's number on hours the
// rule engine answered before. The venue dashboard's strip forwards a row's
// peak attribution only when its peak hour carries the yes or no below, so
// gated on the serving switches alone, a strip of category peaks went out
// with no attribution and was captioned as the crowd model's. With all three
// off, every hour keeps exactly the keys it had.
function hourlyAttributionOn() {
  return switchedArithmeticOn() || noCurveFallbackEnabled();
}

// WHETHER ANY LIVE READING REACHED THIS NUMBER, answered the same way whatever
// is switched on. A switched number says so itself (usedLiveReadings). With
// both serving switches off the model's number still carries the stored
// offset, a median of the venue's live readings, and says nothing about it, so
// the offset it recorded (recentDeviation, set whenever one was applied)
// answers instead, and for an artifact that reads the live features, whether
// they held a reading (liveFeaturesUsedReadings): that model takes no offset
// after it. A rule-engine or category-table number read no live reading. A
// switched-off hour that only said "no" would be telling Birdie never to
// mention live readings that are in the number.
function liveReadingsReached(result) {
  if (!result) return false;
  if (typeof result.usedLiveReadings === 'boolean') return result.usedLiveReadings;
  return Boolean(result.recentDeviation || result.liveFeaturesUsedReadings === true);
}

// ONE HOUR OF A STRIP, built from the answer predictBusyness gave for it.
// predictHourlyForecast builds every scored hour with this, and agreeWithStrip
// builds an hour it scores again with it, so the hour it writes back has the
// same keys in the same order as the hours beside it.
function stripHourEntry(result, hour, attributed) {
  // Which arithmetic made THIS hour's number when a switch changed it,
  // per entry for the reason predictionMethod is: a strip can mix hours
  // the nowcast moved with hours it had no reading for, and a chart
  // captioned off the current hour alone would credit live readings to
  // bars that never used one. Absent with every switch off, so a
  // switched-off entry keeps exactly its keys.
  const numberSource = crowdEngine.describeServedArithmetic(result);
  // predictionMethod per entry (skew fix c): without it a strip silently
  // mixed ML hours and rule-engine hours — a baseline exists at 19:00 but
  // not at 03:00 — and no client could tell which bars were which.
  return {
    hour,
    score: result.score,
    label: result.label,
    predictionMethod: result.predictionMethod || null,
    ...(numberSource ? { numberSource } : {}),
    // Whether a live reading reached THIS hour's number, as an explicit
    // yes or no on every hour while a switch is on (hourlyAttributionOn;
    // a rule-engine or category-table hour is a no). numberSource cannot
    // answer it by being absent: it is absent both for an hour no reading
    // touched and for one whose live offset happened to land on the
    // stored offset's score. Absent with every switch off, like
    // numberSource.
    ...(attributed ? { liveReadings: liveReadingsReached(result) } : {}),
    // The ordering axis for this hour, carried per entry because
    // crowdEngine picks it for the whole candidate set at once and has to
    // be able to see that EVERY hour it is about to compare has one. Null
    // on any hour the rule engine answered, which is what makes a mixed
    // strip fall back to model ordering instead of ranking half the night
    // on one number and half on another.
    baselineScore: result.baselineScore ?? null,
    // WHETHER THIS HOUR'S EVENT LOOKUP HAPPENED. predictBusyness has
    // carried this since the contract landed and the strip dropped it, so
    // the one view that shows a whole night at once was the one view with
    // no way to tell an outage from a quiet street. Exhaust the
    // Ticketmaster budget for a venue that still has a usable baseline and
    // every hour is scored through the identical branch that runs when the
    // provider answered and listed nothing; without this field the bars
    // are indistinguishable.
    //
    // PER ENTRY, NOT PER STRIP, and that is the honest granularity rather
    // than the convenient one. Each hour is its own predictBusyness call
    // with its own event-cache key, and allowEventFetch is a running daily
    // ledger, so a 24-hour strip can and does drain the budget partway
    // through: the early hours are readings and the later ones are blanks.
    // A single strip-level flag would have to pick one of those and
    // publish it over hours it is false for. (It would also not survive
    // JSON.stringify, since this function returns an array.)
    eventsObserved: result.eventsObserved !== false,
    eventsUnavailableReason: result.eventsObserved === false
      ? (result.eventsUnavailableReason || 'unknown')
      : null,
  };
}

// WHAT EACH HOUR OF A STRIP WAS SCORED WITH, kept beside the array
// predictHourlyForecast returned: the venue and options it was handed, whether
// its hours carry attribution, and per hour, in the array's order, the
// timestamp, the slot's real instant and the weather that hour was given, and
// what its answer added to the coverage counters (countsAddedBy; null for an
// hour predictBusyness threw on, which added nothing). An hour carries only
// its label, and agreeWithStrip needs the rest to score an hour again exactly
// as the strip scored it and to take back what the replaced answer counted. A
// WeakMap, so nothing is added to the array or its entries (nothing reaches a
// response), and an entry goes when its array does.
const stripScoring = new WeakMap();

// `options.userId` is forwarded to every hour's predictBusyness. This path is
// the largest single-request event fan-out in the app — 24 hours, each its own
// UTC hour slot in the event cache key, so a cold venue can be 24 upstream calls
// from ONE card view — which makes it the path that most needs to be charged to
// somebody.
async function predictHourlyForecast(venue, weather, startHour, count, baseTimestamp, options = {}) {
  await init();

  // No useML early return here any more: predictBusyness makes the same
  // ML-or-rule-engine decision PER HOUR and tags its answer, which is the
  // whole point of skew fix (c) — the old shortcut skipped per-slot weather
  // and produced entries that did not say which engine scored them.
  const hours = count || 12;
  const start = startHour != null ? startHour : new Date().getHours();
  const forecast = [];

  let base = baseTimestamp ? new Date(baseTimestamp) : new Date();
  // An unreadable baseTimestamp is not a timestamp — treat it exactly like an
  // omitted one (same normalization getNearbyEvents applies to its cache key).
  // Before this guard an Invalid Date rode through setHours untouched and
  // labelFor below read NaN off it, printing "NaN AM" over every entry.
  if (Number.isNaN(base.getTime())) base = new Date();
  base.setHours(start, 0, 0, 0);

  // THE LABEL IS READ OFF THE TIMESTAMP THAT WAS ACTUALLY SCORED.
  //
  // `ts` advanced by i * 3,600,000 ms — a fixed amount of ELAPSED
  // TIME — while the label was `(start + i) % 24`, a count of WALL-CLOCK hours.
  // Those agree only when no clock change falls between them. Across a DST
  // transition they diverge by an hour: on the fall-back night the entry
  // labelled "2 AM" had been scored at 1 AM, and on the spring-forward night
  // "2 AM" was labelled over a bar scored at 3 AM — an hour that does not exist.
  // Every feature in the vector comes from ts.getHours(), so ts is the truth and
  // the label has to follow it, not a parallel count that can drift from it.
  // (That drift needs a transition in the SERVER's zone. Railway runs UTC, which
  // has none, so there `ts` walks the venue's hours one at a time and the label
  // and every feature read the same hour.) The timestamps now come from
  // forecastSlots, which walks wall-clock hours, and the rule stands unchanged.
  //
  // THE VENUE'S OWN CLOCK CHANGE (fixed 2026-09-25, before the 2026-11-01
  // change). utcOffsetMinutes is the offset Google says is in force at the
  // venue now, and it used to be the only one this process held, so every
  // slot's real instant (the weather match and the Ticketmaster window) came
  // from it: on the night a venue changed its clocks, each slot after the
  // change was matched to the weather and events of the hour beside it, and
  // the strip drew a spring-forward hour that does not exist. The venue shape
  // now carries Google's `timeZone` (an IANA name), and forecastSlots walks the
  // venue's own wall clock through it: the skipped hour is not emitted, the
  // repeated hour is emitted once, and each slot's instant is the real start of
  // that hour at the door. A venue with no zone keeps the one offset, as before.
  // The label is still read off the scored timestamp, slot by slot.
  const labelFor = (d) => {
    const h = d.getHours();
    const period = h >= 12 ? 'PM' : 'AM';
    const displayHour = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${displayHour} ${period}`;
  };

  // ONE forecast fetch per card (cached and coalesced inside weatherService,
  // budget-refused misses return null and every slot keeps the live reading).
  // The slot instant handed to weatherForSlot is the REAL instant — `ts` below
  // is the venue wall clock encoded in server time (see trueEventInstant), and
  // matching a fake instant against the vendor's real-UTC entries would fetch
  // the wrong hour's weather by exactly the venue's offset. Each slot's instant
  // comes from forecastSlots, through the venue's zone when it has one, so it
  // stays real on the night the venue changes its clocks.
  //
  // Both coordinates or no forecast, and 0 counts (venueCoordinate). The old
  // `lat || lng` test fetched a forecast for longitude 0 when only the latitude
  // was known.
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

  // ONE EVENT CALL FOR THE WHOLE STRIP, seeded before the loop. Each hour below
  // asks getNearbyEvents for itself, and their upstream windows overlap by three
  // of their four hours, so a 24 hour strip re-bought most of the same events 24
  // times. With the card's own lookup that is 25 calls for one venue against a
  // daily budget of 1500, which is sixty cold cards a day for the entire product.
  //
  // The event instants are the slots' own, the same ones the loop uses for
  // weather, so the seeded slots are the slots the loop will ask for. The range
  // runs from the first slot to the last rather than for `hours` hours: across
  // an autumn clock change the slots span one real hour more than there are
  // slots, and a range of `hours` would have left the last one unseeded. An
  // hour this leaves without an answer asks for itself in the loop.
  //
  // WRAPPED, because this is an optimisation and an optimisation may never be
  // the reason a strip fails. __tests__/eventUnknownVsZero.js proves the point
  // by making options.userId a throwing getter: read outside a guard, that
  // exception escaped the per-hour try/catch below and took the whole forecast
  // with it, which is a worse outcome than the 25 calls this exists to avoid.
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

  // ONE BASELINE QUERY FOR THE WHOLE STRIP, for the same reason the event
  // prefetch above exists and in the same shape.
  //
  // Every hour below calls predictBusyness, which calls getBaseline, which
  // runs its own three-row query against ml_venue_baselines. A 24 hour strip
  // therefore ran 24 SEQUENTIAL round trips for rows a single unfiltered read
  // of the same venue returns in one — on the request path, against a
  // twenty-connection pool. services/advisorFacts.js already fixed the
  // identical problem for the advisor's week view; the crowd card's own strip,
  // which is the far more frequently opened of the two, was never given the
  // same treatment.
  //
  // CHARGED ONCE, NOT WAIVED. allowVenueLookup is the per-account venue-lookup
  // budget and it is consulted inside primeVenueCurve exactly as getBaseline
  // would have consulted it, so this pays one unit where the loop paid up to
  // 24. A refusal skips the prime entirely and every hour below takes its
  // normal refused path, which keeps the budget a real ceiling rather than
  // something an optimisation can step around.
  //
  // AND ONCE PER VENUE, NOT ONCE PER STRIP. The read, the charge and the
  // in-flight coalescing all live in primeVenueCurve because a caller that
  // builds several strips for one venue in one request ran this identical read
  // once per strip: GET /api/venue-dashboard/intelligence builds seven of them
  // for the same place id, so six of its seven reads could only rewrite what
  // the first had already written. The block above primeVenueCurve argues why
  // the remembered rows are replayed rather than the read merely skipped.
  //
  // WRAPPED, because this is an optimisation and an optimisation may never be
  // the reason a strip fails — the same rule the event prefetch is written
  // under. A throw here seeds nothing and the loop behaves exactly as it did.
  //
  // THE GUARD IS INSIDE THE try, INCLUDING THE options.userId READ, and that
  // is not tidiness. __tests__/eventUnknownVsZero.js makes options.userId a
  // THROWING GETTER for precisely this reason, and it caught this block with
  // the read one line above the try: the exception escaped the per-hour
  // try/catch below and took the entire forecast with it. Reading an option
  // is the cheapest-looking line here and it is the one that throws.
  const primeCurve = async () => {
    try {
      const basePlaceId = venue.place_id || venue.placeId || venue.google_place_id || null;
      await primeVenueCurve(basePlaceId, options && options.userId);
      // predictBusyness's own key, which (unlike the prime's) never reads
      // venue.placeId: a venue known only by that has no baseline query to save.
      fillUnmeasuredStripSlots(venue.place_id || venue.google_place_id || null, slots);
    } catch { /* prime nothing; the loop queries per hour, as before */ }
  };

  // THE THREE READS GO OUT TOGETHER. None of them looks at another's answer,
  // and they used to queue: the card waited for the weather, then for
  // Ticketmaster, then for Postgres, before its first hour was scored. All
  // three are still in hand before the loop starts, as it needs them to be.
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
        // No baseline behind a rule-engine hour, and saying so explicitly is
        // what keeps `baselineScore` a field every entry has rather than one a
        // consumer has to test for existence.
        baselineScore: null,
        // predictBusyness threw, so this number came straight out of the crowd
        // engine and no event listing fed it. Same reason string the !useML
        // exit uses: nothing was attempted for this hour.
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

// ---------------------------------------------------------------------------
// ONE RESPONSE, ONE ANSWER TO "DOES THIS VENUE HAVE A CURVE".
//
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
//
// THE STRIP CAN SAY BOTH ON ITS OWN. Its whole-curve read comes before its
// first hour and its hours are scored one after another, so rows the
// collector writes between two hours leave the hours before them on the
// table and the hours after them on the venue's own curve, in one array. An
// hour the table answered stood on its slot's cached miss, which getBaseline
// keeps for a day (BASELINE_CACHE_TTL), so scored again as it stands it would
// answer from that miss and never read the rows.
//
// So once both halves are in, if the strip scored an hour from the venue's
// own curve or any read since has seen its rows (curveSeen):
//   * every hour of the strip the table answered is scored again with what
//     the strip scored it with (stripScoring), after its slot's cached miss
//     is dropped (forgetBaselineMiss), and written back into THE SAME ARRAY
//     at the same index. That array is what each caller publishes: all five
//     read it (a slice, a map, a peak) after this returns, so no caller takes
//     a second strip from here;
//   * then a headline that came back as the table is scored again, and so is
//     a headline whose own hour was one of those hours, whatever it came back
//     as, so the dial and the bar for one hour read one slot. The hours go
//     first, so the headline reads what they just read.
// The second answers are the venue's own curve where it has a row at that
// hour and, where its curve is zero, the rule engine (or the model at
// baseline 0 while CROWD_ZERO_CURVE_MODEL serves), which is what the rest of
// the strip shows. Each hour scored again costs the one slot read its dropped
// miss stood in for, charged like any slot lookup; the headline reads only
// what the hours and the two calls in front of it just read. Every replaced
// answer takes back everything it added to the coverage counters
// (uncountAnswer: its method, its curve_offset answer and its nowcast lag
// bucket, read off the answer itself), so each venue-hour is still counted
// once on every counter predictionCoverage reports.
//
// A headline and a strip with nothing on the table come back as they went in,
// with nothing read, and that is every response while CROWD_NO_CURVE_FALLBACK
// is off, since nothing else is ever tagged NO_CURVE_FALLBACK_METHOD. An
// answer this cannot score again is kept: the step exists to make two answers
// agree, never to cost the response its first one.
async function agreeWithStrip(headline, strip, venue, weather, timestamp, options = {}) {
  const onTable = (answer) => Boolean(answer) && answer.predictionMethod === NO_CURVE_FALLBACK_METHOD;
  const tableHours = Array.isArray(strip) && strip.some(onTable);
  if (!onTable(headline) && !tableHours) return headline;
  try {
    const placeId = (venue && (venue.place_id || venue.placeId || venue.google_place_id)) || null;
    // An 'ml' hour stood on a stored baseline: the table is only served beside
    // the starling artifact, a delta model, and a delta model answers no hour
    // without one.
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

// Every hour of `strip` the category table answered, scored again in place
// with what the strip scored it with (stripScoring), each after its slot's
// cached miss is dropped. Returns the slots it scored again, keyed the way
// getBaseline keys them. A strip predictHourlyForecast did not return, or one
// whose length no longer matches what was recorded for it, is left as it is,
// and so is an hour whose second scoring throws.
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
  // The headline beside a strip, and the strip's own hours, made to agree
  // about whether the venue has a curve. It rewrites the strip's table hours
  // inside the array it is handed, so every route that publishes the two
  // together calls it once both are in and reads the strip after it; see the
  // block above it.
  agreeWithStrip,
  // A venue's rows counted outside this file (services/venueCorpus.js): the
  // same yes any read of them gives the no-curve fallback (noteCurvePresence).
  // Keeps nothing while CROWD_NO_CURVE_FALLBACK is off.
  // Also drops a remembered EMPTY whole-curve read, which these rows
  // contradict, whether or not the no-curve fallback is on.
  noteCurveRowsSeen: (placeId) => { forgetContradictedCurve(placeId, null); noteCurvePresence(placeId, true, Date.now()); },
  // The third Ticketmaster ledger's reader. routes/admin.js's cost panel had
  // meters for the other two and none for this one, so both the observed count
  // and the worst-case ceiling it published were short by a whole ledger.
  eventBudgetStatus,
  // What share of predictions the trained model actually produced. Same shape
  // and same contract as eventBudgetStatus: a non-consuming read for
  // routes/admin.js, never a gate. See the note above predictionCoverage.
  predictionCoverage,
  // The measured headline for the serving configuration, or null when the
  // switches it was measured on are not both on. Read by routes/ai.js so
  // Birdie can answer "how accurate is it" with a figure that describes the
  // numbers it is actually handing out.
  servedAccuracyHeadline,
  // Whether CROWD_NO_CURVE_FALLBACK can serve the category table's typical
  // level, read by routes/ai.js so Birdie is told what that number is only
  // while one can reach it.
  noCurveFallbackEnabled,
  // Whether a live reading reached a served number, whatever is switched on:
  // routes/ai.js gives Birdie's first hour the headline's answer with it, the
  // same answer predictHourlyForecast gives every other hour.
  liveReadingsReached,
  estimateCapacity,
  estimateWait,
  findBestTime,
  findPeakTime,
  findQuieterAlternatives,
  buildCalibrationAdjustment,
  storeGoogleBaselines,
  // Part of the serving API, not an internal: a caller that has already read a
  // venue's whole weekly curve hands it here and the per-hour loop that follows
  // costs no queries. services/advisorFacts.js fetchBaselineCurve is the caller
  // it was written for; see the header above primeBaselineCache.
  primeBaselineCache,
  // The venue's weekly curve as the strips read it (see venueCurveRows).
  venueCurveRows,
  // How busy the venue usually is on one weekday's night, from its own curve
  // or, for a venue with none, the category table: routes/ai.js answers a
  // question about a later day with it (usualDayCurve).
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
    // __tests__/venueCategoryMapping.test.js. Exported because the test's whole
    // job is to pin that this function can reach every category the shipped
    // artifact was trained on -- a property no other test could observe, and
    // one that was silently false for nightclub, entertainment and park until
    // 2026-08-19.
    guessCategory,
    buildFeatureMap,
    buildFeatureVector,
    orderFeatureVector,
    missingFeatureNames,
    // The two-head path, for __tests__/mlTwoHeadReconstruction.test.js: the
    // reconstruction, the per-head feature check, and the loaded state (null
    // under the shipped delta artifact, which is what makes the path
    // unreachable rather than merely unused).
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
    // The venue-clock pieces, for __tests__/venueDaylightSaving.test.js: which
    // wall-clock hours a strip shows and the instant each stands for, and the
    // instant a single timestamp's event window is read at.
    forecastSlots,
    venueInstant,
    venueTimeZone,
    // The coordinate read, for __tests__/crowdPublishedParity.test.js: a 0 is
    // a coordinate and only a missing or non-finite value is not.
    venueCoordinate,
    reconstructScore,
    // The unarmed dispersion quantile map (CROWD_QMAP_ENABLED). Exported so
    // __tests__/dispersionReconstruction.test.js can pin the table's shape,
    // its monotonicity and the composition order against reconstructScore
    // without the flag ever being on in a test run.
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
    // The event budget, for __tests__/crowdBatchAmplification.test.js. The two
    // ceilings are exported so a test can pin the inequalities the comment
    // above allowEventFetch declares load-bearing, rather than re-stating the
    // numbers and drifting from them.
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
    // The neighbour cache, for __tests__/neighborCacheBucketing.test.js. The
    // whole point of the round-3 fix is that this cache is keyed on the
    // BUCKETED COORDINATES alone, so a test has to be able to count the range
    // scans two different place ids at the same bucket produce.
    getNeighborActivity,
    getSelfBaselines,
    // The round-5 sweep's finding: the three place-keyed Postgres caches, for
    // __tests__/venueLookupBudget.test.js. Exported rather than restated in the
    // test so the numbers cannot drift from the comment that argues for them.
    getBaseline,
    // The blend both baseline paths share, for __tests__/baselinePrime.test.js:
    // the query path and the whole-curve prime must agree slot for slot.
    blendBaselineRows,
    baselineNeighborSlots,
    baselineCacheEntry: (placeId, day, hour) => baselineCache.get(`${placeId}_${day}_${hour}`),
    // Baseline freshness, for __tests__/baselineFreshness.test.js.
    baselineProvenanceFor,
    // Which of the three zeros getBaseline just returned, for
    // __tests__/baselineFreshness.test.js. The tag predictBusyness publishes is
    // derived from this, and a coverage panel that reads `no_baseline` as
    // "go collect more venues" needs the other two to be distinguishable.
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
      // The whole-curve memo belongs in this reset for the same reason the
      // per-slot cache does: a test that counts curve reads would otherwise
      // see the previous case's remembered rows and count one too few.
      curveCache.clear();
      curveInflight.clear();
      curveInflightState.clear();
      // And the no-curve fallback's presence answers, charged to the same
      // budget, for the same reason.
      curvePresenceCache.clear();
      venueLookupBudget.reset();
    },
    // The no-curve fallback (CROWD_NO_CURVE_FALLBACK): how the switch is read,
    // its gates and the figure it publishes, for
    // __tests__/noCurveFallback.test.js.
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
    // __tests__/neighborCacheBucketing.test.js. Exported rather than restated
    // in the test so the numbers cannot drift from the comment that argues for
    // them.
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
    // The serve-time constants scripts/ml/train/bandEval.js replays, exported
    // so the offline evaluation reads the numbers production uses instead of
    // restating them (a restated copy is how the gate and the card drift
    // apart). Read-only: nothing here changes what predictBusyness does.
    qmapEnabled,
    NEIGHBOR_BOX_DEG,
    HARVESTED_STATUS,
    DEVIATION_WEIGHT,
    DEVIATION_MIN_READINGS,
    DEVIATION_CLAMP,
    DEVIATION_MAX_AGE_MS,
    // The two switches (CROWD_SERVE_MODE, CROWD_NOWCAST_ENABLED): how they are
    // read, their fitted constants, and the arithmetic predictBusyness runs,
    // exported so bandEval.js replays these functions rather than a copy of
    // them, and so __tests__/mlServeModes.test.js can pin each piece.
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
