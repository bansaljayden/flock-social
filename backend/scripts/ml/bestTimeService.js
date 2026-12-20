// BestTime API Wrapper — placeholder-ready When BESTTIME_API_KEY is not set, functions
// return null gracefully.

const { sleep } = require('./config');

let warnedOnce = false;

function getKey() {
  const key = process.env.BESTTIME_API_KEY;
  if (!key && !warnedOnce) {
    console.warn('[ML:BestTime] BESTTIME_API_KEY not set — skipping BestTime calls');
    warnedOnce = true;
  }
  return key;
}

// What a failed lookup meant, never what it said. No text that came back from
// BestTime is ever logged: see logSafe.js for why, and for the fixed labels.
const { labelFor, failureReason, describeError } = require('./logSafe');

const REASON_MAX_BYTES = 4096;
const REASON_MAX_MS = 5000;
async function readBoundedText(response) {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') return null;
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < REASON_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value instanceof Uint8Array ? value : Buffer.from(value);
      const take = Math.min(bytes.byteLength, REASON_MAX_BYTES - size);
      chunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, take));
      size += take;
    }
  } finally {
    Promise.resolve().then(() => reader.cancel()).catch(() => {});
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

// A failure whose body nobody reads is cancelled, so its connection goes back
// to the pool instead of waiting on a body after the deadline has been let go.
function discardBody(response) {
  const body = response && response.body;
  if (!body || typeof body.cancel !== 'function') return;
  Promise.resolve().then(() => body.cancel()).catch(() => {});
}

// Classify a non-OK HTTP status into the error contract above.
// Returns an Error to throw, or null meaning "treat as venue-level no-data".
function classifyHttpFailure(status, context) {
  // 5xx / 429 = transient (BestTime outage / rate limit) → throw so the
  // caller's per-venue catch + consecutive-error bail prevents false 404 marks.
  if (status >= 500 || status === 429) {
    const e = new Error(`BestTime ${status} (${context})`);
    e.transient = true;
    return e;
  }
  // The run must stop, not "skip".
  if (status === 401 || status === 402 || status === 403) {
    const e = new Error(`BestTime ${status} (${context}) — key/credits problem, aborting run`);
    e.fatal = true;
    return e;
  }
  // 404 and other 4xx: venue genuinely not resolvable → caller may mark it.
  return null;
}

// Exported since 2026-09-04. collectRealtime needs the SAME test one level up:
// its ten-error breaker says "BestTime looks down" and a timeout on our own
// clock is not that, so the two places that decide what a network error is have
// to be one place. A second copy is how they drift.
// "terminated" / UND_ERR_SOCKET is undici dropping a connection mid-body.
const NETWORK_ERR_RE = /aborted|timeout|terminated|UND_ERR_SOCKET|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|fetch failed/i;

// utils/upstream.js describes the same trap.
async function fetchJsonWithTimeout(url, options, ms, { withReason = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (response.ok) {
      // A 200 whose body is not JSON is a gateway page or a cut answer, not a verdict on
      // the venue.
      try {
        return { response, data: await response.json() };
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        throw Object.assign(new Error('BestTime answered 200 with a body that is not JSON'), { transient: true, notJson: true });
      }
    }
    if (!withReason) {
      discardBody(response);
      return { response, data: null };
    }
    let reason = null;
    const reasonTimer = setTimeout(() => controller.abort(), REASON_MAX_MS);
    try {
      reason = failureReason(await readBoundedText(response));
    } catch {
      // Cut by a deadline or a broken body: the status still says what happened.
    } finally {
      clearTimeout(reasonTimer);
    }
    return { response, data: null, reason };
  } finally {
    // Previously cleared only on the success path — a network error
    // left a 30s timer pending, keeping the process alive after pool.end().
    clearTimeout(timer);
  }
}

// Fetch weekly forecast for a venue (7 days × 24 hours of busyness %)
// Returns: { venueId, days: [{ dayInt, dayText, hours: [0-100 × 24] }], epochAnalysis }
async function fetchWeeklyForecast(venueName, venueAddress, existingVenueId) {
  const apiKey = getKey();
  if (!apiKey) return null;

  try {
    const params = existingVenueId
      ? new URLSearchParams({ api_key_private: apiKey, venue_id: existingVenueId })
      : new URLSearchParams({ api_key_private: apiKey, venue_name: venueName, venue_address: venueAddress });

    const { response, data, reason } = await fetchJsonWithTimeout(
      `https://besttime.app/api/v1/forecasts?${params}`,
      { method: 'POST' },
      30000,
      { withReason: true }
    );

    if (!response.ok) {
      console.error(`[ML:BestTime] Weekly forecast failed (${response.status}) for ${venueName}`
        + (reason ? `: ${reason}` : ''));
      const err = classifyHttpFailure(response.status, 'weekly');
      if (err) throw err;
      return null; // genuine venue-level 404 → caller marks as 404, never retries
    }

    if (!data.analysis || data.status !== 'OK') {
      console.error(`[ML:BestTime] No analysis data for ${venueName}: ${labelFor(data.message)}`);
      return null;
    }

    const days = data.analysis.map(day => ({
      dayInt: day.day_info.day_int,       // BestTime: Mon=0..Sun=6
      dayText: day.day_info.day_text,
      hours: day.day_raw || [],           // array of 24 busyness values (0-100)
    }));

    await sleep(150);

    return {
      venueId: data.venue_info?.venue_id || null,
      days,
      // A number or nothing: it goes into a BIGINT column, and a stray string
      // there would come back quoted inside a Postgres error.
      epochAnalysis: Number.isSafeInteger(Number(data.epoch_analysis)) && Number(data.epoch_analysis) > 0
        ? Number(data.epoch_analysis) : null,
    };
  } catch (err) {
    console.error(`[ML:BestTime] Weekly forecast error for ${venueName}: ${describeError(err)}`);
    // Re-throw classified errors (transient 5xx/429, fatal 401/402/403) and
    // network/timeout/abort failures so the caller never 404-marks these.
    if (err.transient || err.fatal || (!(err instanceof SyntaxError) && NETWORK_ERR_RE.test(err.message || ''))) throw err;
    return null;
  }
}

// venue_forecasted_busyness BestTime's own PREDICTION for this moment.
async function fetchLiveBusyness(venueId) {
  const apiKey = getKey();
  if (!apiKey) return null;
  if (!venueId) {
    console.warn('[ML:BestTime] No venue_id for live query — run weekly forecast first');
    return null;
  }

  try {
    const params = new URLSearchParams({ api_key_private: apiKey, venue_id: venueId });
    const { response, data } = await fetchJsonWithTimeout(
      `https://besttime.app/api/v1/forecasts/live?${params}`,
      { method: 'POST' },
      // every one of those was aborted here and the sweep's second half
      // wrote nothing, while at 30 s a burst of them once ran a sweep past
      // the next hour's trigger. The run-time budget in collectRealtime.js
      // is what protects the hour now; this only decides how long one venue
      // may take. The forecast call above keeps 30 s: it is rare and it
      // fetches a whole week.
      20000
    );

    if (!response.ok) {
      console.error(`[ML:BestTime] Live query failed (${response.status}) for ${venueId}`);
      const err = classifyHttpFailure(response.status, 'live');
      if (err) throw err;
      return null;
    }

    if (data.status !== 'OK') {
      return null;
    }

    await sleep(150);

    return {
      forecastedBusyness: data.analysis?.venue_forecasted_busyness ?? null,
      liveBusyness: data.analysis?.venue_live_busyness ?? null,
      liveAvailable: data.analysis?.venue_live_busyness_available === true,
      // What the answer says about itself, read where BestTime's documented live response
      // puts it.
      hourStart: data.analysis?.hour_start ?? null,
      venueOpen: data.venue_info?.venue_open ?? data.analysis?.venue_open ?? null,
      vendorLocalTime: data.venue_info?.venue_current_localtime ?? null,
    };
  } catch (err) {
    console.error(`[ML:BestTime] Live query error for ${venueId}: ${describeError(err)}`);
    if (err.transient || err.fatal || (!(err instanceof SyntaxError) && NETWORK_ERR_RE.test(err.message || ''))) throw err;
    return null;
  }
}

module.exports = { fetchWeeklyForecast, fetchLiveBusyness, NETWORK_ERR_RE };
// Also exported for harvestVenueFilter.js, which calls a different endpoint under the
// same error contract and the same body deadline.
module.exports.classifyHttpFailure = classifyHttpFailure;
module.exports.fetchJsonWithTimeout = fetchJsonWithTimeout;
module.exports.failureReason = failureReason;
module.exports.readBoundedText = readBoundedText;
module.exports.REASON_MAX_BYTES = REASON_MAX_BYTES;
