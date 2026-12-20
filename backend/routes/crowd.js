const express = require('express');
const { param, body, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const { getWeather } = require('../services/weatherService');
const crowdEngine = require('../services/crowdEngine');
// The venue's own live 0-100 reading (migration 031).
const ownerReports = require('../services/ownerReports');
const gameNights = require('../services/gameNights');
const mlPredictor = require('../services/mlPredictor');
const { upstreamSignal } = require('../utils/upstream');
// Outage detection. This route has its OWN Text Search for alternatives,
// separate from routes/venueSearch.js, so it needs its own recording.
const { recordPlacesResult } = require('../utils/placesHealth');
const { isPlaceIdShaped } = require('../utils/places');
const { mentionsOver21 } = require('../utils/over21');
// ONE raw Place Details response per venue, shared with routes/venueSearch.js.
const { willCostUpstreamCall, fetchPlaceDetails, isGonePlace } = require('../services/placeDetailsCache');

// A 502 is retried by the client and can never succeed for an id Google has
// retired, and each retry was a paid call recorded as a Places failure.
const VENUE_GONE = 'This venue is no longer listed on Google.';
// Google's `timeZone` off a Places payload, and the same check for a zone a
// client forwards in a batch body. See utils/venueZone.js.
const { placeTimeZone, validTimeZone } = require('../utils/venueZone');
// When the hour's live readings are in, for the card cache below.
const { readingsExpiry } = require('../utils/liveReadingsClock');

// Use ML predictor when available, fall back to rule engine
const {
  estimateCapacity,
  estimateWait,
  findPeakTime,
  buildCalibrationAdjustment,
  // Reaching for the bare band again would quietly re-assert an unobserved number as a
  // measurement.
} = mlPredictor;
const pool = require('../config/database');
const { getPremiumState, paywallEnabled, EntitlementUnavailableError } = require('../services/entitlements');
const { FREE_MONTHLY_FORECASTS, getUsedThisMonth, recordView, hasViewed } = require('../services/forecastUsage');

const router = express.Router();

//   gateForecast()    — the FIELDS, for THIS route's payload shape. Every
//                       surface names the same three answers differently
//                       (`bestTime` here, `best_time` in routes/publicCrowd.js
//                       and routes/ai.js), so the stripping cannot be shared;
//                       what is shared is the rule that all three go.
//
// routes/crowd.js was the ONLY metered door. routes/publicCrowd.js
// (unauthenticated) and routes/ai.js (Birdie) both served the same best time,
// peak and hourly curve with no gate at all, so the moment PAYWALL_ENABLED went
// true the meter would have been decorative: a locked user asks Birdie, or the
// public demo, and gets the thing they just hit a wall for. Both now apply this
// same policy to their own shapes. See __tests__/forecastGateParity.test.js.

// Frozen: it is handed out by reference to every caller, including
// routes/ai.js, and a shared policy object that one route can mutate is a
// paywall one route can turn off for the process.
const UNMETERED_ACCESS = Object.freeze({ locked: false, remaining: null, limit: null });

// `premium` lets a caller that has ALREADY resolved the tier pass it in rather
// than pay for a second `SELECT is_premium` on the same request. It means
// "not metered", which is also true of an account in its first week
// (services/entitlements.js NEW_ACCOUNT_GRACE_DAYS), so a caller that folds
// that in (routes/ai.js does) passes the same answer this function would
// reach on its own.
async function forecastAccess(userId, { count, premium, placeId } = {}) {
  if (!paywallEnabled(userId)) return UNMETERED_ACCESS;
  let pro;
  if (premium != null) {
    pro = premium;
  } else {
    // Branch on `known`, not just the boolean (services/entitlements.js): a
    // lookup that FAILED is not "this user has not paid". Reading it as free
    // tier metered a paying subscriber during a database blip and then showed
    // them the lock for the plan they already bought. A THROW rather than a
    // policy field, deliberately: the policy object's key set is pinned to
    // exactly {locked, remaining, limit} (it is spread toward clients in
    // gateForecast), and an "unavailable" flag a caller forgets to check
    // degrades straight back into the bug this exists to fix. The throw lands
    // before the meter is read or spent, so an unknown state never charges a
    // view; routes answer it as a retryable 503.
    const state = await getPremiumState(userId);
    if (!state.known) throw new EntitlementUnavailableError(state.reason);
    // The first week is metered like Pro. Metering only: nothing here grants
    // a Pro feature, and the grace comes from the same row as is_premium.
    pro = state.premium || state.inGrace === true;
  }
  if (pro) return UNMETERED_ACCESS;
  const usedBefore = getUsedThisMonth(userId);
  // A venue this account already opened this month stays open, even once
  // the allowance is spent, and costs nothing to look at again.
  if (hasViewed(userId, placeId)) {
    return {
      locked: false,
      remaining: Math.max(0, FREE_MONTHLY_FORECASTS - usedBefore),
      limit: FREE_MONTHLY_FORECASTS,
    };
  }
  if (usedBefore >= FREE_MONTHLY_FORECASTS) {
    return { locked: true, remaining: 0, limit: FREE_MONTHLY_FORECASTS };
  }
  const usedNow = count ? recordView(userId, placeId) : usedBefore;
  return {
    locked: false,
    remaining: Math.max(0, FREE_MONTHLY_FORECASTS - usedNow),
    limit: FREE_MONTHLY_FORECASTS,
  };
}

// Every field that carries the best-time answer goes, not just the sentence.
const LOCKED_FORECAST_FIELDS = Object.freeze({
  bestTime: null,
  hourly: Object.freeze([]),
  peak: null,
  bestHour: null,
  bestIndex: null,
  bestIsNow: null,
});

// Venues it already opened stay fully open (forecastAccess, hasViewed).
const LOCKED_CARD_KEEP = Object.freeze([
  'placeId', 'name', 'venueTypes', 'priceLevel', 'isOpen', 'openHour', 'closeHour',
  'hoursToday', 'weather', 'eventAlert', 'gameNight', 'lastUpdated', 'venueClock',
]);
const LOCKED_CROWD_FIELDS = Object.freeze({
  score: null,
  label: null,
  capacity: null,
  waitEstimate: null,
  // Null beside null: no number here to say what it measures.
  confidence: null,
  confidenceMeasurement: null,
  ...LOCKED_FORECAST_FIELDS,
});
function lockedCard(result) {
  const out = {};
  for (const k of LOCKED_CARD_KEEP) {
    if (result && Object.prototype.hasOwnProperty.call(result, k)) out[k] = result[k];
  }
  return { ...out, ...LOCKED_CROWD_FIELDS };
}

// Whether a gated card was locked, which is also whether it showed a number.
function cardLocked(card) {
  return !!(card && card.forecastAccess && card.forecastAccess.locked === true);
}

// Returns a per-request copy so the shared cache stays ungated.
async function gateForecast(result, userId, { count, placeId } = {}) {
  if (!paywallEnabled(userId)) return result;
  const access = await forecastAccess(userId, { count, placeId });
  const forecastAccessField = { locked: access.locked, remaining: access.remaining, limit: access.limit };
  if (!access.locked) return { ...result, forecastAccess: forecastAccessField };
  return { ...lockedCard(result), forecastAccess: forecastAccessField };
}

// WHO MAY SEE A CROWD NUMBER FOR WHICH VENUE on the list surfaces: POST /batch
// (map pins, the heatmap, the vote list and a plan's event-time scores) and
// "less crowded nearby". Neither ever charges a view. One answer per request,
// as a predicate over place ids:
//   * paywall off, Pro, the first week, or a month not yet spent: every venue;
//   * a spent month: only the venues this account opened this month, the same
//     set the card keeps open. Without this the pins and lists went on printing
//     the number the card had just covered, which made covering it pointless,
//     and the batch stayed a free oracle for the whole map;
//   * a tier lookup that FAILED: no venue, for this request only. The card
//     answers that case with a retryable 503; a list cannot, because the map
//     and the vote list call it in the background and a 503 there is an error
//     over the map. So the list comes back whole with its numbers withheld and
//     the next refresh asks again. Failing open instead would hand every spent
//     account the numbers during any database blip, the direction a meter must
//     not fail in.
const SEE_ALL = () => true;
const SEE_NONE = () => false;
async function crowdVisibility(userId) {
  if (!paywallEnabled(userId)) return SEE_ALL;
  const state = await getPremiumState(userId);
  if (!state.known) return SEE_NONE;
  if (state.premium || state.inGrace === true) return SEE_ALL;
  if (getUsedThisMonth(userId) < FREE_MONTHLY_FORECASTS) return SEE_ALL;
  return (placeId) => hasViewed(userId, placeId);
}

// A list row with its number withheld: venue facts only, and `crowdLocked` so a
// client can say why there is no number instead of drawing an empty one.
function lockedListRow(v, clock) {
  return {
    placeId: v.place_id || null,
    name: v.name,
    venueTypes: v.types || [],
    score: null,
    label: null,
    crowdLocked: true,
    ...(clock ? {
      venueClock: {
        hour: clock.hour,
        day: clock.day,
        utcOffsetMinutes: clock.local ? clock.utcOffsetMinutes : null,
        local: clock.local,
      },
    } : {}),
  };
}
// Stamped here, per response, exactly the way routes/publicCrowd.js withAge
// stamps `age_ms` beside `as_of`, and for the same reason: the card object is
// shared cache, so a duration written into it would be wrong by the age of the
// cache entry, and a client's own clock cannot be trusted to compute one.
function withBaselineAge(result) {
  const d = result && result.baselineData;
  if (!d || typeof d.asOf !== 'number') return result;
  return { ...result, baselineData: { ...d, ageMs: Math.max(0, Date.now() - d.asOf) } };
}

// venue_feedback.predicted_score used to be whatever the client claimed we
// predicted — and it is the denominator of every calibration feature
// (services/mlPredictor.js averages `mapped(crowd_level) - predicted_score`).
// The number was in this process's hand every time a card was served, and
// nothing wrote it down. This does. routes/feedback.js reads it back at submit
// time — newest QUALIFYING serve for (user, venue) inside 12 hours — and
// prefers it over the client's claim; the row's `predicted_score_source`
// column says which one won, and `served_prediction_id` names the exact serve
// it came from.
//
// 'batch'               POST /batch. The venues arrive in the request body —
//                       rating, userRatingCount, location and utcOffsetMinutes
//                       all client-assembled, deliberately (see that route's
//                       header). The model scores what it is handed, so the
//                       recorded number is the CALLER's arithmetic wearing the
//                       server's name. Never trusted.
const SERVE_SOURCES = new Set(['detail', 'detail_client_clock', 'batch']);

// A clock field or nothing.
function clockField(v, max) {
  return Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}

// The detail card's serve stamp, read OFF THE CARD rather than off the request.
function detailServeStamp(card) {
  const vc = card && card.venueClock;
  if (!vc || !Number.isInteger(vc.hour) || !Number.isInteger(vc.day)) {
    // A card with no clock on it cannot be a denominator for any hour. NULL
    // source and NULL clock, which the read side refuses on both counts.
    return { source: null, localDay: null, localHour: null };
  }
  return {
    source: vc.local ? 'detail' : 'detail_client_clock',
    localDay: vc.day,
    localHour: vc.hour,
  };
}

function recordServedPredictions(userId, entries) {
  const byPlace = new Map();
  for (const e of entries || []) {
    if (e && isPlaceIdShaped(e.placeId) && Number.isFinite(e.score) && e.score >= 0 && e.score <= 100) {
      byPlace.set(e.placeId, e);
    }
  }
  const rows = [...byPlace.values()];
  if (!Number.isInteger(userId) || rows.length === 0) return;
  pool.query(
    `INSERT INTO served_predictions (user_id, venue_place_id, score, prediction_method, model_version, source, local_day, local_hour, served_at)
     SELECT $1, r.place_id, r.score, r.method, r.model_version, r.source, r.local_day, r.local_hour, NOW()
       FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::int[], $8::int[])
              AS r(place_id, score, method, model_version, source, local_day, local_hour)`,
    [
      userId,
      rows.map((r) => r.placeId),
      rows.map((r) => Math.round(r.score)),
      rows.map((r) => r.method || null),
      rows.map((r) => r.modelVersion || null),
      rows.map((r) => (SERVE_SOURCES.has(r.source) ? r.source : null)),
      rows.map((r) => clockField(r.localDay, 6)),
      rows.map((r) => clockField(r.localHour, 23)),
    ]
  ).catch((err) => console.error('[Crowd] served_predictions write failed:', err.message));
  if (Math.random() < 0.01) {
    pool.query(`DELETE FROM served_predictions WHERE served_at < NOW() - INTERVAL '180 days'`)
      .catch((err) => console.error('[Crowd] served_predictions prune failed:', err.message));
  }
}

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

// The neighbour search ('altsearch:') holds no crowd number and keeps the plain TTL, so
// the boundary costs no paid search.
const crowdCache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

function getCached(key) {
  const entry = crowdCache.get(key);
  if (entry && Date.now() < entry.expiresAt) return entry.data;
  if (entry) crowdCache.delete(key);
  return null;
}

// `madeAt` is when the request started making the answer.
function setCache(key, data, { crowdNumbers = false, madeAt = Date.now() } = {}) {
  const ts = Date.now();
  crowdCache.set(key, {
    data,
    ts,
    expiresAt: crowdNumbers ? readingsExpiry(Math.min(madeAt, ts), CACHE_TTL) : ts + CACHE_TTL,
  });
  if (crowdCache.size > 200) {
    const now = Date.now();
    for (const [k, v] of crowdCache) {
      if (now >= v.expiresAt) crowdCache.delete(k);
    }
    // Fresh-but-oversized: evict oldest so unique-key spam can't grow it
    while (crowdCache.size > 200) crowdCache.delete(crowdCache.keys().next().value);
  }
}

// The four card fields that carry the best-time answer, from one
// crowdEngine.recommendBestTime result.
function bestTimeFields(best, drawnHours) {
  return {
    bestTime: best.text,
    bestHour: best.dayOffset === 0 ? best.hourLabel : null,
    bestIndex: (best.dayOffset === 0 && best.index >= 0 && best.index < drawnHours && best.hourLabel)
      ? best.index
      : null,
    bestIsNow: best.hourLabel == null,
  };
}

// Cached card -> the function that re-derives its best-time fields for another published
// score.
const bestTimeForCard = new WeakMap();

// Paid-call budget shared with venueSearch (these fetches bypassed it)
const { allowPlacesSearch, refundPlacesSearch, placesRetryAfter, PER_USER_HOURLY } = require('../utils/placesBudget');
const { waitPhrase, refusalBody } = require('../utils/retryAfter');

// Both sites below used to answer "Loading venues too fast. Give it a few
// seconds." That sentence described a per-second rate, and no per-second rate
// exists here. allowPlacesSearch charges PER_USER_HOURLY (30) over a ROLLING 60
// minutes and GLOBAL_DAILY (3000) over a FIXED UTC day, so somebody who spent
// their allowance in a burst waits most of an hour. They wait five seconds on
// the strength of that line, get refused again, and conclude the venue card is
// broken rather than rationed.
function placesRefusal(res, userId, cost = 1) {
  const { leg, ms } = placesRetryAfter(userId, cost);
  if (leg === 'global-day') {
    return res.status(429).json(refusalBody(res, ms, `Flock has reached its venue lookup limit for the day. Crowd levels come back ${waitPhrase(ms)}.`));
  }
  // Not a window at all: an unidentifiable caller is refused every time, so
  // there is nothing honest to say about coming back later.
  if (leg === 'identity') return res.status(429).json({ error: 'Sign in again to load crowd levels.' });
  return res.status(429).json(refusalBody(res, ms, `Flock loads up to ${PER_USER_HOURLY} venues an hour, and this hour is used up. You can load more ${waitPhrase(ms)}.`));
}


// `confidence` is a single integer, and it is two entirely different quantities
// depending on which branch of services/mlPredictor.js produced it:
//
// REBUILT FIELD BY FIELD RATHER THAN SPREAD, the same rule gateForecast above
// follows for the policy object and for the same reason: what mlPredictor
// attaches is an internal object and this is a client contract. A field added
// to the predictor's block therefore does NOT reach clients until it is added
// here on purpose — which is the intended direction, since the cost of a field
// arriving by accident is a claim nobody decided to make.
const UNMEASURED_CONFIDENCE = Object.freeze({
  status: 'unmeasured',
  means: 'input_completeness',
  metric: 'venue_metadata_completeness',
  population: null,
  populationRows: null,
  measuredPercent: null,
  weatherPenalty: 0,
});

function confidenceMeasurementFor(prediction, publishedPercent, userReportBoost) {
  // Read the TYPE, never coerce.
  const boost = (typeof userReportBoost === 'number' && Number.isFinite(userReportBoost))
    ? userReportBoost : 0;
  const published = (typeof publishedPercent === 'number' && Number.isFinite(publishedPercent))
    ? publishedPercent : null;

  const m = prediction && prediction.confidenceMeasurement;
  const isMeasured = !!m && typeof m === 'object' && !Array.isArray(m)
    && m.status === 'measured'
    && m.means === 'measured_accuracy'
    && typeof m.measuredPercent === 'number' && Number.isFinite(m.measuredPercent);

  if (!isMeasured) {
    return { ...UNMEASURED_CONFIDENCE, userReportBoost: boost, publishedPercent: published };
  }
  // Read the type, do not coerce.
  const rows = m.populationRows;
  const penalty = m.weatherPenalty;
  return {
    status: 'measured',
    means: 'measured_accuracy',
    metric: typeof m.metric === 'string' ? m.metric : null,
    population: typeof m.population === 'string' ? m.population : null,
    populationRows: (typeof rows === 'number' && Number.isFinite(rows)) ? rows : null,
    measuredPercent: m.measuredPercent,
    weatherPenalty: (typeof penalty === 'number' && Number.isFinite(penalty)) ? penalty : 0,
    userReportBoost: boost,
    publishedPercent: published,
  };
}

// Midnight is also a different weekday, so the window is (day, hour) PAIRS on
// the 168-hour week rather than a range of hours: the neighbour of Friday 23:00
// is Saturday 00:00, not Friday 00:00. Same shape as the neighbour smoothing in
// services/mlPredictor.js getBaseline.
function feedbackWindow(day, hour) {
  const d = (((Math.trunc(day) % 7) + 7) % 7);
  const h = (((Math.trunc(hour) % 24) + 24) % 24);
  const slot = d * 24 + h;
  return [(slot + 167) % 168, slot, (slot + 1) % 168].map((s) => [Math.floor(s / 24), s % 24]);
}

function priceLevelToNum(priceLevel) {
  const map = {
    'PRICE_LEVEL_FREE': 0,
    'PRICE_LEVEL_INEXPENSIVE': 1,
    'PRICE_LEVEL_MODERATE': 2,
    'PRICE_LEVEL_EXPENSIVE': 3,
    'PRICE_LEVEL_VERY_EXPENSIVE': 4,
  };
  return map[priceLevel] ?? null;
}

// It used to make its own paid Enterprise Place Details request, with a mask
// that was a STRICT SUBSET of the one routes/venueSearch.js /details was asking
// for — for the same place id, in the same tick, because App.js openVenueDetail
// fires getVenueDetails and getCrowdPrediction together in one
// Promise.allSettled. Two calls, one payload, two caches that could not see each
// other, two charges on utils/placesBudget.js. The payload now has ONE owner,
// services/placeDetailsCache.js, and this function shapes the crowd card's view
// of it. The mask that reaches Google is a superset of the one this file used to
// send, so every field read below is still fetched.
//
// `rating`, `user_ratings_total` and `price_level` below are the three trained
// columns services/mlPredictor.js buildFeatureMap turns into `rating`,
// `price_level`, `review_count` and `log_review_count`, and they are read off
// the same Google fields, through the same priceLevelToNum, as before.
async function fetchVenueFromGoogle(placeId, clientDay) {
  if (!API_KEY) return null;

  const out = await fetchPlaceDetails(placeId);
  if (!out.ok) return null;
  const p = out.place;

  // The per-day map is what the engine reads now; the scalars below stay for clients
  // still reading a single window.
  const periods = p.currentOpeningHours?.periods;
  // The venue's OWN weekday decides "today's hours", not the viewer's.
  const timeZone = placeTimeZone(p);
  const venueDay = crowdEngine.venueLocalNow(p.utcOffsetMinutes, undefined, timeZone)?.day;
  const today = venueDay != null ? venueDay : (clientDay != null ? clientDay : new Date().getDay()); // 0=Sun
  // The map, today's windows and the scalars, from the one construction
  // routes/ai.js also reads, so Birdie and this card agree about when a venue
  // is open.
  const { hoursByDay, hoursToday, openHour, closeHour, closeMinute } = crowdEngine.venueHoursForDay(periods, today);

  return {
    hoursByDay,
    hoursToday,
    closeMinute,
    place_id: p.id,
    name: p.displayName?.text || '',
    formatted_address: p.formattedAddress || '',
    rating: p.rating || null,
    user_ratings_total: p.userRatingCount || 0,
    price_level: priceLevelToNum(p.priceLevel),
    types: p.types || [],
    location: p.location || null,
    isOpen: p.currentOpeningHours?.openNow ?? null,
    openHour,
    closeHour,
    // Google omits it for some places, so it stays nullable and callers fall back to the
    // caller's clock.
    utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
    // The venue's IANA zone (placeDetailsCache asks for it; Pro, a free rider on this
    // Enterprise mask).
    timeZone,
  };
}

// All routes require auth
router.use(authenticate);

// SHAPED, not merely bounded — the last consumer in the repo to adopt the rule
// routes/checkin.js, flocks.js, feedback.js, venueProfile.js, venueDashboard.js
// and sockets/handlers.js all already enforce. Length alone was never the point:
//   * MONEY. Both routes below spend a PAID Google Place Details call (and
//     /alternatives spends two) on whatever string arrives. An id that cannot be
//     a Google place id is an invoice line that can only ever return a 404, and
//     rotating them is how you spend somebody's whole hourly budget on nothing.
//   * ML DATA. The same unvalidated string is the key
//     services/mlPredictor.js storeGoogleBaselines writes ml_venue_baselines
//     rows under, and the key its baseline/feedback caches are keyed by, so junk
//     ids become junk rows in the corpus the crowd model retrains from.
const placeIdParam = param('placeId').trim()
  .isLength({ min: 1, max: 200 }).withMessage('placeId is required')
  .bail()
  .custom((v) => isPlaceIdShaped(v)).withMessage('placeId is not a valid place id');

// GET /api/crowd/:placeId — Full crowd prediction for one venue
router.get('/:placeId',
  placeIdParam,
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const placeId = req.params.placeId;

      // Use client's local time if provided, else fall back to server time.
      const now = new Date();
      let localHour = req.query.localHour != null ? parseInt(req.query.localHour, 10) : now.getHours();
      let localDay = req.query.localDay != null ? parseInt(req.query.localDay, 10) : now.getDay();
      if (!Number.isInteger(localHour) || localHour < 0 || localHour > 23) localHour = now.getHours();
      if (!Number.isInteger(localDay) || localDay < 0 || localDay > 6) localDay = now.getDay();

      // The Places budget does not stop it, because a warm details cache means no
      // upstream call is charged.
      const serverHour = now.getHours();
      const serverDay = now.getDay();
      const cacheKey = `full:${placeId}:${serverHour}:${serverDay}`;
      const cached = getCached(cacheKey);
      if (cached) {
        const published = ownerReports.applyOwnerReport(
          cached, (await ownerReports.getLiveOwnerReports([placeId]))[placeId],
          // The best-time words follow the number the override publishes,
          // on a cache hit exactly as on a fresh card (bestTimeForCard).
          { bestTimeFor: bestTimeForCard.get(cached) }
        );
        const gated = withBaselineAge(await gateForecast(published, req.user.id, { count: true, placeId }));
        // A locked card showed no number, so there is no serve to record.
        if (!cardLocked(gated)) recordServedPredictions(req.user.id, [{
          placeId,
          score: published.score,
          // What actually stood behind the published number, because this row is what
          // feedback.js verifies client claims against.
          method: published.confidenceBasis === 'owner_report' ? 'owner_report' : cached.predictionMethod,
          modelVersion: cached.modelVersion,
          // The clock the CACHED card was scored on, not the one in this
          // request's query string — see detailServeStamp.
          ...detailServeStamp(cached),
        }]);
        return res.json(gated);
      }

      // CHARGED ONLY FOR A CALL THAT WILL ACTUALLY BE MADE. The Places payload is
      // now shared with routes/venueSearch.js /details, which the client fires at
      // the same moment as this route, so one of the two leads the Google call and
      // the other rides it for free. Charging both would be charging for a call
      // nobody made, which utils/placesBudget.js says masks the real burn rate.
      if (willCostUpstreamCall(placeId) && !allowPlacesSearch(req.user.id)) {
        return placesRefusal(res, req.user.id);
      }

      // Fetch venue from Google Places
      const venue = await fetchVenueFromGoogle(placeId, localDay);
      if (!venue) {
        if (isGonePlace(placeId)) return res.status(404).json({ error: VENUE_GONE });
        return res.status(502).json({ error: 'Failed to fetch venue data from Google Places' });
      }

      // Get weather (may return null)
      const lat = venue.location?.latitude;
      const lon = venue.location?.longitude;
      // The coordinates come from a caller-chosen place id, which is exactly the
      // enumeration shape that file's header says must pass an id.
      const weather = (Number.isFinite(lat) && Number.isFinite(lon))
        ? await getWeather(lat, lon, { userId: req.user.id })
        : null;

      // The venue's, not the phone's.
      const venueClock = crowdEngine.venueLocalNow(venue.utcOffsetMinutes, now, venue.timeZone);
      if (venueClock) {
        localHour = venueClock.hour;
        localDay = venueClock.day;
      }

      // Build a timestamp with the venue's local hour/day for accurate scoring
      const clientTime = new Date(now);
      // Adjust to match client's day of week and hour.
      clientTime.setDate(clientTime.getDate() + crowdEngine.weekdayOffset(clientTime.getDay(), localDay));
      clientTime.setHours(localHour, 0, 0, 0);

      // predictBusyness buys the current hour's events, and the strip's
      // prefetchEventRange buys the rest in one wide call, skipping only slots
      // whose cached answer is still good, so it was never going to ride on the
      // card's single-slot lookup whichever order the two ran in. Inside
      // services/mlPredictor.js the pieces that could collide are written for
      // concurrency already: init() hands every caller the same load promise,
      // getNearbyEvents coalesces in-flight misses per cache key, and
      // weatherService coalesces its own fetches. What genuinely changes is
      // which of the two buys the current hour when the event budget has one
      // unit left, and both sides answer a refusal as "not observed" rather
      // than as an empty street, so neither ordering publishes a wrong number.
      //
      // Promise.all attaches a handler to BOTH promises, so a throw on one side
      // cannot escape as an unhandled rejection while the other is still in
      // flight; it lands in this route's own catch as the same 500 it did
      // before. routes/venueDashboard.js scoreOne already runs this exact pair
      // under one Promise.all, and the batch route below already scores many
      // venues concurrently. This route was the straggler.
      const ownerCapacityRead = ownerReports.getOwnerCapacity(placeId);
      const [scored, fullDay] = await Promise.all([
        mlPredictor.predictBusyness(venue, weather, clientTime, { userId: req.user.id }),
        mlPredictor.predictHourlyForecast(venue, weather, localHour, 24, clientTime, { userId: req.user.id }),
      ]);
      const crowdResult = await mlPredictor.agreeWithStrip(scored, fullDay, venue, weather, clientTime, { userId: req.user.id });
      const hourly = fullDay.slice(0, 12);
      // Each bar's hour and day, for the per-bar open flags below.
      const barClock = crowdEngine.stripClock(hourly, localHour);
      // Peak comes off the same 12 hours the forecast meter draws, so it names
      // a rush the user can see rather than tomorrow evening.
      const peakResult = findPeakTime(hourly, venue, { startDay: localDay });

      // Query user feedback for calibration (non-blocking — fallback to raw score on failure)
      let calibration = { adjustedScore: crowdResult.score, feedbackUsed: false, reportCount: 0 };
      // The blend alone cannot answer that — it is 28 days wide.
      let feedbackRows = [];
      try {
        const fbResult = await pool.query(
          // user_id and created_at are in the projection now so the dedupe and the
          // recency window act on real values.
          `SELECT crowd_level, predicted_score, user_id, created_at FROM (
             SELECT DISTINCT ON (user_id) crowd_level, predicted_score, user_id, created_at
               FROM venue_feedback
              WHERE venue_place_id = $1
                AND (day_of_week, hour) IN (($2::int, $3::int), ($4::int, $5::int), ($6::int, $7::int))
                AND verified = true -- only presence-verified reports: Sybil accounts could steer public predictions (REVIEW-ROUND5)
                AND created_at > NOW() - INTERVAL '28 days'
              ORDER BY user_id, created_at DESC
           ) newest_per_reporter
           ORDER BY created_at DESC LIMIT 50`,
          [placeId, ...feedbackWindow(localDay, localHour).flat()]
        );
        feedbackRows = fbResult.rows;
        calibration = buildCalibrationAdjustment(fbResult.rows, crowdResult.score);
      } catch (fbErr) {
        console.error('[Crowd] Feedback query failed, using raw score:', fbErr.message);
      }

      const finalScore = calibration.adjustedScore;
      // The override calls it again with the number it publishes, and bestTimeForCard
      // keeps it beside the cached card for a cache hit.
      const bestTimeAt = (score) => bestTimeFields(
        crowdEngine.recommendBestTime(fullDay, venue, peakResult.startIdx, peakResult.endIdx, venue.isOpen, {
          currentHour: localHour,
          // without the day, a venue closed on Mondays was told to come
          // at 7 PM tonight, and split-service hours read as closed all evening.
          currentDay: localDay,
          currentScore: score,
        }),
        hourly.length
      );
      const best = bestTimeAt(finalScore);
      // The override in services/ownerReports.js keeps it.
      const capacity = estimateCapacity(venue, finalScore, await ownerCapacityRead);
      const waitEstimateTyped = estimateWait(finalScore, venue.types, venue.price_level);

      const dataSources = [...crowdResult.dataSourcesUsed];
      if (calibration.feedbackUsed) dataSources.push('user_feedback');

      const feedbackConfidenceBoost = calibration.feedbackUsed
        ? Math.min(15, calibration.reportCount * 3)
        : 0;

      // services/mlPredictor.js finds no ml_venue_baselines row, refuses the
      // delta model, and crowdEngine's hand-written category curve answers as
      // 'rule_engine_no_baseline'. The route then dropped `predictionMethod` on
      // the floor and published the fallback's confidence — a ladder that
      // measures how much METADATA Google gave us, reaching 76 for a venue
      // nobody has ever counted heads in.
      const support = crowdEngine.describePredictionSupport(
        crowdResult.predictionMethod,
        calibration.feedbackUsed ? calibration.reportCount : 0
      );

      // Computed once and published twice: as `confidence` and, inside the measurement
      // block, as `publishedPercent`.
      const cardConfidence = crowdEngine.publishedConfidence(crowdResult.confidence, support, feedbackConfidenceBoost);
      // An owner reading, applied at send time, drops it in applyOwnerReport.
      const numberSource = crowdEngine.describePublishedArithmetic(crowdResult, {
        reportsBlended: calibration.feedbackUsed === true,
      });

      // Game-night FACT for the card, never a crowd claim: the 2026-08-30
      // ablation measured no lift the model could stand behind, so this
      // ships as a schedule fact and nothing else (see services/gameNights.js).
      const gameNight = await gameNights.gameNightFor(lat, lon, now);

      const result = {
        placeId,
        name: venue.name,
        score: finalScore,
        label: crowdEngine.publishedLabel(finalScore, support),
        rawEngineScore: crowdResult.score,
        confidence: cardConfidence,
        // `predictionMethod` is what services/mlPredictor.js decided; `basis`
        // and `supported` are what that entitles this card to claim.
        predictionMethod: crowdResult.predictionMethod || null,
        ...(numberSource ? { numberSource } : {}),
        confidenceBasis: support.basis,
        // What the `confidence` number above actually measures.
        confidenceMeans: support.confidenceMeans,
        // The same question asked of the NUMBER instead of the card, and the two answers
        // can differ.
        confidenceMeasurement: confidenceMeasurementFor(crowdResult, cardConfidence, feedbackConfidenceBoost),
        supported: support.supported,
        capacity,
        bestTime: best.bestTime,
        peak: peakResult.text,
        waitEstimate: waitEstimateTyped,
        venueTypes: venue.types || [],
        priceLevel: venue.price_level ?? null,
        isOpen: venue.isOpen,
        openHour: venue.openHour,
        closeHour: venue.closeHour,
        // This is today's real window list, and each hour below carries the server's own
        // open/closed answer so no client has to guess.
        hoursToday: venue.hoursToday || [],
        hourly: hourly.map((h, i) => {
          const at = barClock[i];
          // The bars keep the model's level, which is the number the card's headline is.
          const { baselineScore, ...bar } = h;
          return {
            ...bar,
            // Google's openNow wins for the "Now" bar: posted hours and reality disagree
            // often enough that the bar under a "Closed" header must not be drawn as a
            // live crowd.
            open: (i === 0 && venue.isOpen != null)
              ? venue.isOpen
              : crowdEngine.isOpenAt(venue, at.hour, localDay + at.dayOffset),
          };
        }),
        // Which hourly entry the best-time sentence names (see bestTimeFields).
        bestHour: best.bestHour,
        bestIndex: best.bestIndex,
        bestIsNow: best.bestIsNow,
        factors: crowdResult.factors,
        calibration: {
          feedbackUsed: calibration.feedbackUsed,
          reportCount: calibration.reportCount,
          predictionDrift: calibration.predictionDrift || 0,
        },
        dataSourcesUsed: dataSources,
        modelVersion: crowdResult.modelVersion || null,
        // Forwarded verbatim from mlPredictor, minus the age, which withBaselineAge adds
        // at send time (see the note above it).
        baselineData: crowdResult.baselineData || null,
        weather: weather ? { temp: weather.temp, conditions: weather.conditions } : null,
        // services/mlPredictor.js estimateTmAttendance returns a Ticketmaster
        // capacity when the payload happens to carry one, and otherwise a
        // number picked by looking for "arena" / "stadium" / "garden" / "field"
        // / "theatre" in the venue's NAME: 25000, 20000, 5000, 3000, 1500,
        // 1000, or a 500 default. Those are fine as MODEL FEATURES, which is
        // what they were built for, and they are trained against — a systematic
        // guess feeding a fitted weight is a legitimate feature. They are not a
        // headcount, and "20,000 people expected" on a card is a number a user
        // would read as one. This project has a hard rule against showing
        // people figures that are not real.
        eventAlert: crowdResult.eventAlert
          ? {
            hasEvent: crowdResult.eventAlert.hasEvent,
            eventName: mentionsOver21(crowdResult.eventAlert.eventName) ? null : crowdResult.eventAlert.eventName,
            distance: crowdResult.eventAlert.distance,
          }
          : null,
        // A schedule fact from services/gameNights.js, market-gated the same
        // 60km the training features used. Facts only; the ablation is why.
        gameNight: gameNight || null,
        lastUpdated: now.toISOString(),
        // The offset is the one that produced hour and day: the zone's offset right now
        // when the venue has a zone, Google's otherwise.
        venueClock: {
          hour: localHour,
          day: localDay,
          utcOffsetMinutes: venueClock ? venueClock.utcOffsetMinutes : null,
          local: !!venueClock,
        },
      };

      setCache(cacheKey, result, { crowdNumbers: true, madeAt: now.getTime() });
      bestTimeForCard.set(result, bestTimeAt);
      const published = ownerReports.applyOwnerReport(
        result, (await ownerReports.getLiveOwnerReports([placeId]))[placeId],
        { feedbackRows, bestTimeFor: bestTimeAt }
      );
      const gated = withBaselineAge(await gateForecast(published, req.user.id, { count: true, placeId }));
      // A locked card carries none (lockedCard), so recording its score would claim a
      // serve that never reached the screen.
      if (!cardLocked(gated)) recordServedPredictions(req.user.id, [{
        placeId,
        score: published.score,
        method: published.confidenceBasis === 'owner_report' ? 'owner_report' : result.predictionMethod,
        modelVersion: result.modelVersion,
        ...detailServeStamp(result),
      }]);
      res.json(gated);
    } catch (err) {
      // The gate could not find out who is looking (forecastAccess threw: paywall on,
      // entitlement lookup failed).
      if (err?.entitlementUnavailable) {
        return res.status(503).json({
          error: 'Could not check your plan just now. Nothing was counted. Try again in a moment.',
          code: 'ENTITLEMENT_UNAVAILABLE',
          retryable: true,
        });
      }
      console.error('[Crowd] Prediction error:', err);
      res.status(500).json({ error: 'Failed to generate crowd prediction' });
    }
  }
);

// POST /api/crowd/batch — Batch predictions (uses frontend venue data)
router.post('/batch',
  body('venues').isArray({ min: 1, max: 20 }).withMessage('venues must be an array (1-20 items)'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { venues: rawVenues } = req.body;
      // Anything that is not a real clock reading is treated as "not supplied".
      let localHour = req.body.localHour != null ? parseInt(req.body.localHour, 10) : null;
      let localDay = req.body.localDay != null ? parseInt(req.body.localDay, 10) : null;
      if (!Number.isInteger(localHour) || localHour < 0 || localHour > 23) localHour = null;
      if (!Number.isInteger(localDay) || localDay < 0 || localDay > 6) localDay = null;
      //   * this endpoint makes NO paid Google call, so a junk id costs nothing;
      //   * it never WRITES a place id anywhere. It reads venue_feedback
      //     (parameterised) and the predictor's caches, which are bounded
      //     (services/mlPredictor.js boundedSet, an earlier change).
      //
      // `utcOffsetMinutes: 1e15` moved one venue from `predictionMethod: "ml"`
      // and score 62 to `rule_engine_no_baseline` and score 27, published with
      // 42% confidence and no error anywhere. An earlier change fixed exactly this bug
      // for `localHour`/`localDay` (see the parse above); this field was added
      // afterwards and inherited none of it.
      const inRange = (n, min, max) => (Number.isFinite(n) && n >= min && n <= max ? n : null);
      const intInRange = (n, min, max) => (Number.isInteger(n) && n >= min && n <= max ? n : null);

      const venues = rawVenues.slice(0, 20).map((v) => ({
        place_id: typeof v?.place_id === 'string' ? v.place_id.slice(0, 256) : null,
        name: typeof v?.name === 'string' ? v.name.slice(0, 256) : '',
        rating: inRange(v?.rating, 0, 5),
        user_ratings_total: intInRange(v?.user_ratings_total, 0, 100000000) ?? 0,
        price_level: intInRange(v?.price_level, 0, 4),
        types: Array.isArray(v?.types) ? v.types.filter((t) => typeof t === 'string').slice(0, 10) : [],
        // Money audit, finding M1. These coordinates are floats the
        // CALLER supplies, and services/mlPredictor.js keys two of its caches
        // on them: eventCache on `lat.toFixed(3),lng.toFixed(3),<UTC hour>`
        // (a paid Ticketmaster call per miss) and neighborCache on
        // `lat.toFixed(3)_lng.toFixed(3)_place_id` (a bounding-box range scan
        // over ml_venues per miss). Unbucketed, a caller who walks the FOURTH
        // decimal place misses both caches on every item of every request,
        // forever — twenty venues per POST, so twenty Ticketmaster calls and
        // sixty database queries per request that can never be served from
        // memory.
        //
        // 2 decimals, and that number is not chosen fresh here: it is the
        // precision routes/publicCrowd.js has always applied to ITS caller
        // coordinates ("~1km buckets = shared cache"), on the endpoint that is
        // not even authenticated. This is the same defence on the
        // authenticated door, which was the one without it. It collapses the
        // key space by ~100x per axis, i.e. ~10,000x over the pair.
        location: (v?.location && Number.isFinite(v.location.latitude) && Number.isFinite(v.location.longitude))
          ? {
            latitude: +(+v.location.latitude).toFixed(2),
            longitude: +(+v.location.longitude).toFixed(2),
          }
          : null,
        isOpen: typeof v?.isOpen === 'boolean' ? v.isOpen : null,
        openHour: intInRange(v?.openHour, 0, 23),
        closeHour: intInRange(v?.closeHour, 0, 23),
        // Whitelisted so a client that has the venue's Google offset lets the event
        // window (trueEventInstant) land on the venue's real instant rather than the
        // viewer's.
        utcOffsetMinutes: intInRange(
          v?.utcOffsetMinutes,
          crowdEngine.MIN_UTC_OFFSET_MINUTES,
          crowdEngine.MAX_UTC_OFFSET_MINUTES
        ),
        // The venue's IANA zone, from the same search result as the offset
        // (routes/venueSearch.js asks Google for both). The offset is the one
        // in force when the list was fetched, and the app re-scores a list it
        // still holds once its scores are half an hour old, so across the
        // venue's own clock change the offset is an hour off while the card
        // beside the list reads the zone. With the zone the clock below is
        // right at any instant, and so is the event window (mlPredictor
        // venueInstant). Anything but a zone name this runtime knows
        // (validTimeZone: a string of at most 64 characters that ICU accepts)
        // is NOT SUPPLIED, which is exactly what an older client that never
        // sends the field gets.
        timeZone: validTimeZone(v?.timeZone),
      }));
      const now = new Date();

      // Each venue's own, not the viewer's — and not one shared clock for the whole list
      // either.
      const fallbackHour = localHour != null ? localHour : now.getHours();
      const fallbackDay = localDay != null ? localDay : now.getDay();
      const clocks = venues.map((v) => {
        const vc = crowdEngine.venueLocalNow(v.utcOffsetMinutes, now, v.timeZone);
        const hour = vc ? vc.hour : fallbackHour;
        const day = vc ? vc.day : fallbackDay;
        // Same three lines as the card: nearest matching weekday, then the hour.
        // weekdayOffset rather than a signed weekday difference — see an earlier change.
        const at = new Date(now);
        at.setDate(at.getDate() + crowdEngine.weekdayOffset(at.getDay(), day));
        at.setHours(hour, 0, 0, 0);
        return { hour, day, at, local: !!vc, utcOffsetMinutes: vc ? vc.utcOffsetMinutes : null };
      });

      // Get weather once from the first venue's location.
      const firstLoc = venues[0]?.location;
      const weather = (Number.isFinite(firstLoc?.latitude) && Number.isFinite(firstLoc?.longitude))
        ? await getWeather(firstLoc.latitude, firstLoc.longitude, { userId: req.user.id })
        : null;

      // A spent month covers the number on the list surfaces too.
      const canSee = await crowdVisibility(req.user.id);

      // Bulk query feedback for all venues at once (non-blocking).
      const fbPlaceIds = [];
      const fbDays = [];
      const fbHours = [];
      const seenSlot = new Set();
      venues.forEach((v, i) => {
        if (!v.place_id || !canSee(v.place_id)) return;
        for (const [d, h] of feedbackWindow(clocks[i].day, clocks[i].hour)) {
          const slot = `${v.place_id}|${d}|${h}`;
          if (seenSlot.has(slot)) continue;
          seenSlot.add(slot);
          fbPlaceIds.push(v.place_id);
          fbDays.push(d);
          fbHours.push(h);
        }
      });

      let feedbackByVenue = {};
      try {
        // An empty tuple list is a round trip that can only return zero rows:
        // every item in this body was malformed enough to lose its place id.
        const fbResult = fbPlaceIds.length === 0 ? { rows: [] } : await pool.query(
          //   * a NULL user_id is the one row shape that JS counts individually,
          //     and no such row can exist: routes/feedback.js is the only writer
          //     and always binds the authenticated caller, and the column is
          //     `REFERENCES users(id) ON DELETE CASCADE` (migration 001), so a
          //     deleted account takes its reports with it rather than orphaning
          //     them as NULLs. Change that FK to SET NULL and this query starts
          //     counting one dead account as many reporters.
          `SELECT venue_place_id, crowd_level, predicted_score, user_id, created_at FROM venue_feedback
           WHERE (venue_place_id, day_of_week, hour) IN (
                   SELECT w.place_id, w.dow, w.hr
                     FROM unnest($1::text[], $2::int[], $3::int[]) AS w(place_id, dow, hr))
             AND verified = true -- only presence-verified reports: Sybil accounts could steer public predictions (REVIEW-ROUND5)
             AND created_at > NOW() - INTERVAL '28 days'`,
          [fbPlaceIds, fbDays, fbHours]
        );
        for (const row of fbResult.rows) {
          if (!feedbackByVenue[row.venue_place_id]) feedbackByVenue[row.venue_place_id] = [];
          feedbackByVenue[row.venue_place_id].push(row);
        }
      } catch (fbErr) {
        console.error('[Crowd] Batch feedback query failed, using raw scores:', fbErr.message);
      }

      // One venue's failure is one venue's failure.
      const predictions = (await Promise.all(venues.map(async (v, i) => {
        const clock = clocks[i];
        if (!canSee(v.place_id)) return lockedListRow(v, clock);
        try {
          // `userId` is what gives the Ticketmaster leg of this fan-out a
          // caller dimension. Before it, this route's only identified upstream
          // was the ONE weather call; the twenty event calls it can trigger
          // were charged to a process-wide counter with no user on it, so one
          // account could spend everybody's daily allowance in about twenty
          // seconds. See the block above allowEventFetch in
          // services/mlPredictor.js. Charged per real upstream call rather
          // than per request, so a cache hit — which bucketing above makes the
          // common case — still costs nothing.
          const result = await mlPredictor.predictBusyness(v, weather, clock.at, { userId: req.user.id });
          const cal = buildCalibrationAdjustment(feedbackByVenue[v.place_id] || [], result.score);
          const boost = cal.feedbackUsed ? Math.min(15, cal.reportCount * 3) : 0;
          const support = crowdEngine.describePredictionSupport(
            result.predictionMethod,
            cal.feedbackUsed ? cal.reportCount : 0
          );
          const rowConfidence = crowdEngine.publishedConfidence(result.confidence, support, boost);
          return {
            placeId: v.place_id,
            name: v.name,
            venueTypes: v.types || [],
            score: cal.adjustedScore,
            label: crowdEngine.publishedLabel(cal.adjustedScore, support),
            rawEngineScore: result.score,
            confidence: rowConfidence,
            predictionMethod: result.predictionMethod || null,
            // Which artifact produced the number.
            modelVersion: result.modelVersion || null,
            confidenceBasis: support.basis,
            confidenceMeans: support.confidenceMeans,
            confidenceMeasurement: confidenceMeasurementFor(result, rowConfidence, boost),
            supported: support.supported,
            // And the same rule again for the age of the baseline under the row.
            baselineData: (result.baselineData && typeof result.baselineData.asOf === 'number')
              ? { ...result.baselineData, ageMs: Math.max(0, Date.now() - result.baselineData.asOf) }
              : (result.baselineData || null),
            calibration: {
              feedbackUsed: cal.feedbackUsed,
              reportCount: cal.reportCount,
              predictionDrift: cal.predictionDrift || 0,
            },
            venueClock: {
              hour: clock.hour,
              day: clock.day,
              utcOffsetMinutes: clock.local ? clock.utcOffsetMinutes : null,
              local: clock.local,
            },
          };
        } catch (err) {
          console.error('[Crowd] Batch venue prediction failed, dropping', v.place_id, err.message);
          return null;
        }
      }))).filter(Boolean);

      // A withheld row skips the owner override too: the owner's reading is a number like
      // any other.
      const isNowRow = (p) => !p.crowdLocked && p.venueClock?.local === true;
      const ownerByPlace = await ownerReports.getLiveOwnerReports(
        predictions.filter(isNowRow).map((p) => p.placeId)
      );
      const published = predictions.map((p) => (!isNowRow(p) ? p : ownerReports.applyOwnerReport(
        p, ownerByPlace[p.placeId], { feedbackRows: feedbackByVenue[p.placeId] || [] }
      )));

      // STAMPED 'batch', AND THAT STAMP IS THE POINT (migration 038). Every
      // scoring input on this route arrives in the request body — the venue's
      // rating, its review count, its coordinates, its utcOffsetMinutes — so
      // the number recorded here is what the caller's own arithmetic produced,
      // not something the server independently knows. Recording it is still
      // right: this list is one of the two surfaces the post-hangout sheet
      // reads a predicted_score off, and "what did Flock show" has to include
      // it. Trusting it as provenance is not, and routes/feedback.js refuses
      // these rows outright: post a real bar with rating 1.0 at a 4am offset,
      // collect the ~5 the server publishes, then report it packed, and
      // without this stamp the calibration layer swallows a forged pair with
      // the server's name on it.
      recordServedPredictions(req.user.id, published.filter((p) => !p.crowdLocked).map((p) => ({
        placeId: p.placeId,
        score: p.score,
        method: p.confidenceBasis === 'owner_report' ? 'owner_report' : p.predictionMethod,
        // Was a literal null, on the path that serves the most predictions.
        modelVersion: p.modelVersion || null,
        source: 'batch',
        localDay: p.venueClock?.day,
        localHour: p.venueClock?.hour,
      })));

      res.json({
        predictions: published,
        weather: weather ? { temp: weather.temp, conditions: weather.conditions } : null,
        timestamp: now.toISOString(),
      });
    } catch (err) {
      console.error('[Crowd] Batch prediction error:', err);
      res.status(500).json({ error: 'Failed to generate batch predictions' });
    }
  }
);

// GET /api/crowd/:placeId/alternatives — Quieter nearby venues
router.get('/:placeId/alternatives',
  placeIdParam,
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const placeId = req.params.placeId;

      // Use client's local time if provided, else fall back to server time
      const now = new Date();
      let localHour = req.query.localHour != null ? parseInt(req.query.localHour, 10) : now.getHours();
      let localDay = req.query.localDay != null ? parseInt(req.query.localDay, 10) : now.getDay();
      if (!Number.isInteger(localHour) || localHour < 0 || localHour > 23) localHour = now.getHours();
      if (!Number.isInteger(localDay) || localDay < 0 || localDay > 6) localDay = now.getDay();

      // The key holds nothing the caller chooses, the rule the card's key already keeps
      // (see GET /:placeId).
      const canSee = await crowdVisibility(req.user.id);
      if (!canSee(placeId)) {
        return res.json({ currentVenue: null, alternatives: [], crowdLocked: true });
      }
      const onlyVisible = (payload) => (canSee === SEE_ALL || !payload || !Array.isArray(payload.alternatives)
        ? payload
        : { ...payload, alternatives: payload.alternatives.filter((a) => a && canSee(a.placeId)) });

      const cacheKey = `alt:${placeId}:${now.getHours()}:${now.getDay()}`;
      const cachedAlts = getCached(cacheKey);
      if (cachedAlts) return res.json(onlyVisible(cachedAlts));

      // Up to two paid Google calls per request — a Place Details for the target and a
      // Text Search for the neighbours — so charge for the ones that will really happen.
      const detailsCost = willCostUpstreamCall(placeId) ? 1 : 0;
      let searchUnitReserved = false;
      if (detailsCost) {
        if (!allowPlacesSearch(req.user.id, 2)) return placesRefusal(res, req.user.id, 2);
        searchUnitReserved = true;
      }

      // Fetch target venue
      const target = await fetchVenueFromGoogle(placeId, localDay);
      if (!target) {
        if (isGonePlace(placeId)) return res.status(404).json({ error: VENUE_GONE });
        return res.status(502).json({ error: 'Failed to fetch venue data' });
      }

      const lat = target.location?.latitude;
      const lon = target.location?.longitude;
      // Finite, not truthy: a venue on the equator or the prime meridian has a
      // location, and 0 is it.
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return res.status(400).json({ error: 'Venue has no location data' });
      }

      // An earlier change moved this endpoint onto the same predictor and the same
      // calibration as GET /api/crowd/:placeId, so the two could not disagree
      // about the same venue. It left the CLOCK behind: the card re-derives the
      // hour from Google's utcOffsetMinutes and this route never did, so for any
      // venue outside the viewer's zone the card scored 8 PM at the door while
      // this scored 11 PM in the viewer's living room. Two consequences, and the
      // second is the one that makes the calibration work above pointless here:
      //   * `currentVenue.score` is the number this endpoint claims the card is
      //     showing, and it was a different hour's answer;
      //   * the feedback lookup below is keyed on (day_of_week, hour), so it was
      //     reading a DIFFERENT weekly bucket than the card's. Three verified
      //     reporters could move the card and leave this list untouched.
      const venueClock = crowdEngine.venueLocalNow(target.utcOffsetMinutes, now, target.timeZone);
      if (venueClock) {
        localHour = venueClock.hour;
        localDay = venueClock.day;
      }

      const weather = await getWeather(lat, lon, { userId: req.user.id });
      const clientTime = new Date(now);
      clientTime.setDate(clientTime.getDate() + crowdEngine.weekdayOffset(clientTime.getDay(), localDay));
      clientTime.setHours(localHour, 0, 0, 0);

      // Score the target venue
      const targetResult = await mlPredictor.predictBusyness(target, weather, clientTime, { userId: req.user.id });

      // Nothing is "less crowded" than a venue that is already quiet or not
      // busy (39 is the Not Busy band's ceiling), and the sheet hides the
      // section on an empty list, yet the paid Text Search and up to ten
      // predictions ran on every tap regardless (Explore audit, 2026-09-05).
      {
        // A cold details lookup reserved two units; the search unit goes back when no
        // search runs.
        const targetFeedback = await pool.query(
          `SELECT venue_place_id, crowd_level, predicted_score, user_id, created_at FROM venue_feedback
           WHERE venue_place_id = ANY($1::text[])
             AND (day_of_week, hour) IN (($2::int, $3::int), ($4::int, $5::int), ($6::int, $7::int))
             AND verified = true
             AND created_at > NOW() - INTERVAL '28 days'`,
          [[placeId], ...feedbackWindow(localDay, localHour).flat()]
        ).catch(() => ({ rows: [] }));
        const targetOnly = buildCalibrationAdjustment(targetFeedback.rows || [], targetResult.score);
        const ownerOnTarget = await ownerReports.getLiveOwnerReports([placeId]).catch(() => ({}));
        const shown = ownerReports.applyOwnerReport(
          { score: targetOnly.adjustedScore },
          ownerOnTarget && ownerOnTarget[placeId],
          { reporters: targetOnly.feedbackUsed ? targetOnly.reportCount : 0, feedbackRows: targetFeedback.rows || [] }
        ).score;
        if (Number.isFinite(shown) && shown <= 39) {
          if (searchUnitReserved) refundPlacesSearch(req.user.id, 1);
          return res.json({ alternatives: [] });
        }
      }

      // Search nearby venues of similar type
      const primaryType = target.types[0] || 'restaurant';

      // The search is cached separately from the payload, and the two expire for
      // different reasons.
      const searchCacheKey = `altsearch:${primaryType}:${lat.toFixed(2)},${lon.toFixed(2)}`;
      const cachedSearch = getCached(searchCacheKey);
      if (cachedSearch && searchUnitReserved) {
        refundPlacesSearch(req.user.id, 1);
      } else if (!cachedSearch && !searchUnitReserved && !allowPlacesSearch(req.user.id, 1)) {
        return placesRefusal(res, req.user.id, 1);
      }
      let searchResponse;
      let searchData;
      if (cachedSearch) {
        // Shaped like the upstream answer so every line below is unchanged.
        searchData = cachedSearch;
        searchResponse = { ok: true, status: 200 };
      } else {
        try {
          searchResponse = await fetch('https://places.googleapis.com/v1/places:searchText', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': API_KEY,
              // places.timeZone: Text Search Pro, the tier utcOffsetMinutes is already
              // bought at, on a mask billed at Enterprise for rating and hours.
              'X-Goog-FieldMask': 'places.id,places.displayName,places.rating,places.userRatingCount,places.priceLevel,places.types,places.location,places.currentOpeningHours,places.utcOffsetMinutes,places.timeZone',
            },
            body: JSON.stringify({
              textQuery: primaryType,
              locationBias: {
                circle: { center: { latitude: lat, longitude: lon }, radius: 2000.0 },
              },
              maxResultCount: 10,
            }),
            signal: upstreamSignal('places'), // an earlier change
          });
          searchData = await searchResponse.json();
          if (searchResponse.ok && !searchData.error) setCache(searchCacheKey, searchData);
          // A cache hit records nothing, and that is the whole point of putting this here
          // rather than below.
          recordPlacesResult(searchResponse.ok && !searchData.error,
            searchData.error?.status || searchData.error?.message || `HTTP ${searchResponse.status}`);
        } catch (netErr) {
          console.error('[Crowd] Alternatives search unreachable:', netErr.message);
          recordPlacesResult(false, 'unreachable');
          return res.status(502).json({ error: 'Could not load nearby venues right now', unavailable: true });
        }
      }
      // `(searchData.places || [])` turned every upstream failure into
      // an empty neighbour list, and an empty list is this endpoint's way of
      // saying "we looked, and nothing near you is quieter". A quota, auth or
      // Places outage is not that answer — it is "we could not ask". Same rule
      // routes/publicCrowd.js adopted in an earlier change for its two searches: only a
      // genuine zero-result search returns 200 with an empty list. 502, matching
      // the target-fetch failure a few lines up, since both are Google failing
      // rather than this server.
      if (!searchResponse.ok || searchData.error) {
        console.error('[Crowd] Alternatives search failed:',
          searchData.error?.message || searchData.error?.status || `HTTP ${searchResponse.status}`);
        return res.status(502).json({ error: 'Could not load nearby venues right now', unavailable: true });
      }
      const nearby = (searchData.places || [])
        .filter(p => p.id !== placeId)
        .filter(p => p.currentOpeningHours?.openNow !== false) // exclude closed venues
        .map(p => ({
          place_id: p.id,
          name: p.displayName?.text || '',
          rating: p.rating || null,
          user_ratings_total: p.userRatingCount || 0,
          price_level: priceLevelToNum(p.priceLevel),
          types: p.types || [],
          location: p.location || null,
          // Same reason as fetchVenueFromGoogle: predictBusyness reads this for the
          // Ticketmaster event window (trueEventInstant).
          utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
          // And the zone, which predictBusyness prefers when it is there.
          timeZone: placeTimeZone(p),
        }));

      // "Less crowded nearby" was scored by a different engine than
      // the card it sits under. findQuieterAlternatives calls the RULE ENGINE
      // while the card's number comes from the ML model, and the target it
      // compared against was the UNCALIBRATED score while the card shows the
      // calibrated one. Both gaps could list a venue as quieter than a card it
      // was in fact busier than. Everything here now goes through the same
      // predictor and the same calibration as GET /api/crowd/:placeId.
      const altIds = nearby.map(v => v.place_id).filter(Boolean);
      let feedbackByVenue = {};
      try {
        const fbResult = await pool.query(
          // Third copy of the same projection, and the one it would be easiest
          // to leave behind: "Less crowded nearby" compares the target's
          // calibrated score against each neighbour's, so if only this query
          // stayed un-deduped the two sides of that comparison would be
          // calibrated under different rules and a venue could be listed as
          // quieter than a card it is in fact busier than. Window must match
          // crowdEngine.CALIBRATION_MAX_AGE_MS.
          `SELECT venue_place_id, crowd_level, predicted_score, user_id, created_at FROM venue_feedback
           WHERE venue_place_id = ANY($1::text[])
             AND (day_of_week, hour) IN (($2::int, $3::int), ($4::int, $5::int), ($6::int, $7::int))
             AND verified = true
             AND created_at > NOW() - INTERVAL '28 days'`,
          [[placeId, ...altIds], ...feedbackWindow(localDay, localHour).flat()]
        );
        for (const row of fbResult.rows) {
          (feedbackByVenue[row.venue_place_id] ||= []).push(row);
        }
      } catch (fbErr) {
        console.error('[Crowd] Alternatives feedback query failed, using raw scores:', fbErr.message);
      }

      // Owner readings for the target AND the neighbours, one bulk read.
      const ownerByPlace = await ownerReports.getLiveOwnerReports([placeId, ...altIds]);

      const targetCal = buildCalibrationAdjustment(feedbackByVenue[placeId] || [], targetResult.score);
      const targetScore = ownerReports.applyOwnerReport(
        { score: targetCal.adjustedScore },
        ownerByPlace[placeId],
        {
          reporters: targetCal.feedbackUsed ? targetCal.reportCount : 0,
          feedbackRows: feedbackByVenue[placeId] || [],
        }
      ).score;
      const scoredNearby = await Promise.all(nearby.map(async (v) => {
        try {
          // Ten neighbours, ten possible Ticketmaster calls, one request — charged to the
          // caller like the two routes above.
          const r = await mlPredictor.predictBusyness(v, weather, clientTime, { userId: req.user.id });
          const cal = buildCalibrationAdjustment(feedbackByVenue[v.place_id] || [], r.score);
          const score = cal.adjustedScore;
          const support = crowdEngine.describePredictionSupport(
            r.predictionMethod,
            cal.feedbackUsed ? cal.reportCount : 0
          );
          return ownerReports.applyOwnerReport({
            placeId: v.place_id,
            name: v.name,
            // For the owner override's attribution noun, same as the card and
            // the batch rows (services/ownerReports.js).
            venueTypes: v.types || [],
            score,
            label: crowdEngine.publishedLabel(score, support),
            predictionMethod: r.predictionMethod || null,
            confidenceBasis: support.basis,
            supported: support.supported,
            // No `confidence` on an alternative row, so no measurement block: this list
            // is a ranking, and the score plus the hedged label are what a ranking needs.
          }, ownerByPlace[v.place_id], {
            reporters: cal.feedbackUsed ? cal.reportCount : 0,
            feedbackRows: feedbackByVenue[v.place_id] || [],
          });
        } catch { return null; }
      }));

      const alternatives = scoredNearby
        .filter(v => v && v.score < targetScore)
        .sort((a, b) => a.score - b.score)
        .slice(0, 3);

      // Only a real answer is remembered.
      const targetSupport = crowdEngine.describePredictionSupport(
        targetResult.predictionMethod,
        targetCal.feedbackUsed ? targetCal.reportCount : 0
      );
      const payload = {
        currentVenue: ownerReports.applyOwnerReport({
          name: target.name,
          venueTypes: target.types || [],
          score: targetCal.adjustedScore,
          // The card's own number, so a client that shows "you are here at X"
          // above this list qualifies it the same way the card does.
          predictionMethod: targetResult.predictionMethod || null,
          confidenceBasis: targetSupport.basis,
          supported: targetSupport.supported,
        }, ownerByPlace[placeId], {
          reporters: targetCal.feedbackUsed ? targetCal.reportCount : 0,
          feedbackRows: feedbackByVenue[placeId] || [],
        }),
        alternatives,
      };
      // The rule is about the FIELD, not about which branch produced it: if the payload
      // carries an owner assertion at all, it is served fresh and never remembered.
      const carriesOwnerReport = (row) => row && row.ownerReport != null;
      const anyOwnerAsserted = carriesOwnerReport(payload.currentVenue)
        || scoredNearby.some(carriesOwnerReport);
      if (!anyOwnerAsserted) setCache(cacheKey, payload, { crowdNumbers: true, madeAt: now.getTime() });
      res.json(onlyVisible(payload));
    } catch (err) {
      console.error('[Crowd] Alternatives error:', err);
      res.status(500).json({ error: 'Failed to find alternatives' });
    }
  }
);

module.exports = router;
// routes/ai.js imports this rather than re-deriving "is this user locked" from
// entitlements + forecastUsage, because a second copy of that derivation is
// exactly how routes/publicCrowd.js and routes/ai.js came to have no gate at
// all while this file had one. A route module importing another route module is
// unusual; the alternative was a third private copy of the rule that decides
// who has paid, and that is worse. (No cycle: routes/ai.js is never required
// from here.)
module.exports.forecastAccess = forecastAccess;
// THE confidence-measurement normalizer, for every route that publishes a
// confidence. Exported for the same reason forecastAccess is, and against the
// same failure: the fields that qualify this number were already written out
// per-payload in three files, and the one thing that must NOT be per-payload is
// the decision about whether a number may be called an accuracy. A private copy
// in routes/ai.js or routes/publicCrowd.js is how one surface ends up
// publishing 72 as a hit rate after this file stopped. (No cycle: neither of
// those modules is ever required from here.)
module.exports.confidenceMeasurementFor = confidenceMeasurementFor;
// THE definition of "which venue-hours may vote on this hour's number": the
// 168-hour week's three neighbouring slots, wrap-aware (midnight's neighbour is
// the next weekday). A real export, not a test hook, because routes/ai.js runs
// the same calibration read on Birdie's crowd tool and a second private copy of
// this arithmetic is how one surface ends up reading a different weekly bucket
// than the card — the exact bug the alternatives route already had once.
module.exports.feedbackWindow = feedbackWindow;
// Exposed for backend/__tests__/crowdReaudit.test.js — the venue-clock path
// depends on utcOffsetMinutes surviving the Google->venue shaping, and that
// drop was invisible to every existing test because the shaping is internal.
module.exports.__testables = { fetchVenueFromGoogle, feedbackWindow };
// Exposed for backend/__tests__/servedPredictions.test.js. The serve-source
// allowlist and the clock coercion are the two things standing between a
// client-assembled score and 'server' provenance in venue_feedback (migration
// 038), and both are internal to the write helper — a test that could only
// reach them through a whole HTTP round trip could not pin the edges (hour 0
// is falsy; '4' is not a clock) where they actually break.
module.exports.__test = {
  SERVE_SOURCES,
  clockField,
  detailServeStamp,
  // Exposed for the honesty tests in calibrationQueries.test.js and
  // presenceParity.test.js.
  clearCache: () => crowdCache.clear(),
  // Drop only the alternatives PAYLOAD for one venue and leave the details and
  // neighbour-search entries warm.
  evictPayload: (placeId) => {
    for (const k of [...crowdCache.keys()]) {
      if (k.startsWith(`alt:${placeId}:`)) crowdCache.delete(k);
    }
  },
  // `options` as setCache takes them (crowdNumbers: the card's and the alternatives'
  // expiry).
  seedCache: (key, data, options) => setCache(key, data, options),
  // The read every cached answer goes through, for hourBoundaryCaches.test.js.
  getCached,
};
