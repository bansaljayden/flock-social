// WHAT ACTUALLY HAPPENED (2026-09-01 to 2026-09-05). Google Places answered
// HTTP 429 for five days. Venue pins and photos were dead the entire time. The
// only thing that noticed was a human, by eye, on day five. Railway's log had
// been printing

// A single failure is a blip: one timeout, one transient 5xx, one aborted request on a
// slow night.
const FAILURE_STREAK_ALARM = 3;

// Small on purpose: this is a hint for the person reading the alert, not a log.
const MAX_REASONS = 5;

const LEGS = ['search', 'photos'];

function freshLeg() {
  return {
    consecutiveFailures: 0,
    totalOk: 0,
    totalFailed: 0,
    lastOkAt: null,
    lastFailAt: null,
    // The moment the CURRENT unbroken run of failures began.
    failingSince: null,
    reasons: [],
  };
}

const legs = { search: freshLeg(), photos: freshLeg() };

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Record the outcome of one Google Places call.
 *
 * @param {boolean} ok   true if Google answered usefully
 * @param {string} [reason] short tag for a failure ('HTTP 429', 'unreachable',
 *                          'error body', 'malformed body'). Ignored when ok.
 */
function recordPlacesResult(ok, reason, opts) {
  const state = legs[opts && LEGS.includes(opts.leg) ? opts.leg : 'search'];
  const now = Date.now();
  if (ok) {
    state.consecutiveFailures = 0;
    state.failingSince = null;
    state.totalOk += 1;
    state.lastOkAt = now;
    return;
  }
  state.consecutiveFailures += 1;
  state.totalFailed += 1;
  state.lastFailAt = now;
  if (state.failingSince === null) state.failingSince = now;
  if (reason) {
    // Newest first, deduped: an outage repeats one reason thousands of times
    // and a list of five identical strings tells the reader nothing.
    state.reasons = [reason, ...state.reasons.filter((r) => r !== reason)].slice(0, MAX_REASONS);
  }
}

/** Is this Place Details failure Google saying the place id names nothing? */
function isPlaceNotFoundAnswer(httpStatus, error) {
  if (!error || typeof error !== 'object') return false;
  if (error.status === 'NOT_FOUND') return true;
  if (Number(error.code) === 404 || httpStatus === 404) return true;
  return isUnusablePlaceIdAnswer(error);
}

// "API key not valid" does not, and neither does a field mask complaint about "places.id"
// (the "s" sits where "id" would have to be).
const NAMES_PLACE_ID_RE = /\bplace[\s_]?ids?\b/i;

function namesApiKeyProblem(error) {
  const details = Array.isArray(error.details) ? error.details : [];
  return details.some((d) => d && typeof d === 'object'
    && typeof d.reason === 'string' && d.reason.startsWith('API_KEY_'));
}

function isUnusablePlaceIdAnswer(error) {
  if (error.status !== 'INVALID_ARGUMENT') return false;
  if (namesApiKeyProblem(error)) return false;
  return NAMES_PLACE_ID_RE.test(String(error.message || ''));
}

function legStatus(state, now) {
  return {
    day: utcDay(now),
    consecutiveFailures: state.consecutiveFailures,
    threshold: FAILURE_STREAK_ALARM,
    unhealthy: state.consecutiveFailures >= FAILURE_STREAK_ALARM,
    totalOk: state.totalOk,
    totalFailed: state.totalFailed,
    lastOkAt: state.lastOkAt,
    lastFailAt: state.lastFailAt,
    failingSince: state.failingSince,
    failingForMs: state.failingSince === null ? 0 : now - state.failingSince,
    reasons: [...state.reasons],
  };
}

/**
 * Non-consuming read, shaped like placesBudgetStatus() and visionBudgetStatus() so
 * server.js's money watch can treat it as one more leg.
 */
function placesHealthStatus(now = Date.now()) {
  return { ...legStatus(legs.search, now), photos: legStatus(legs.photos, now) };
}

/** Test seam. Mirrors __resetPlacesBudget() in utils/placesBudget.js. */
function __resetPlacesHealth() {
  legs.search = freshLeg();
  legs.photos = freshLeg();
}

module.exports = {
  recordPlacesResult,
  isPlaceNotFoundAnswer,
  placesHealthStatus,
  __resetPlacesHealth,
  FAILURE_STREAK_ALARM,
};
