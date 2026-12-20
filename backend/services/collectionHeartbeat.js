// A collector that lost 94% of its yield would have passed.

const pool = require('../config/database');
const { opsAlert } = require('./opsAlert');
const { recordJobRun } = require('../utils/serverFault');

const WINDOW_HOURS = 26;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
// Recent full days: 3,002 and 3,490.
const MIN_HEALTHY_ROWS = 1000;
const MIN_HEALTHY_HOURS = 12;

function heartbeatEnabled() {
  // Default ON wherever email can actually send; the sweep itself is one COUNT an hour.
  if (String(process.env.HEARTBEAT_DISABLED || '').toLowerCase() === 'true') return false;
  return String(process.env.COLLECTION_HEARTBEAT_DISABLED || '').toLowerCase() !== 'true';
}

async function runCollectionHeartbeat() {
  try {
    if (!heartbeatEnabled()) return;
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n,
              COUNT(DISTINCT date_trunc('hour', collected_at))::int AS hours
         FROM ml_training_data
        WHERE collection_mode = 'realtime'
          AND collected_at > NOW() - ($1 || ' hours')::interval`,
      [WINDOW_HOURS]
    );
    // A run that READ the data is a good run, whether or not it then alerts: the money
    // watch's stalled-job alert is for the heartbeat itself going blind.
    recordJobRun('collectionHeartbeat', true, null, SWEEP_INTERVAL_MS);
    const fresh = rows[0]?.n ?? 0;
    const hours = rows[0]?.hours ?? 0;
    const rowsLow = fresh < MIN_HEALTHY_ROWS;
    const hoursLow = hours < MIN_HEALTHY_HOURS;
    if (!rowsLow && !hoursLow) return;

    // Three shapes, and the email says which, because the first thing anyone does with
    // this alert is guess at the cause.
    const state = fresh === 0 ? 'stopped' : (rowsLow ? 'degraded' : 'stalled');

    // The key stays 'collection_heartbeat': services/moneyHub.js reads the date of the
    // last alert by it.
    const out = await opsAlert({
      key: 'collection_heartbeat',
      subject: {
        stopped: 'Flock data collection has stopped',
        stalled: 'Flock data collection has stopped landing rows',
        degraded: 'Flock data collection is failing partway',
      }[state],
      text: [
        {
          stopped: `No live crowd observations have landed in ml_training_data in the last ${WINDOW_HOURS} hours.`,
          stalled: `${fresh} live crowd observations landed in ml_training_data in the last ${WINDOW_HOURS} hours, but only across ${hours} distinct hours out of ${WINDOW_HOURS}. What is in the window is the tail of the last good hours. Either the hourly run stopped firing, or it fires and BestTime is returning no live readings.`,
          degraded: `Only ${fresh} live crowd observations landed in ml_training_data in the last ${WINDOW_HOURS} hours, against roughly 3,000 expected. The hourly run is starting and dying partway.`,
        }[state],
        '',
        'The BestTime pull (Railway service BESTTIME, cron 7 * * * *, hourly) is not writing.',
        'Check, in order: the Railway service logs, the BestTime subscription state,',
        'and whether the last deploy changed scripts/ml/collectRealtime.js.',
        'A log ending "REFUSED: the run completed without aborting and wrote 0 rows" means',
        'the run fired and BestTime had no live data for any venue: their side, not the job.',
        '',
        'This alert repeats at most once a day while collection stays broken.',
      ].join('\n'),
      push: {
        title: 'Data collection is down',
        body: `${fresh} live crowd rows over ${hours} of the last ${WINDOW_HOURS} hours. The hourly BestTime pull is not writing.`,
      },
      tag: '[HEARTBEAT]',
    });
    if (out.sent) {
      console.error(`[HEARTBEAT] Collection ${state}: ${fresh} realtime rows over ${hours} distinct hours in ${WINDOW_HOURS}h.`);
    }
  } catch (err) {
    // The heartbeat must never take the app down with it. recordJobRun never
    // throws; it is what lets a heartbeat that cannot run raise job_stalled.
    recordJobRun('collectionHeartbeat', false, err, SWEEP_INTERVAL_MS);
    console.error('[HEARTBEAT] sweep failed:', err && err.message ? err.message : err);
  }
}

module.exports = {
  runCollectionHeartbeat,
  heartbeatEnabled,
  SWEEP_INTERVAL_MS,
  __test: {
    // Dedupe state lives in the database now; nothing in-process to reset.
    reset() {},
  },
};
