// A healthy API still costs exactly one GET.
const emailService = require('./emailService');
const { alertAddresses } = require('./opsAlert');

const ALERT_KEY = 'api_unreachable';
const HEALTH_TIMEOUT_MS = 10 * 1000;
// Long enough for a dropped connection or a GC pause to clear, short enough that the
// hourly collection run it delays barely moves.
const RETRY_AFTER_MS = 25 * 1000;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// What this service is missing to tell anybody, or [] when it can mail.
function missingAlertConfig() {
  const missing = [];
  if (!process.env.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  if (alertAddresses().length === 0) missing.push('MODERATION_ALERT_EMAIL');
  return missing;
}

function healthUrl() {
  return `${emailService.baseApiUrl()}/api/health`;
}

/** Resolves { ok, status, detail } and never rejects. */
async function probeApi({ url = healthUrl(), timeoutMs = HEALTH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    let db = null;
    try {
      const body = await res.json();
      db = body && typeof body.db === 'string' ? body.db : null;
    } catch (e) {
      db = null;
    }
    return { ok: res.status === 200, status: res.status, db };
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      status: null,
      detail: timedOut
        ? `no answer within ${Math.round(timeoutMs / 1000)} seconds`
        : `the request failed: ${String((err && (err.cause && err.cause.code)) || (err && err.message) || err).slice(0, 120)}`,
    };
  }
}

function describe(r, url) {
  if (r.status === 503 && r.db === 'unreachable') {
    return {
      what: `GET ${url} answered 503: the API is running but cannot reach Postgres.`,
      check: 'Check the Railway Postgres service first (is it running, is its volume full), then the API service\'s PG variables.',
    };
  }
  if (r.status !== null) {
    return {
      what: `GET ${url} answered ${r.status} instead of 200.`,
      check: 'Check the API service\'s latest deployment and its logs on Railway.',
    };
  }
  return {
    what: `GET ${url} got ${r.detail}.`,
    check: 'The API process is probably down or restarting in a loop. Check the API service\'s deployments and logs on Railway.',
  };
}

async function runApiUptimeCheck({ db, fetchImpl, retryAfterMs = RETRY_AFTER_MS, sleep = wait } = {}) {
  try {
    const missing = missingAlertConfig();
    if (missing.length > 0) {
      const both = missing.length > 1;
      console.error(`[uptime] ${missing.join(' and ')} ${both ? 'are' : 'is'} unset on this service, so an API outage seen from here reaches nobody. Set ${both ? 'both' : 'it'} on the collector's Railway service.`);
    }

    const url = healthUrl();
    const first = await probeApi({ url, fetchImpl });
    if (first.ok) return { ok: true };
    const retrySeconds = Math.round(retryAfterMs / 1000);
    console.error(`[uptime] ${describe(first, url).what} Asking once more in ${retrySeconds} seconds.`);
    await sleep(retryAfterMs);
    const r = await probeApi({ url, fetchImpl });
    if (r.ok) {
      console.warn('[uptime] the second GET answered 200, so that was a blip and nobody is mailed.');
      return { ok: true, retried: true };
    }
    const words = describe(r, url);
    console.error(`[uptime] ${words.what}`);

    const to = alertAddresses();
    if (to.length === 0) {
      console.error('[uptime] MODERATION_ALERT_EMAIL is unset on this service; nobody was told.');
      return { ok: false, skipped: 'no-recipient' };
    }

    let claimed = false;
    if (db && typeof db.query === 'function') {
      try {
        const c = await db.query(
          `INSERT INTO ops_alert_ledger (alert_key, sent_on)
           VALUES ($1, CURRENT_DATE)
           ON CONFLICT (alert_key, sent_on) DO NOTHING
           RETURNING sent_on`,
          [ALERT_KEY]
        );
        if (c.rows.length === 0) return { ok: false, skipped: 'already-sent-today' };
        claimed = true;
      } catch (err) {
        // Fail open. See the header.
        console.error('[uptime] ledger claim failed, sending anyway:', err && err.message ? err.message : err);
      }
    }

    let sent = false;
    try {
      const out = await emailService.sendEmail({
        to: to[0],
        subject: 'Flock\'s API is not answering',
        text: [
          words.what,
          `It failed twice, ${retrySeconds} seconds apart, so this is not one dropped request.`,
          '',
          'Seen by the hourly collector, which runs as its own Railway service, so this',
          'check still works when the API process itself is down.',
          '',
          words.check,
          '',
          'This alert repeats at most once a day while the API stays down, or once an',
          'hour if the collector cannot reach the database either.',
        ].join('\n'),
      });
      sent = !(out && out.sent === false);
    } catch (err) {
      sent = false;
    }
    if (!sent && claimed) {
      await db.query('DELETE FROM ops_alert_ledger WHERE alert_key = $1 AND sent_on = CURRENT_DATE', [ALERT_KEY]).catch(() => {});
    }
    return { ok: false, sent };
  } catch (err) {
    console.error('[uptime] check failed:', err && err.message ? err.message : err);
    return { ok: false, failed: true };
  }
}

module.exports = { runApiUptimeCheck, probeApi, healthUrl, ALERT_KEY, HEALTH_TIMEOUT_MS, RETRY_AFTER_MS };
