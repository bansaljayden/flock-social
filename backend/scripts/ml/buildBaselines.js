// collectRealtime.js now calls refreshCollectedBaselines() from here, so there is one
// definition (FRESH_SQL's average) and it cannot drift again.

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const { Pool } = require('pg');
const { withCorpusWriteLock } = require('./config');

// The axis a baseline-eligible row must declare. Mirrors
// collectWeekly.HOUR_AXIS_VENUE_LOCAL and the value migration 023 stamps.
const HOUR_AXIS_VENUE_LOCAL = 'venue_local';

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS ml_venue_baselines (
    google_place_id VARCHAR(255) NOT NULL,
    day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
    hour SMALLINT NOT NULL CHECK (hour BETWEEN 0 AND 23),
    baseline SMALLINT NOT NULL DEFAULT 0,
    source VARCHAR(20) NOT NULL DEFAULT 'collected',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (google_place_id, day_of_week, hour)
  );
`;

// collectedBaselinesDue compares the corpus's stamps with it.
const MARK_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS ml_baseline_marks (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    corpus_at TIMESTAMPTZ,
    rebuilt_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;
// A harvested venue is out of the hourly sweep and out of the neighbour box, so nothing
// served waits on its baseline but its own score.
const CORPUS_STAMP_SQL = `SELECT MAX(last_collected_at) AS corpus_at FROM ml_venues
                           WHERE besttime_status IS DISTINCT FROM 'harvested'`;

// Is there a weekly row whose hour column is not a venue-local hour (or does not say)?
const UNDECLARED_WEEKLY_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM ml_training_data
    WHERE collection_mode = 'weekly'
      AND (hour_axis IS DISTINCT FROM '${HOUR_AXIS_VENUE_LOCAL}')
  ) AS undeclared
`;

const DELETE_STALE_SQL = `
  DELETE FROM ml_venue_baselines b
  WHERE b.source = 'collected'
    AND NOT EXISTS (
      SELECT 1
      FROM baseline_fresh f
      WHERE f.google_place_id = b.google_place_id
        AND f.day_of_week = b.day_of_week
        AND f.hour = b.hour
    )
`;

// THE STAMP MOVES ONLY WITH THE VALUE IT DESCRIBES. Whenever the row is
// written, updated_at is the average's own MAX(collected_at), the evidence
// date of the value being written, and nothing else. It used to be GREATEST(old stamp, new
// evidence), kept so that a row migration 023 had stamped with NOW() on
// 2026-08-15 would not move backwards. That made (baseline, updated_at) two
// facts from two different moments: a value that changed because rows moved
// under it (the venue repair does exactly that) kept the older, newer-looking
// stamp; and two refreshes running at once could publish the OLDER value with
// the NEWER stamp, because the value was overwritten whenever it differed
// while the stamp took the maximum on its own. The date of the evidence is
// what the column means, so a value whose evidence is older than the stamp it
// replaces gets the older date, and baselineMeta says stale sooner rather than
// claiming freshness the rows cannot support.
//
// ONLY THE ROWS THAT CHANGE ARE TOUCHED (2026-11-19). This was one statement,
// INSERT ... SELECT ... ON CONFLICT DO UPDATE ... WHERE <the row changed>, and
// Postgres locks every conflicting row before it evaluates that WHERE ("all
// rows will be locked when the ON CONFLICT DO UPDATE action is taken", the
// INSERT documentation). A row lock is a write, to the row's header and to the
// WAL, so every rebuild wrote to every row of the table even when it changed
// none, and its cost grew with the table, not with the change: about three
// minutes at ~3.5M rows in October, 43 to 60 minutes at 7 to 10M on 2026-11-18
// (blamed then on the harvest's new rows), and on 2026-11-19 the daily rebuild
// over ~12M rows, with nearly nothing left to write, held the corpus lock from
// 09:03 UTC past 10:33, which skipped the 09:00 and 10:00 sweeps and held up
// the harvest's commit behind it. Now the average goes into a temporary table
// first (FRESH_SQL) and three statements read it: the DELETE removes slots it
// lacks, the UPDATE rewrites only rows whose value or evidence moved, and the
// INSERT adds only slots the table lacks. An UPDATE locks only the rows it
// writes, so a rebuild that changes nothing writes nothing. Same rows written,
// same values, same stamps: the old statement updated a slot whatever its
// source and inserted a missing one as 'collected', and so do these.
function averageSql(placeFilter = '') {
  return `
  SELECT
    v.google_place_id,
    t.day_of_week,
    t.hour,
    ROUND(AVG(t.busyness_pct))::smallint AS baseline,
    MAX(t.collected_at) AS updated_at
  FROM ml_training_data t
  JOIN ml_venues v ON t.venue_id = v.id
  WHERE t.collection_mode = 'weekly'
    AND t.hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'
    AND t.busyness_pct IS NOT NULL${placeFilter}
  GROUP BY v.google_place_id, t.day_of_week, t.hour
`;
}
const FRESH_SQL = `
  CREATE TEMP TABLE baseline_fresh ON COMMIT DROP AS${averageSql()}`;

const UPDATE_CHANGED_SQL = `
  UPDATE ml_venue_baselines b
     SET baseline = f.baseline,
         updated_at = f.updated_at
    FROM baseline_fresh f
   WHERE b.google_place_id = f.google_place_id
     AND b.day_of_week = f.day_of_week
     AND b.hour = f.hour
     AND (b.baseline IS DISTINCT FROM f.baseline
          OR f.updated_at > COALESCE(b.updated_at, 'epoch'::timestamptz))
`;

const INSERT_NEW_SQL = `
  INSERT INTO ml_venue_baselines (google_place_id, day_of_week, hour, baseline, source, updated_at)
  SELECT f.google_place_id, f.day_of_week, f.hour, f.baseline, 'collected', f.updated_at
    FROM baseline_fresh f
   WHERE NOT EXISTS (
     SELECT 1 FROM ml_venue_baselines b
      WHERE b.google_place_id = f.google_place_id
        AND b.day_of_week = f.day_of_week
        AND b.hour = f.hour
   )
`;

// What it cannot see is what the corpus mark cannot see either: a weekly
// row deleted, or a place id remapped, with no stamp moving
// (repairBestTimeDiscoveredVenues.js). Those take the full rebuild, by hand
// as before, and collectedBaselinesDue asks for the full one when the
// newest stamp moves other than forward. So the hourly run's daily rebuild,
// and a rebuild for a newer stamp, average only the targets, in chunks of
// TARGET_CHUNK_PLACES places, each in its own short transaction under the
// corpus lock, so a collector write waits seconds, not the whole rebuild.
const TARGETS_SQL = `
  SELECT v.google_place_id,
         v.besttime_status IS DISTINCT FROM 'harvested' AS stamped
    FROM ml_venues v
   WHERE (v.last_collected_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM ml_venue_baselines b
             WHERE b.google_place_id = v.google_place_id
               AND EXTRACT(EPOCH FROM b.updated_at) + 1 >= EXTRACT(EPOCH FROM v.last_collected_at)))
      OR (v.last_collected_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM ml_venue_baselines b
             WHERE b.google_place_id = v.google_place_id
               AND b.updated_at IS NOT NULL)
          AND EXISTS (
            SELECT 1 FROM ml_training_data t
             WHERE t.venue_id = v.id
               AND t.collection_mode = 'weekly'
               AND t.hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'
               AND t.busyness_pct IS NOT NULL))
   ORDER BY stamped DESC, v.last_collected_at NULLS LAST, v.google_place_id
`;
// 250 places is ~40,000 slots: about 25 s on cold pages (500 took 49 s).
const TARGET_CHUNK_PLACES = 250;
// The last chunk may start at the deadline; nothing it runs may pass this much after it
// (a statement or lock wait that would is cancelled, and the chunk rolls back).
const TARGET_OVERRUN_MS = 30 * 1000;
// The mark's one-row write may wait this long for the lock even past the
// overrun: a collector holds it for milliseconds.
const MARK_TIMEOUT_MS = 5 * 1000;
// The undeclared-axis check for the chunk's own venues: the corpus-wide one
// reads every weekly row (40 s on production, 2026-11-19).
const UNDECLARED_PLACES_SQL = `
  SELECT EXISTS (
    SELECT 1
      FROM ml_training_data t
      JOIN ml_venues v ON v.id = t.venue_id
     WHERE v.google_place_id = ANY($1::text[])
       AND t.collection_mode = 'weekly'
       AND (t.hour_axis IS DISTINCT FROM '${HOUR_AXIS_VENUE_LOCAL}')
  ) AS undeclared
`;
// The same average, the same delete, for the given place ids only.
const PLACES_FILTER = `
    AND v.google_place_id = ANY($1::text[])`;
const FRESH_EMPTY_SQL = `${FRESH_SQL}  WITH NO DATA`;
const FRESH_PLACES_SQL = `
  INSERT INTO baseline_fresh${averageSql(PLACES_FILTER)}`;
const DELETE_STALE_PLACES_SQL = `${DELETE_STALE_SQL}    AND b.google_place_id = ANY($1::text[])
`;

// A by-hand run still includes them, which is what the ship step runs, after --restore
// and before the status change.
const NOT_HARVESTED_FILTER = `
    AND v.besttime_status IS DISTINCT FROM 'harvested'`;
const FRESH_NOT_HARVESTED_SQL = `
  CREATE TEMP TABLE baseline_fresh ON COMMIT DROP AS${averageSql(NOT_HARVESTED_FILTER)}`;
const DELETE_STALE_NOT_HARVESTED_SQL = `${DELETE_STALE_SQL}    AND NOT EXISTS (
      SELECT 1 FROM ml_venues hv
       WHERE hv.google_place_id = b.google_place_id AND hv.besttime_status = 'harvested')
`;
const FRESH_PLACES_NOT_HARVESTED_SQL = `
  INSERT INTO baseline_fresh${averageSql(PLACES_FILTER + NOT_HARVESTED_FILTER)}`;
const DELETE_STALE_PLACES_NOT_HARVESTED_SQL = `${DELETE_STALE_NOT_HARVESTED_SQL}    AND b.google_place_id = ANY($1::text[])
`;
const MARK_SQL = `
  INSERT INTO ml_baseline_marks (id, corpus_at, rebuilt_at) VALUES (1, $1::timestamptz, NOW())
  ON CONFLICT (id) DO UPDATE SET corpus_at = EXCLUDED.corpus_at, rebuilt_at = EXCLUDED.rebuilt_at
`;

// Rebuild every source='collected' baseline from the corrected weekly corpus.
async function refreshCollectedBaselines(pool, {
  targeted = false, deadline = null, chunkPlaces = TARGET_CHUNK_PLACES, overrunMs = TARGET_OVERRUN_MS,
  includeHarvested = true,
} = {}) {
  await pool.query(CREATE_TABLE_SQL);
  await pool.query(MARK_TABLE_SQL);
  if (targeted) return refreshTargets(pool, { deadline, chunkPlaces, overrunMs, includeHarvested });
  // Both columns are created by migration 023 on a booted server; these scripts
  // also run against databases that have not booted the current server.
  await pool.query(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS hour_axis VARCHAR(16)`);

  return withCorpusWriteLock(pool, async (client) => {
    const { rows: [{ corpus_at: corpusAt }] } = await client.query(
      `SELECT corpus_at::text AS corpus_at FROM (${CORPUS_STAMP_SQL}) c`);
    const { rows: [{ undeclared }] } = await client.query(UNDECLARED_WEEKLY_SQL);
    if (undeclared) {
      return { ok: false, undeclared: true, deleted: 0, upserted: 0 };
    }

    // ANALYZE: a temporary table has no statistics until asked, and the three
    // joins against a ~12M-row table should be planned on its real size.
    await client.query(includeHarvested ? FRESH_SQL : FRESH_NOT_HARVESTED_SQL);
    await client.query('ANALYZE baseline_fresh');
    const del = await client.query(includeHarvested ? DELETE_STALE_SQL : DELETE_STALE_NOT_HARVESTED_SQL);
    const changed = await client.query(UPDATE_CHANGED_SQL);
    const added = await client.query(INSERT_NEW_SQL);
    await client.query(MARK_SQL, [corpusAt]);
    return { ok: true, undeclared: false, deleted: del.rowCount, upserted: changed.rowCount + added.rowCount };
  });
}

// The stamp is read first, so a write that commits after it with a later stamp is in the
// list, or leaves the newest stamp past the mark and makes the next hour due.
const TIMED_OUT = new Set(['57014', '55P03']); // statement / lock timeout
async function refreshTargets(pool, { deadline, chunkPlaces, overrunMs, includeHarvested = true }) {
  const hardStop = deadline == null ? null : deadline + overrunMs;
  const remaining = () => (hardStop == null ? null : hardStop - Date.now());
  const result = (extra) => ({
    ok: true, undeclared: false, deleted: 0, upserted: 0, targeted: true, places: 0, left: 0, marked: false, ...extra,
  });
  if (deadline != null && Date.now() >= deadline) return result({ left: null });
  // A read with the time left, in a transaction of its own so the limit
  // ends with it.
  const read = async (sql, params) => {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      if (hardStop != null) await client.query(`SET LOCAL statement_timeout = ${Math.max(1, remaining())}`);
      const res = await client.query(sql, params);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      // A connection whose ROLLBACK failed is not one to hand back to the
      // pool (config.withCorpusWriteLock does the same).
      await client.query('ROLLBACK').catch(() => { broken = true; });
      throw err;
    } finally {
      client.release(broken || undefined);
    }
  };

  let corpusAt;
  let targets;
  try {
    ({ rows: [{ corpus_at: corpusAt }] } = await read(`SELECT corpus_at::text AS corpus_at FROM (${CORPUS_STAMP_SQL}) c`));
    if (deadline != null && Date.now() >= deadline) return result({ left: null });
    ({ rows: targets } = await read(TARGETS_SQL));
  } catch (err) {
    if (err && TIMED_OUT.has(err.code)) return result({ left: null, timedOut: true });
    throw err;
  }
  // A harvested place is the list's unstamped kind (TARGETS_SQL's `stamped`).
  if (!includeHarvested) targets = targets.filter((r) => r.stamped);

  let deleted = 0;
  let upserted = 0;
  let done = 0;
  let timedOut = false;
  let marked = false;
  const markIfDone = async () => {
    if (marked || targets.slice(done).some((r) => r.stamped)) return;
    try {
      await withCorpusWriteLock(pool, (client) => client.query(MARK_SQL, [corpusAt]),
        hardStop == null ? {} : { timeoutMs: Math.max(MARK_TIMEOUT_MS, remaining()) });
      marked = true;
    } catch (err) {
      if (!(err && TIMED_OUT.has(err.code))) throw err;
      timedOut = true;
    }
  };
  await markIfDone();
  while (done < targets.length && (deadline == null || Date.now() < deadline)) {
    const places = targets.slice(done, done + chunkPlaces).map((r) => r.google_place_id);
    let chunk;
    try {
      chunk = await withCorpusWriteLock(pool, async (client) => {
        const q = async (sql, params) => {
          if (hardStop != null) await client.query(`SET LOCAL statement_timeout = ${Math.max(1, remaining())}`);
          return client.query(sql, params);
        };
        const { rows: [{ undeclared }] } = await q(UNDECLARED_PLACES_SQL, [places]);
        if (undeclared) return { undeclared: true };
        await q(FRESH_EMPTY_SQL);
        await q(includeHarvested ? FRESH_PLACES_SQL : FRESH_PLACES_NOT_HARVESTED_SQL, [places]);
        await q('ANALYZE baseline_fresh');
        const del = await q(includeHarvested ? DELETE_STALE_PLACES_SQL : DELETE_STALE_PLACES_NOT_HARVESTED_SQL, [places]);
        const changed = await q(UPDATE_CHANGED_SQL);
        const added = await q(INSERT_NEW_SQL);
        return { deleted: del.rowCount, upserted: changed.rowCount + added.rowCount };
      }, hardStop == null ? {} : { timeoutMs: Math.max(1, remaining()) });
    } catch (err) {
      if (err && TIMED_OUT.has(err.code)) { timedOut = true; break; }
      throw err;
    }
    if (chunk.undeclared) {
      return { ...result({ deleted, upserted, places: done, left: targets.length - done }), ok: false, undeclared: true };
    }
    deleted += chunk.deleted;
    upserted += chunk.upserted;
    done += places.length;
    await markIfDone();
  }
  return result({ deleted, upserted, places: done, left: targets.length - done, marked, timedOut });
}

// What the stamps cannot show is a weekly row DELETED or a venue's place id
// REMAPPED with the newest stamp untouched (repairBestTimeDiscoveredVenues.js):
// the baselines change and nothing marks it. Run this file after a repair, as
// before. The hourly run also rebuilds once a day whatever the stamps say
// (DAILY_REBUILD_UTC_HOUR); since 2026-11-19 that is THE TARGETED REBUILD,
// which catches every venue whose stamp is newer than its own baseline
// (harvested ones only when run by hand, since 2026-11-21: the collector
// passes includeHarvested false), however late its write committed, but not a deletion or
// a remap, so the run after a repair is still this file by hand. No mark yet
// means due, and the caller treats a failure to read as due too. `full` says
// which rebuild: the full one when there is no mark, or when the newest stamp
// moved other than forward (a repair cleared it); the targeted one for a
// newer stamp and for the daily hour.
const DAILY_REBUILD_UTC_HOUR = 9;
// Compared in SQL, at the columns' microseconds: a JS Date keeps milliseconds.
const DUE_SQL = `
  SELECT c.corpus_at, m.corpus_at AS mark_at, m.rebuilt_at,
         c.corpus_at IS DISTINCT FROM m.corpus_at AS moved,
         c.corpus_at > m.corpus_at AS newer
    FROM (${CORPUS_STAMP_SQL}) c
    LEFT JOIN ml_baseline_marks m ON m.id = 1
`;
const UNDEFINED_TABLE = '42P01';

async function collectedBaselinesDue(db, { at = new Date() } = {}) {
  let stamps;
  try {
    ({ rows: [stamps] } = await db.query(DUE_SQL));
  } catch (err) {
    if (err && err.code === UNDEFINED_TABLE) return { due: true, full: true, reason: 'no rebuild has recorded a mark yet' };
    throw err;
  }
  const iso = (v) => (v ? new Date(v).toISOString() : 'none');
  if (!stamps.rebuilt_at) return { due: true, full: true, reason: 'no rebuild has recorded a mark yet' };
  if (stamps.moved && !stamps.newer) {
    return {
      due: true,
      full: true,
      reason: `the newest weekly stamp moved from ${iso(stamps.mark_at)} to ${iso(stamps.corpus_at)} since the last rebuild`,
    };
  }
  if (at.getUTCHours() === DAILY_REBUILD_UTC_HOUR) {
    return { due: true, full: false, reason: `the daily rebuild hour (${DAILY_REBUILD_UTC_HOUR}:00 UTC)` };
  }
  if (stamps.newer) {
    return {
      due: true,
      full: false,
      reason: `a weekly curve was written at ${iso(stamps.corpus_at)}, after the last rebuild's mark (${iso(stamps.mark_at)})`,
    };
  }
  return {
    due: false,
    reason: `no weekly curve written since the last rebuild (${iso(stamps.rebuilt_at)}, mark ${iso(stamps.mark_at)})`,
  };
}

const REFUSAL_MESSAGE =
  'REFUSED: ml_training_data still holds weekly rows that do not declare '
  + `hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'. Their hour column is a BestTime array index, `
  + 'six hours off the venue clock — averaging them into ml_venue_baselines is the bug this '
  + 'guard exists to prevent. Apply migration 023_backfill_ml_weekly_local_hours.sql '
  + '(it runs on server boot) and re-run.';

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // An explicit PGSSLMODE wins — see config/database.js.
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  });

  // targeted: THE TARGETED REBUILD, to the end, in short transactions: what a status
  // change needs (it moves no row), or a harvest backlog.
  const targeted = process.argv.includes('--targeted');
  try {
    console.log(`[Baselines] Computing from weekly collection data (venue-local axis, ${targeted ? 'targeted' : 'full'})...`);
    const result = await refreshCollectedBaselines(pool, { targeted });

    if (!result.ok) {
      console.error(`[Baselines] ${REFUSAL_MESSAGE}`);
      process.exitCode = 1;
      return;
    }

    console.log(`[Baselines] Removed ${result.deleted} stale slots, wrote ${result.upserted} changed slots`
      + `${targeted ? ` across ${result.places} places` : ''}`);

    const { rows: [stats] } = await pool.query(`
      SELECT COUNT(DISTINCT google_place_id) AS venues, COUNT(*) AS slots
      FROM ml_venue_baselines
    `);
    console.log(`[Baselines] ${stats.venues} venues, ${stats.slots} total slots`);
  } finally {
    await pool.end();
  }
}

module.exports = {
  refreshCollectedBaselines,
  collectedBaselinesDue,
  DAILY_REBUILD_UTC_HOUR,
  MARK_TABLE_SQL,
  REFUSAL_MESSAGE,
  HOUR_AXIS_VENUE_LOCAL,
  DELETE_STALE_SQL,
  FRESH_SQL,
  UPDATE_CHANGED_SQL,
  INSERT_NEW_SQL,
  TARGETS_SQL,
  FRESH_EMPTY_SQL,
  FRESH_PLACES_SQL,
  DELETE_STALE_PLACES_SQL,
  FRESH_NOT_HARVESTED_SQL,
  DELETE_STALE_NOT_HARVESTED_SQL,
  FRESH_PLACES_NOT_HARVESTED_SQL,
  DELETE_STALE_PLACES_NOT_HARVESTED_SQL,
  TARGET_CHUNK_PLACES,
};

if (require.main === module) {
  main().catch(err => {
    console.error('[Baselines] Error:', err);
    process.exit(1);
  });
}
