// The alert that has to work with postgres gone Every other ops alert in this server
// claims its day in ops_alert_ledger before it sends (services/opsAlert.js).
const emailService = require('./emailService');
const { alertAddresses } = require('./opsAlert');

const DB_WATCH_INTERVAL_MS = 60 * 1000;
const DOWN_TICKS_BEFORE_ALERT = 3;
const MIN_GAP_MS = 60 * 60 * 1000;

function minutes(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m === 1 ? '1 minute' : `${m} minutes`;
}

async function defaultSend(subject, text) {
  const to = alertAddresses();
  if (to.length === 0) {
    console.error(`[db-watch] ${subject}, and MODERATION_ALERT_EMAIL is unset; nobody was told.`);
    return false;
  }
  try {
    const r = await emailService.sendEmail({ to: to[0], subject, text });
    return !(r && r.sent === false);
  } catch (err) {
    console.error('[db-watch] alert email failed:', err && err.message ? err.message : err);
    return false;
  }
}

function createDbWatch({ probe, send = defaultSend, now = Date.now }) {
  const state = { downTicks: 0, downSince: null, mailedThisOutage: false, lastMailAt: null };

  async function tick() {
    let ok = false;
    try {
      ok = (await probe()) === true;
    } catch (err) {
      ok = false;
    }
    const t = now();

    if (ok) {
      if (state.mailedThisOutage) {
        const downFor = minutes(t - state.downSince);
        await send(
          'Flock database is answering again',
          [
            `Postgres answered the health probe again after about ${downFor} down.`,
            '',
            'The Railway Postgres service logs will say what happened.',
          ].join('\n')
        ).catch(() => false);
      }
      state.downTicks = 0;
      state.downSince = null;
      state.mailedThisOutage = false;
      return 'up';
    }

    state.downTicks += 1;
    if (state.downSince === null) state.downSince = t;
    if (state.downTicks < DOWN_TICKS_BEFORE_ALERT || state.mailedThisOutage) return 'down';
    if (state.lastMailAt !== null && t - state.lastMailAt < MIN_GAP_MS) return 'down';

    console.error(`[db-watch] database probe has failed ${state.downTicks} times in a row; sending the alert.`);
    const sent = await send(
      'Flock cannot reach its database',
      [
        `The API server has not been able to run SELECT 1 against Postgres for about ${minutes(t - state.downSince)}.`,
        'Every route needs the database, so the app is failing for everybody: sign in,',
        'plans, chat, venues. /api/health answers 503.',
        '',
        'Check, in order: the Railway Postgres service (is it running, is its volume',
        'full), the API service\'s PG variables, and the last deploy.',
        '',
        'One more email follows when the database answers again. This alert is sent',
        'from memory rather than the ops ledger, because the ledger lives in the',
        'database that is down.',
      ].join('\n')
    ).catch(() => false);
    if (sent) {
      state.mailedThisOutage = true;
      state.lastMailAt = t;
    }
    return 'down';
  }

  return { tick, state };
}

module.exports = {
  createDbWatch,
  DB_WATCH_INTERVAL_MS,
  DOWN_TICKS_BEFORE_ALERT,
  MIN_GAP_MS,
};
