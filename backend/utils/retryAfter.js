// Tells a refused caller when to come back, from the limiter's own window.

const MINUTE_MS = 60 * 1000;

/** Seconds for the `Retry-After` header. */
function retryAfterSeconds(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.max(1, Math.ceil(n / 1000));
}

/**
 * An ISO timestamp for when the limit frees a unit, for clients that would rather compute
 * their own countdown than parse a sentence.
 */
function resetsAtISO(ms) {
  const n = Number.isFinite(Number(ms)) ? Math.max(0, Number(ms)) : 0;
  return new Date(Date.now() + n).toISOString();
}

function waitPhrase(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return 'in a moment';
  const seconds = Math.ceil(n / 1000);
  if (seconds <= 60) return 'in under a minute';
  const minutes = Math.ceil(n / MINUTE_MS);
  if (minutes === 1) return 'in about a minute';
  if (minutes < 45) return `in about ${minutes} minutes`;
  if (minutes < 90) return 'in about an hour';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in about ${hours} hours`;
  const days = Math.round(minutes / (60 * 24));
  return days <= 1 ? 'in about a day' : `in about ${days} days`;
}

/**
 * Separated from the body so a route that answers with an image or an empty payload can
 * still say when to come back.
 */
function setRetryAfter(res, ms) {
  res.set('Retry-After', String(retryAfterSeconds(ms)));
}

/**
 * The whole refusal, for the common case: set the header and return the body fields a
 * JSON 429 should carry alongside its sentence.
 */
function refusalBody(res, ms, error) {
  setRetryAfter(res, ms);
  return {
    error,
    retryAfterSeconds: retryAfterSeconds(ms),
    resetsAt: resetsAtISO(ms),
  };
}

/** Milliseconds until the next UTC midnight. */
function msUntilUtcMidnight() {
  const now = new Date();
  const next = Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0
  );
  return Math.max(1, next - now.getTime());
}

/** Milliseconds until the first of the next month, UTC. */
function msUntilUtcMonthStart() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0);
  return Math.max(1, next - now.getTime());
}

module.exports = {
  retryAfterSeconds,
  resetsAtISO,
  waitPhrase,
  setRetryAfter,
  refusalBody,
  msUntilUtcMidnight,
  msUntilUtcMonthStart,
};
