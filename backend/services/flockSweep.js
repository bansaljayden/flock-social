'use strict';
// The flock completion sweep a confirmed plan whose night has been and gone becomes
// 'completed'.
const pool = require('../config/database');
// Each run reports to the stalled-job check, so a sweep broken by a migration
// is an alert the same day instead of last month's plans quietly staying live.
const { recordJobRun } = require('../utils/serverFault');
const { reportedPlanContentInsert } = require('../utils/reportEvidence');
const { nextWeeklyTime, MOVE_AFTER_HOURS, QUIET_DAYS } = require('../utils/webPlanWeekly');

// Every half hour. The grace period is measured in hours, so the only cost of
// being a few minutes late is a few minutes.
const FLOCK_SWEEP_INTERVAL_MS = 30 * 60 * 1000;

const DEFAULT_GRACE_HOURS = 12;
const MIN_GRACE_HOURS = 1;
const MAX_GRACE_HOURS = 24 * 14;

// A plan started on the website that no account kept goes, with its guest answers and its link,
// this long after its time.
const UNCLAIMED_PLAN_KEEP_DAYS = 30;
// The limits on starting one read a day back (routes/guest.js); a counted start goes after this.
const WEB_PLAN_START_KEEP_HOURS = 48;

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

// The guest names an open report points at are copied first, as a plan delete does.
const PRESERVE_PURGED_PLAN_CONTENT_SQL = reportedPlanContentInsert((col) => `${col} = ANY($1::int[])`);

/** Delete the web plans nobody kept. Resolves to how many went. */
async function purgeUnclaimedWebPlans() {
  let gone = 0;
  for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch++) {
    const client = await pool.connect();
    let n = 0;
    try {
      await client.query('BEGIN');
      // FOR UPDATE is the lock a claim takes, so a plan being kept right now is skipped.
      const due = await client.query(
        `SELECT id FROM flocks
          WHERE creator_id IS NULL
            AND web_ip_hash IS NOT NULL
            AND COALESCE(event_time, created_at) < (NOW() AT TIME ZONE 'UTC') - make_interval(days => $1::int)
          ORDER BY id
          LIMIT $2::int
          FOR UPDATE SKIP LOCKED`,
        [UNCLAIMED_PLAN_KEEP_DAYS, SWEEP_BATCH_SIZE]
      );
      const ids = due.rows.map((r) => r.id);
      if (ids.length > 0) {
        await client.query(PRESERVE_PURGED_PLAN_CONTENT_SQL, [ids]);
        const deleted = await client.query(
          'DELETE FROM flocks WHERE id = ANY($1::int[]) AND creator_id IS NULL AND web_ip_hash IS NOT NULL',
          [ids]
        );
        n = deleted.rowCount || 0;
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    gone += n;
    if (n < SWEEP_BATCH_SIZE) break;
  }
  if (gone > 0) {
    console.log(`[flockSweep] deleted ${gone} web plan${gone === 1 ? '' : 's'} nobody kept, ${UNCLAIMED_PLAN_KEEP_DAYS} days past their time`);
  }
  return gone;
}

/** Delete the counted starts no limit reads any more. Resolves to how many went. */
async function purgeOldWebPlanStarts() {
  const client = await pool.connect();
  try {
    const gone = await client.query(
      'DELETE FROM web_plan_starts WHERE created_at < NOW() - make_interval(hours => $1::int)',
      [WEB_PLAN_START_KEEP_HOURS]
    );
    return gone.rowCount || 0;
  } finally {
    client.release();
  }
}

// The plan's row first, the order every guest write takes. A plan kept, taken down or moved since
// the list was read is not there any more. It lives while a guest answered for this date, however
// long ago, or anybody has answered lately.
const HOLD_WEEKLY_PLAN_SQL = `SELECT web_weekly_zone AS zone, (event_time AT TIME ZONE 'UTC') AS at,
         EXISTS (SELECT 1 FROM guest_rsvps g
                  WHERE g.flock_id = flocks.id AND COALESCE(g.is_hidden, false) = false
                    AND ((g.status <> 'none' AND g.is_host IS NOT TRUE)
                         OR g.updated_at > NOW() - make_interval(days => $3::int))) AS alive
    FROM flocks
   WHERE id = $1 AND creator_id IS NULL AND web_weekly_zone IS NOT NULL AND status = 'planning'
     AND event_time < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $2::int)
   FOR UPDATE SKIP LOCKED`;

/** One weekly web plan to its next date, its answers and votes cleared. Resolves to whether it moved. */
async function moveWeeklyPlan(client, flockId) {
  try {
    await client.query('BEGIN');
    const plan = (await client.query(HOLD_WEEKLY_PLAN_SQL, [flockId, MOVE_AFTER_HOURS, QUIET_DAYS])).rows[0];
    const next = plan && plan.alive ? nextWeeklyTime(plan.at, plan.zone) : null;
    if (!next) {
      // Nobody answered for weeks: it stops repeating, and the next pass closes it like any other.
      if (plan) await client.query('UPDATE flocks SET web_weekly_zone = NULL WHERE id = $1', [flockId]);
      await client.query('COMMIT');
      return false;
    }
    await client.query(
      `UPDATE flocks SET event_time = $2,
              updated_at = NOW()
        WHERE id = $1`,
      [flockId, next.toISOString()]
    );
    await client.query(
      `UPDATE flock_invite_links SET expires_at = GREATEST(expires_at, $2::timestamptz + INTERVAL '7 days')
        WHERE flock_id = $1 AND revoked = false`,
      [flockId, next.toISOString()]
    );
    await client.query('DELETE FROM guest_votes WHERE flock_id = $1', [flockId]);
    // The host's own places are what the group votes between every week.
    await client.query(
      `DELETE FROM flock_venue_options o USING guest_rsvps g
        WHERE o.flock_id = $1 AND o.added_by IS NULL AND g.id = o.added_by_guest AND g.is_host IS NOT TRUE`,
      [flockId]
    );
    // Gone quiet, so off the list and out of the guest cap. A hidden row stays, because it is what
    // keeps a removed name off the plan, and so does one an open report points at.
    await client.query(
      `DELETE FROM guest_rsvps g
        WHERE g.flock_id = $1 AND g.is_host IS NOT TRUE AND COALESCE(g.is_hidden, false) = false
          AND g.status = 'none' AND g.updated_at < NOW() - make_interval(days => $2::int)
          AND NOT EXISTS (SELECT 1 FROM content_reports r
                           WHERE r.content_type = 'guest_rsvp' AND r.content_id = g.id
                             AND r.status IN ('open', 'under_review'))`,
      [flockId, QUIET_DAYS]
    );
    // updated_at stays: it is when they last answered. The host is in unless they said they are out.
    await client.query(
      `UPDATE guest_rsvps SET status = CASE WHEN is_host AND status = 'in' THEN 'in' ELSE 'none' END, reconfirmed_at = NULL
        WHERE flock_id = $1 AND COALESCE(is_hidden, false) = false`,
      [flockId]
    );
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

/** Every weekly web plan whose date has passed. One that fails does not hold up the rest. */
async function moveWeeklyPlans() {
  const client = await pool.connect();
  let moved = 0;
  let failed = null;
  try {
    const due = await client.query(
      `SELECT id FROM flocks
        WHERE creator_id IS NULL AND web_weekly_zone IS NOT NULL AND status = 'planning'
          AND event_time < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $1::int)
        ORDER BY event_time
        LIMIT $2::int`,
      [MOVE_AFTER_HOURS, SWEEP_BATCH_SIZE]
    );
    for (const row of due.rows) {
      try {
        if (await moveWeeklyPlan(client, row.id)) moved += 1;
      } catch (err) {
        failed = err;
        console.error(`[flockSweep] weekly plan ${row.id} did not move:`, err.message);
      }
    }
  } finally {
    client.release();
  }
  if (moved > 0) console.log(`[flockSweep] moved ${moved} weekly web plan${moved === 1 ? '' : 's'} to the next date`);
  return { moved, failed };
}

/**
 * Move every confirmed flock whose event_time is more than `graceHours()` in the past to
 * 'completed'. The inner select takes its rows FOR UPDATE SKIP LOCKED and the outer UPDATE repeats
 * the status and time predicates, so a row another pass or a host edit holds, or has just changed,
 * is left alone. reconfirmSweep.js does the same; __tests__/planFlowRaces.test.js drives both
 * overlaps. A weekly web plan is never closed here: moveWeeklyPlans moves it or stops its repeat.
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
               AND web_weekly_zone IS NULL
               AND event_time < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => $1::int)
             ORDER BY event_time
             LIMIT $2::int
             FOR UPDATE SKIP LOCKED
          )
            AND status IN ('planning', 'confirmed')
            AND event_time IS NOT NULL
            AND web_weekly_zone IS NULL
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
    const weekly = await moveWeeklyPlans();
    await purgeUnclaimedWebPlans();
    await purgeOldWebPlanStarts();
    if (weekly.failed) throw weekly.failed;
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
  moveWeeklyPlans,
  purgeUnclaimedWebPlans,
  purgeOldWebPlanStarts,
  UNCLAIMED_PLAN_KEEP_DAYS,
  WEB_PLAN_START_KEEP_HOURS,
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
