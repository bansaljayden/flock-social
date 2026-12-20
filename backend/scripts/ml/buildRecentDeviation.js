// Build the per-venue trailing deviation offset.
require('dotenv').config();
const pool = require('../../config/database');

// Long enough that one strange night cannot move the median, short enough to track a
// venue whose level has genuinely changed.
const WINDOW_DAYS = 28;

// The most recent readings per venue that the median is taken over.
const MAX_READINGS = 20;

// PostgreSQL's percentile_cont gives a true median including interpolation on even
// counts.
const UPSERT_SQL = `
  INSERT INTO ml_venue_recent_deviation
    (google_place_id, offset_pct, n_readings, window_start, updated_at)
  SELECT
    r.google_place_id,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY r.deviation)::real,
    COUNT(*)::int,
    MIN(r.observed_at),
    NOW()
  FROM (
    SELECT
      v.google_place_id,
      t.busyness_pct - b.baseline AS deviation,
      t.collected_at              AS observed_at,
      ROW_NUMBER() OVER (
        PARTITION BY v.google_place_id ORDER BY t.collected_at DESC
      ) AS recency
    FROM ml_training_data t
    JOIN ml_venues v ON v.id = t.venue_id
    JOIN ml_venue_baselines b
      ON b.google_place_id = v.google_place_id
     AND b.day_of_week = t.day_of_week
     AND b.hour = t.hour
    WHERE t.collection_mode = 'realtime'
      AND t.label_source = 'live'
      AND t.busyness_pct IS NOT NULL
      AND b.baseline > 0
      AND t.collected_at >= NOW() - ($1 || ' days')::interval
  ) r
  WHERE r.recency <= $2
  GROUP BY r.google_place_id
  ON CONFLICT (google_place_id) DO UPDATE SET
    offset_pct   = EXCLUDED.offset_pct,
    n_readings   = EXCLUDED.n_readings,
    window_start = EXCLUDED.window_start,
    updated_at   = EXCLUDED.updated_at
`;

// The serving path also refuses on age, so this is the second of two locks rather than
// the only one.
const PRUNE_SQL = `
  DELETE FROM ml_venue_recent_deviation
   WHERE updated_at < NOW() - ($1 || ' days')::interval
`;

// services/mlPredictor.js, with CROWD_NOWCAST_ENABLED=true, blends a venue's newest live
// reading from an hour before the one it is scoring into the served number.
const READINGS_KEPT = 3;
const READINGS_WINDOW_HOURS = 48;

const LATEST_READINGS_SQL = `
  WITH ranked AS (
    SELECT
      v.google_place_id,
      t.busyness_pct,
      t.observed_date,
      t.day_of_week,
      t.hour,
      t.collected_at,
      ROW_NUMBER() OVER (
        PARTITION BY v.google_place_id
        ORDER BY t.observed_date DESC, t.hour DESC, t.collected_at DESC
      ) AS recency
    FROM ml_training_data t
    JOIN ml_venues v ON v.id = t.venue_id
    JOIN ml_venue_baselines b
      ON b.google_place_id = v.google_place_id
     AND b.day_of_week = t.day_of_week
     AND b.hour = t.hour
    WHERE t.collection_mode = 'realtime'
      AND t.label_source = 'live'
      AND t.busyness_pct IS NOT NULL
      AND t.observed_date IS NOT NULL
      AND b.baseline > 0
      AND t.collected_at >= NOW() - make_interval(hours => $1::int)
  ),
  latest AS (
    SELECT
      google_place_id,
      jsonb_agg(
        jsonb_build_object(
          'v', busyness_pct,
          'd', to_char(observed_date, 'YYYY-MM-DD'),
          'dow', day_of_week,
          'h', hour,
          'at', collected_at
        ) ORDER BY recency
      ) AS readings
    FROM ranked
    WHERE recency <= $2::int
    GROUP BY google_place_id
  )
  UPDATE ml_venue_recent_deviation d
     SET recent_readings = l.readings
    FROM ml_venue_recent_deviation d0
    LEFT JOIN latest l ON l.google_place_id = d0.google_place_id
   WHERE d.google_place_id = d0.google_place_id
     AND d.recent_readings IS DISTINCT FROM l.readings
`;

// Each statement here runs in its own transaction with SET LOCAL, so it gets two minutes
// and the connection goes back to the pool with the API's 15 seconds unchanged.
const JOB_STATEMENT_TIMEOUT_MS = 120000;

// The rebuild starts near the end of the hour before (about :59), so the hour is read
// half an hour ahead.
const PLAN_HOUR_UTC = 7;

function planDue(now = new Date()) {
  return new Date(now.getTime() + 30 * 60000).getUTCHours() === PLAN_HOUR_UTC;
}

// The statement's own row count, read from its plan: EXPLAIN returns the plan in place of
// the count.
const isInitPlan = (p) => p['Parent Relationship'] === 'InitPlan' || p['Parent Relationship'] === 'SubPlan';

function rowCountOfPlan(top) {
  const root = top.Plan;
  if (root['Tuples Inserted'] !== undefined) return root['Tuples Inserted'] + (root['Conflicting Tuples'] || 0);
  const input = (root.Plans || []).find((p) => !isInitPlan(p));
  return input ? Math.round(input['Actual Rows'] * (input['Actual Loops'] || 1)) : 0;
}

const MB = (blocks) => Math.round(((blocks || 0) * 8192) / 1e6);

// One line: the statement's time, what it read, and its slowest steps.
const isCtePlan = (p) => isInitPlan(p) && (p['Subplan Name'] || '').startsWith('CTE ');

function describePlan(top) {
  const steps = [];
  const ms = (n) => (n['Actual Total Time'] || 0) * (n['Actual Loops'] || 1);
  const cteMs = new Map();
  (function findCtes(node) {
    if (isCtePlan(node)) cteMs.set(node['Subplan Name'].slice(4), ms(node));
    (node.Plans || []).forEach(findCtes);
  })(top.Plan);
  (function walk(node) {
    const loops = node['Actual Loops'] || 1;
    const kids = node.Plans || [];
    let below = kids.filter((k) => !isCtePlan(k)).reduce((s, k) => s + ms(k), 0);
    if (node['Node Type'] === 'CTE Scan' && cteMs.has(node['CTE Name'])) {
      below += cteMs.get(node['CTE Name']);
      cteMs.delete(node['CTE Name']);
    }
    steps.push({ node, ms: Math.max(0, (node['Actual Total Time'] || 0) * loops - below), rows: Math.round((node['Actual Rows'] || 0) * loops) });
    kids.forEach(walk);
  })(top.Plan);
  const all = steps.reduce((s, x) => s + x.ms, 0) || 1;
  const name = ({ node: n }) => n['Node Type']
    + (n['Index Name'] ? ` using ${n['Index Name']}` : '')
    + (n['Relation Name'] ? ` on ${n['Relation Name']}` : '')
    + (n['CTE Name'] ? ` on ${n['CTE Name']}` : '')
    + (n['Sort Space Type'] === 'Disk' ? `, spilled ${Math.round((n['Sort Space Used'] || 0) / 1000)} MB` : '');
  const slowest = steps.filter((x) => x.ms / all >= 0.05).sort((a, b) => b.ms - a.ms).slice(0, 4)
    .map((x) => `${name(x)} ${(x.ms / 1000).toFixed(1)}s (${Math.round((100 * x.ms) / all)}%, ${x.rows.toLocaleString('en-US')} rows)`);
  const r = top.Plan;
  return `${((top['Execution Time'] || 0) / 1000).toFixed(1)}s; from disk ${MB(r['Shared Read Blocks'])} MB, `
    + `from cache ${MB(r['Shared Hit Blocks'])} MB, temp files ${MB(r['Temp Written Blocks'])} MB; `
    + `slowest steps: ${slowest.join('; ') || 'none over 5%'}`;
}

// The recent readings statement looked up each of its 191,709 readings' curves one at a
// time in the curve table's primary key: 22.8 s of 32.3 s, 1,848 MB from disk.
const OFFSET_READINGS_SETTINGS = ['SET LOCAL enable_nestloop = off'];
const RECENT_READINGS_SETTINGS = ['SET LOCAL enable_nestloop = off'];

async function jobQuery(sql, params, { plan = false, settings = [] } = {}) {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${JOB_STATEMENT_TIMEOUT_MS}`);
    for (const setting of settings) await client.query(setting);
    const res = await client.query(plan ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}` : sql, params);
    await client.query('COMMIT');
    if (!plan) return res;
    const doc = res.rows[0]['QUERY PLAN'];
    const top = (typeof doc === 'string' ? JSON.parse(doc) : doc)[0];
    return { rowCount: rowCountOfPlan(top), plan: describePlan(top) };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { broken = true; });
    throw err;
  } finally {
    // A connection whose ROLLBACK failed is not one to hand back to the pool.
    client.release(broken || undefined);
  }
}

// `quiet` leaves the failure line to the caller: buildRecentDeviation runs this
// before the offsets (below) and only knows afterwards which line to write.
async function storeLatestReadings({ windowHours = READINGS_WINDOW_HOURS, keep = READINGS_KEPT, plan = false, offsetStored = true, quiet = false } = {}) {
  try {
    const res = await jobQuery(LATEST_READINGS_SQL, [windowHours, keep], { plan, settings: RECENT_READINGS_SETTINGS });
    return { updated: res.rowCount, error: null, plan: res.plan || null };
  } catch (err) {
    if (!quiet) logReadingsFailure(offsetStored, err.message);
    return { updated: null, error: err.message, plan: null };
  }
}

function logReadingsFailure(offsetStored, message) {
  console.error(`[ML:Deviation] Recent readings not stored (${offsetStored ? 'the offset was' : 'nor was the offset'}):`, message);
}

// OFFSET_READINGS_SLACK equals mlPredictor's (__tests__/mlServeModes.test.js pins the
// two).
const OFFSET_READINGS_SLACK = 4;

// The window's rows come first, in a MATERIALIZED step of their own, for the
// planner's sake only: "THE OFFSET READINGS STATEMENT AGAIN" above says why.
const OFFSET_READINGS_SQL = `
  WITH win AS MATERIALIZED (
    SELECT t.venue_id, t.busyness_pct, t.observed_date, t.day_of_week, t.hour, t.collected_at
      FROM ml_training_data t
     WHERE t.collection_mode = 'realtime'
       AND t.label_source = 'live'
       AND t.busyness_pct IS NOT NULL
       AND t.collected_at >= NOW() - ($1 || ' days')::interval
  ),
  ranked AS (
    SELECT
      v.google_place_id,
      t.busyness_pct - b.baseline AS deviation,
      t.observed_date,
      t.hour,
      ROW_NUMBER() OVER (
        PARTITION BY v.google_place_id
        ORDER BY t.observed_date DESC, t.hour DESC, t.collected_at DESC
      ) AS recency
    FROM win t
    JOIN ml_venues v ON v.id = t.venue_id
    JOIN ml_venue_baselines b
      ON b.google_place_id = v.google_place_id
     AND b.day_of_week = t.day_of_week
     AND b.hour = t.hour
    WHERE t.observed_date IS NOT NULL
      AND b.baseline > 0
  ),
  latest AS (
    SELECT
      google_place_id,
      jsonb_agg(
        jsonb_build_object(
          'dev', deviation,
          'd', to_char(observed_date, 'YYYY-MM-DD'),
          'h', hour
        ) ORDER BY recency
      ) AS readings
    FROM ranked
    WHERE recency <= $2::int
    GROUP BY google_place_id
  )
  UPDATE ml_venue_recent_deviation d
     SET offset_readings = l.readings
    FROM ml_venue_recent_deviation d0
    LEFT JOIN latest l ON l.google_place_id = d0.google_place_id
   WHERE d.google_place_id = d0.google_place_id
     AND d.offset_readings IS DISTINCT FROM l.readings
`;

async function storeOffsetReadings({ windowDays = WINDOW_DAYS, keep = MAX_READINGS + OFFSET_READINGS_SLACK, plan = false, offsetStored = true } = {}) {
  try {
    const res = await jobQuery(OFFSET_READINGS_SQL, [windowDays, keep], { plan, settings: OFFSET_READINGS_SETTINGS });
    return { updated: res.rowCount, error: null, plan: res.plan || null };
  } catch (err) {
    console.error(`[ML:Deviation] Offset readings not stored (${offsetStored ? 'the offset was' : 'nor was the offset'}):`, err.message);
    return { updated: null, error: err.message, plan: null };
  }
}

// What a run whose offset statement failed still stored, for the error it ends with.
function readingsOutcome(readings, offsetReadings) {
  const said = (name, r) => (r.error ? `${name} were not stored either` : `${name} were stored (${r.updated} venue rows changed)`);
  return `${said('the nowcast\'s readings', readings)}, and ${said('the offset readings', offsetReadings)}`;
}

// statementSeconds carries each of the three, and the collector's hourly line prints
// them.
async function buildRecentDeviation({ windowDays = WINDOW_DAYS, maxReadings = MAX_READINGS, plan = false } = {}) {
  const t0 = Date.now();
  const readings = await storeLatestReadings({ plan, quiet: true });
  const t1 = Date.now();
  let written = null;
  let offsetFailure = null;
  try {
    written = await jobQuery(UPSERT_SQL, [windowDays, maxReadings], { plan });
  } catch (err) {
    offsetFailure = err;
  }
  const t2 = Date.now();
  const offsetStored = !offsetFailure;
  if (readings.error) logReadingsFailure(offsetStored, readings.error);
  const offsetReadings = await storeOffsetReadings({ windowDays, keep: maxReadings + OFFSET_READINGS_SLACK, plan, offsetStored });
  const t3 = Date.now();
  if (offsetFailure) {
    offsetFailure.message = `${offsetFailure.message}; the offsets were not rebuilt, and ${readingsOutcome(readings, offsetReadings)}`;
    throw offsetFailure;
  }
  const pruned = await pool.query(PRUNE_SQL, [windowDays * 2]);
  return {
    written: written.rowCount,
    pruned: pruned.rowCount,
    readings,
    offsetReadings,
    seconds: (Date.now() - t0) / 1000,
    statementSeconds: {
      offset: (t2 - t1) / 1000,
      recentReadings: (t1 - t0) / 1000,
      offsetReadings: (t3 - t2) / 1000,
    },
    plans: plan
      ? { offsets: written.plan, 'recent readings': readings.plan, 'offset readings': offsetReadings.plan }
      : null,
  };
}

// The three statement times as the collector's line and main() print them.
function describeStatementSeconds({ offset, recentReadings, offsetReadings }) {
  return `offsets ${offset.toFixed(1)}s, recent readings ${recentReadings.toFixed(1)}s, `
    + `offset readings ${offsetReadings.toFixed(1)}s`;
}

async function main() {
  const t0 = Date.now();
  const { written, pruned, readings, offsetReadings, statementSeconds } = await buildRecentDeviation();

  const { rows } = await pool.query(`
    SELECT COUNT(*)::int                                    AS venues,
           COUNT(*) FILTER (WHERE n_readings >= 2)::int     AS usable,
           ROUND(AVG(offset_pct)::numeric, 2)               AS mean_offset,
           ROUND(MIN(offset_pct)::numeric, 1)               AS min_offset,
           ROUND(MAX(offset_pct)::numeric, 1)               AS max_offset
      FROM ml_venue_recent_deviation`);
  const s = rows[0] || {};

  console.log(`[ML:Deviation] ${written} venues written, ${pruned} stale rows pruned `
    + `in ${((Date.now() - t0) / 1000).toFixed(1)}s (${describeStatementSeconds(statementSeconds)}).`);
  console.log(`[ML:Deviation] ${s.venues} venues hold an offset, ${s.usable} of them with `
    + `at least two readings (the floor the serving path requires). `
    + `Offset mean ${s.mean_offset}, range ${s.min_offset} to ${s.max_offset}.`);
  console.log('[ML:Deviation] A venue with fewer than two readings is recorded but not '
    + 'served: one reading is an anecdote, not a level.');
  console.log(readings.error
    ? `[ML:Deviation] Recent readings for the nowcast were not stored: ${readings.error}`
    : `[ML:Deviation] Recent readings for the nowcast: ${readings.updated} venue rows changed.`);
  console.log(offsetReadings.error
    ? `[ML:Deviation] Offset readings for the switched offset were not stored: ${offsetReadings.error}`
    : `[ML:Deviation] Offset readings for the switched offset: ${offsetReadings.updated} venue rows changed.`);
}

if (require.main === module) {
  main()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[ML:Deviation] FAILED:', err.message);
      pool.end().finally(() => process.exit(1));
    });
}

module.exports = {
  buildRecentDeviation,
  storeLatestReadings,
  storeOffsetReadings,
  describeStatementSeconds,
  planDue,
  describePlan,
  rowCountOfPlan,
  PLAN_HOUR_UTC,
  OFFSET_READINGS_SETTINGS,
  RECENT_READINGS_SETTINGS,
  WINDOW_DAYS,
  MAX_READINGS,
  READINGS_KEPT,
  READINGS_WINDOW_HOURS,
  OFFSET_READINGS_SLACK,
  JOB_STATEMENT_TIMEOUT_MS,
};
