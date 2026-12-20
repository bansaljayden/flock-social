'use strict';
// The flock completion sweep a confirmed plan whose night has been and gone becomes
// 'completed'.
const pool = require('../config/database');
// Each run reports to the stalled-job check, so a sweep broken by a migration
// is an alert the same day instead of last month's plans quietly staying live.
const { recordJobRun } = require('../utils/serverFault');

// Every half hour. The grace period is measured in hours, so the only cost of
// being a few minutes late is a few minutes.
const FLOCK_SWEEP_INTERVAL_MS = 30 * 60 * 1000;

const DEFAULT_GRACE_HOURS = 12;
const MIN_GRACE_HOURS = 1;
const MAX_GRACE_HOURS = 24 * 14;

// The catch below turns that into one console line, the next pass thirty minutes later
// inherits exactly the same backlog, and it fails exactly the same way, forever.
const SWEEP_BATCH_SIZE = 500;
const SWEEP_MAX_BATCHES = 20;

/** Hours after `event_time` a confirmed flock is considered finished. */
function graceHours() {
  const raw = process.env.FLOCK_COMPLETE_AFTER_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_GRACE_HOURS;
  const n = Number(raw);
  // A typo must not close every plan in the database an hour after it starts, and must
  // not silently disable the sweep either.
  if (!Number.isFinite(n)) return DEFAULT_GRACE_HOURS;
  const whole = Math.round(n);
  if (whole < MIN_GRACE_HOURS || whole > MAX_GRACE_HOURS) return DEFAULT_GRACE_HOURS;
  return whole;
}

/** Default ON. Set FLOCK_SWEEP_ENABLED=false to stop it. */
function flockSweepEnabled() {
  return String(process.env.FLOCK_SWEEP_ENABLED || '').toLowerCase() !== 'false';
}

/**
 * Move every confirmed flock whose event_time is more than `graceHours()` in the past to
 * 'completed'.
 *
 * A host moving the time out in the same window was closed the same way. Now
 * the inner select takes its rows FOR UPDATE SKIP LOCKED, so a pass never
 * waits on a row another pass or a host edit is holding, and the outer UPDATE
 * repeats the status and time predicates, so a row that changed before the
 * lock is left alone. The same shape reconfirmSweep.js uses for the same
 * reason; __tests__/planFlowRaces.test.js drives both overlaps on a real
 * database.
 */
async function runFlockCompletionSweep(io) {
  if (!flockSweepEnabled()) return 0;
  const hours = graceHours();
  let moved = 0;
  const movedIds = [];
  const endedAs = new Map();
  try {
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch++) {
      const result = await pool.query(
        `UPDATE flocks
            SET status = CASE WHEN status = 'confirmed' THEN 'completed' ELSE 'cancelled' END,
                updated_at = NOW()
          WHERE id IN (
            SELECT id FROM flocks
             WHERE status IN ('planning', 'confirmed')
               AND event_time IS NOT NULL
               AND event_time < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $1::int)
             ORDER BY event_time
             LIMIT $2::int
             FOR UPDATE SKIP LOCKED
          )
            AND status IN ('planning', 'confirmed')
            AND event_time IS NOT NULL
            AND event_time < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $1::int)
          RETURNING id, status`,
        [hours, SWEEP_BATCH_SIZE]
      );
      const n = result.rowCount || 0;
      moved += n;
      for (const row of result.rows || []) {
        movedIds.push(row.id);
        if (row.status) endedAs.set(row.id, row.status);
      }
      // A short batch means the backlog is drained.
      if (n < SWEEP_BATCH_SIZE) break;
    }
    if (moved > 0) {
      console.log(`[flockSweep] completed ${moved} flock${moved === 1 ? '' : 's'} past ${hours}h after their time`);
    }
    // Per-member user rooms, the same address every other flock event uses; no block
    // filtering because a clock has no author to block.
    if (io && movedIds.length > 0) {
      try {
        const members = await pool.query(
          `SELECT flock_id, user_id FROM flock_members
            WHERE flock_id = ANY($1::int[]) AND status IN ('accepted', 'invited')`,
          [movedIds]
        );
        for (const row of members.rows || []) {
          io.to(`user:${row.user_id}`).emit('flock_updated', { flockId: row.flock_id, status: endedAs.get(row.flock_id) || 'completed' });
        }
      } catch (err) {
        console.error('[flockSweep] completion fan-out failed:', err.message);
      }
    }
    recordJobRun('flockSweep', true, null, FLOCK_SWEEP_INTERVAL_MS);
    return moved;
  } catch (err) {
    console.error('[flockSweep] sweep failed:', err.message);
    recordJobRun('flockSweep', false, err, FLOCK_SWEEP_INTERVAL_MS);
    return moved;
  }
}

module.exports = {
  runFlockCompletionSweep,
  flockSweepEnabled,
  graceHours,
  FLOCK_SWEEP_INTERVAL_MS,
  DEFAULT_GRACE_HOURS,
  // Exported so the test names the same numbers the sweep does. A test that
  // spells 500 itself passes after somebody changes the batch size, which is
  // the one edit that could put the statement back over the 15s cap.
  SWEEP_BATCH_SIZE,
  SWEEP_MAX_BATCHES,
};
