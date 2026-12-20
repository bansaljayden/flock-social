// WHAT WENT WRONG. BestTime's venue search answers with a BestTime venue id and
// no Google place id, so scripts/ml/discoverBestTime.js built one —
// `bt_${venue.venue_id}` — and upserted `ON CONFLICT (google_place_id)`.
//
// The realtime rows are deleted rather than moved onto the keeper, unlike an
// orphan's, and the reason is the context columns. A realtime row carries
// weather, the nearest event, the venue's category and rating, all resolved
// from the rival's coordinates and record at collection time. Its busyness is
// the keeper's reading but the rest of the row describes another place, and
// two Google places sharing an id can be a chain's two addresses across a
// city. A moved row would pair the keeper's label with another venue's
// features. The keeper was in the same sweeps (same city, same active flag,
// same id) and holds its own row for each observation, so nothing is lost
// that the keeper does not already have.
//
//   node scripts/ml/repairBestTimeDiscoveredVenues.js            (report only)
//   node scripts/ml/repairBestTimeDiscoveredVenues.js --commit   (write)

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const { Pool } = require('pg');
const { withCorpusWriteLock } = require('./config');

if (!process.env.DATABASE_URL && process.env.PGHOST) {
  const host = process.env.PGHOST;
  const port = process.env.PGPORT || 5432;
  const user = process.env.PGUSER || 'postgres';
  const pass = process.env.PGPASSWORD || '';
  const db = process.env.PGDATABASE || 'railway';
  process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
}

const pool = new Pool({
  // A stalled connect must fail, not hang.
  connectionTimeoutMillis: 20000,
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
});

const VENUE_ID_INDEX = 'ml_venues_besttime_venue_id_uniq';

// Stated once and reused by every statement below, so the report and the writes cannot
// disagree about what a pseudo row is.
const IS_PSEUDO = `google_place_id LIKE 'bt\\_%' ESCAPE '\\'`;

// Rows per phase-2 batch. ml_training_data is 3.9M rows on a database an hourly
// cron is also using, so nothing here takes a long lock.
const BATCH = 25000;

const GROUPS_SQL = `
  SELECT besttime_venue_id, COUNT(*)::int AS n
    FROM ml_venues
   WHERE besttime_venue_id IS NOT NULL
   GROUP BY besttime_venue_id
  HAVING COUNT(*) > 1
   ORDER BY besttime_venue_id`;

// The keeper rule, in one ORDER BY so it is a total order and the report and
// the write cannot pick different rows:
//   1. a real Google place id beats a pseudo one, always. That is the whole
//      point: the surviving row is the one that can be looked up, enriched,
//      rated and served.
const GROUP_ROWS_SQL = `
  SELECT v.id, v.google_place_id, v.name, v.city, v.is_active,
         v.venue_category, v.price_level, v.rating, v.review_count,
         v.last_collected_at,
         (${IS_PSEUDO}) AS is_pseudo,
         (SELECT COUNT(*)::int FROM ml_training_data t WHERE t.venue_id = v.id) AS rows_total,
         (SELECT COUNT(*)::int FROM ml_training_data t
           WHERE t.venue_id = v.id AND t.collection_mode = 'weekly') AS rows_weekly
    FROM ml_venues v
   WHERE v.besttime_venue_id = $1
   ORDER BY is_pseudo ASC,
            rows_weekly DESC,
            v.review_count DESC NULLS LAST,
            v.last_collected_at DESC NULLS LAST,
            v.id ASC`;

// The merge, one orphan at a time, inside the caller's transaction.
const COLLAPSE_WEEKLY_SQL = `
  WITH cand AS (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY day_of_week, hour
             ORDER BY collected_at DESC NULLS LAST,
                      besttime_epoch DESC NULLS LAST,
                      id DESC) AS rn
      FROM ml_training_data
     WHERE venue_id IN ($1, $2)
       AND collection_mode = 'weekly'
       AND hour_axis = 'venue_local'
  )
  DELETE FROM ml_training_data t
   USING cand
   WHERE t.id = cand.id AND cand.rn > 1`;

const COLLAPSE_REALTIME_SQL = `
  WITH cand AS (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY day_of_week, hour, observed_date
             ORDER BY collected_at DESC NULLS LAST,
                      besttime_epoch DESC NULLS LAST,
                      id DESC) AS rn
      FROM ml_training_data
     WHERE venue_id IN ($1, $2)
       AND collection_mode = 'realtime'
       AND observed_date IS NOT NULL
  )
  DELETE FROM ml_training_data t
   USING cand
   WHERE t.id = cand.id AND cand.rn > 1`;

// Moved AND relabelled in one statement.
const MOVE_ROWS_SQL = `
  UPDATE ml_training_data t
     SET venue_id       = k.id,
         venue_category = k.venue_category,
         price_level    = k.price_level,
         rating         = k.rating,
         review_count   = k.review_count
    FROM ml_venues k
   WHERE k.id = $1 AND t.venue_id = $2`;

// The keeper's last_collected_at, once the orphans' rows are its own. It is
// a claim about the newest weekly row the venue holds, and collectWeekly
// --order=stalest reads it instead of the rows: a keeper whose stamp predates
// the week an orphan brought (discoverBestTime.js wrote those weeks and
// stamped neither row) is put ahead of venues whose curves are older than the
// one it now holds. GREATEST keeps a stamp that is already later. GROUP BY
// because an ungrouped MAX(collected_at) can be planned as a backward walk of
// idx_ml_training_collected, past every newer row in the corpus.
const RESTAMP_KEEPER_SQL = `
  UPDATE ml_venues k
     SET last_collected_at = GREATEST(k.last_collected_at, w.newest)
    FROM (SELECT venue_id, MAX(collected_at) AS newest
            FROM ml_training_data
           WHERE venue_id = $1 AND collection_mode = 'weekly'
           GROUP BY venue_id) w
   WHERE k.id = w.venue_id`;

// ml_venue_baselines is keyed on google_place_id, not venue_id, so the FK cascade that
// clears ml_training_data does not reach it.
const DROP_BASELINES_SQL = 'DELETE FROM ml_venue_baselines WHERE google_place_id = $1';

// A rival's training rows: the keeper's data under another name, per the header.
const DROP_RIVAL_ROWS_SQL = `
  DELETE FROM ml_training_data
   WHERE venue_id = $1
     AND collection_mode IN ('weekly', 'realtime')
  RETURNING collection_mode`;

// Only the half buildBaselines.js owns.
const DROP_RIVAL_BASELINES_SQL =
  "DELETE FROM ml_venue_baselines WHERE google_place_id = $1 AND source = 'collected'";

const PHASE2_SCOPE = `
  ml_training_data t
   WHERE t.review_count = 0
     AND EXISTS (
       SELECT 1 FROM ml_venues v
        WHERE v.id = t.venue_id AND ${IS_PSEUDO}
     )`;

function fmtRow(r) {
  return `      ml_venues ${r.id} ${r.is_pseudo ? '[pseudo]' : '[google] '} `
    + `${r.google_place_id} "${r.name}" ${r.city}`
    + `${r.is_active ? '' : ' (inactive)'} `
    + `cat=${r.venue_category} rating=${r.rating ?? 'null'} reviews=${r.review_count ?? 'null'} `
    + `rows=${r.rows_total} (${r.rows_weekly} weekly)`;
}

async function loadGroups() {
  const { rows: groups } = await pool.query(GROUPS_SQL);
  const out = [];
  for (const g of groups) {
    const { rows } = await pool.query(GROUP_ROWS_SQL, [g.besttime_venue_id]);
    const keeper = rows[0];
    out.push({
      besttimeVenueId: g.besttime_venue_id,
      rows,
      keeper,
      orphans: rows.slice(1).filter((r) => r.is_pseudo),
      rivals: rows.slice(1).filter((r) => !r.is_pseudo),
    });
  }
  return out;
}

async function report(groups) {
  const merges = groups.filter((g) => g.orphans.length > 0);
  const contested = groups.filter((g) => g.rivals.length > 0);
  const orphanRows = merges.reduce((n, g) => n + g.orphans.length, 0);
  const rivalRows = contested.reduce((n, g) => n + g.rivals.length, 0);

  console.log(`[Repair] ${groups.length} BestTime venue ids are held by more than one ml_venues row.`);
  console.log(`[Repair] PHASE 1a: ${merges.length} groups hold ${orphanRows} pseudo rows that will be MERGED into the row keeping the Google identity.`);
  console.log(`[Repair] PHASE 1b: ${contested.length} groups hold ${rivalRows} further REAL Google places sharing one BestTime venue. The venue rows stay; the mapping, the training rows bought with it and the collected baselines built from them go.`);

  for (const g of merges.slice(0, 5)) {
    console.log(`  ${g.besttimeVenueId}`);
    console.log(`    KEEP  ${fmtRow(g.keeper).trim()}`);
    for (const o of g.orphans) console.log(`    MERGE ${fmtRow(o).trim()}`);
  }
  if (merges.length > 5) console.log(`  ... and ${merges.length - 5} more merge groups.`);

  for (const g of contested) {
    console.log(`  ${g.besttimeVenueId}  [two Google places, one BestTime venue]`);
    console.log(`    KEEP    ${fmtRow(g.keeper).trim()}`);
    for (const r of g.rivals) console.log(`    UNMAP   ${fmtRow(r).trim()}`);
  }

  const { rows: [p2] } = await pool.query(`SELECT COUNT(*)::int AS n FROM ${PHASE2_SCOPE}`);
  console.log(`[Repair] PHASE 2: ${p2.n} training rows carry review_count = 0 copied from a venue nobody ever asked Google about.`);
}

// One group, one transaction, under the corpus write lock from its first statement.
async function mergeGroup(g) {
  await withCorpusWriteLock(pool, async (client) => {
    for (const orphan of g.orphans) {
      await client.query(COLLAPSE_WEEKLY_SQL, [g.keeper.id, orphan.id]);
      await client.query(COLLAPSE_REALTIME_SQL, [g.keeper.id, orphan.id]);
      const moved = await client.query(MOVE_ROWS_SQL, [g.keeper.id, orphan.id]);
      await client.query(DROP_BASELINES_SQL, [orphan.google_place_id]);
      await client.query('DELETE FROM ml_venues WHERE id = $1', [orphan.id]);
      g.movedRows = (g.movedRows || 0) + moved.rowCount;
    }
    if (g.orphans.length > 0) {
      await client.query(RESTAMP_KEEPER_SQL, [g.keeper.id]);
    }
    for (const rival of g.rivals) {
      // The venue row is NOT deleted: it keeps its Google identity and its coordinates
      // and stops claiming a BestTime venue another row also claims.
      const dropped = await client.query(DROP_RIVAL_ROWS_SQL, [rival.id]);
      for (const r of dropped.rows) {
        if (r.collection_mode === 'weekly') g.rivalWeeklyDropped = (g.rivalWeeklyDropped || 0) + 1;
        else g.rivalRealtimeDropped = (g.rivalRealtimeDropped || 0) + 1;
      }
      const baselines = await client.query(DROP_RIVAL_BASELINES_SQL, [rival.google_place_id]);
      g.rivalBaselinesDropped = (g.rivalBaselinesDropped || 0) + baselines.rowCount;
      await client.query(
        `UPDATE ml_venues
            SET besttime_venue_id = NULL,
                besttime_status = 'duplicate',
                besttime_attempted_at = COALESCE(besttime_attempted_at, NOW()),
                last_collected_at = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [rival.id]
      );
    }
  });
}

async function phase2() {
  let total = 0;
  for (;;) {
    // Under the lock the two cannot interleave, and the collector re-reads review_count
    // inside its locked write.
    const res = await withCorpusWriteLock(pool, (client) => client.query(`
      UPDATE ml_training_data
         SET review_count = NULL
       WHERE id IN (
         SELECT t.id FROM ${PHASE2_SCOPE}
          ORDER BY t.id
          LIMIT ${BATCH}
       )`));
    if (res.rowCount === 0) break;
    total += res.rowCount;
    console.log(`[Repair] phase 2: ${total} training rows cleared...`);
  }
  return total;
}

// What the catalog says about the index under our name, or null when there is none.
async function indexState() {
  const { rows } = await pool.query(
    `SELECT i.indisvalid, i.indisunique,
            pg_get_expr(i.indpred, i.indrelid) AS predicate,
            pg_get_indexdef(i.indexrelid) AS def,
            ARRAY(
              SELECT a.attname::text
                FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
               ORDER BY k.ord
            ) AS columns
       FROM pg_class c
       JOIN pg_index i ON i.indexrelid = c.oid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1`,
    [VENUE_ID_INDEX]
  );
  return rows[0] || null;
}

// The hard assertion, as a list of what is wrong so the log can name all of it
// at once. Empty means the index is exactly what migration 060 describes.
function indexProblems(ix) {
  if (!ix) return ['it does not exist'];
  const problems = [];
  if (ix.indisunique !== true) problems.push('it is not UNIQUE');
  if (!Array.isArray(ix.columns) || ix.columns.length !== 1 || ix.columns[0] !== 'besttime_venue_id') {
    problems.push(`its key is (${(ix.columns || []).join(', ')}) rather than (besttime_venue_id)`);
  }
  const predicate = String(ix.predicate || '').replace(/[()\s]+/g, ' ').trim().toLowerCase();
  if (predicate !== 'besttime_venue_id is not null') {
    problems.push(`its predicate is ${ix.predicate ? `"${ix.predicate}"` : 'absent'} rather than "besttime_venue_id IS NOT NULL"`);
  }
  if (ix.indisvalid !== true) problems.push('it is INVALID (enforced on every insert, ignored by the planner)');
  return problems;
}

async function buildIndex() {
  const { rows: left } = await pool.query(GROUPS_SQL);
  if (left.length > 0) {
    console.error(`[Repair] ${left.length} duplicate groups remain; NOT building ${VENUE_ID_INDEX}.`);
    return false;
  }

  const before = await indexState();
  if (before && before.indisvalid === false) {
    console.warn(`[Repair] ${VENUE_ID_INDEX} exists but is INVALID, left by a build that died partway. Dropping it before rebuilding.`);
    await pool.query(`DROP INDEX CONCURRENTLY IF EXISTS ${VENUE_ID_INDEX}`);
  }

  // CONCURRENTLY here and plainly in migration 060, which is a build strategy and not a
  // different index: same name, same column, same predicate.
  try {
    await pool.query(
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${VENUE_ID_INDEX}
         ON ml_venues (besttime_venue_id)
         WHERE besttime_venue_id IS NOT NULL`
    );
  } catch (err) {
    console.error(`[Repair] CREATE INDEX CONCURRENTLY failed: ${err.message}`);
  }

  const after = await indexState();
  const problems = indexProblems(after);
  if (problems.length > 0) {
    console.error(`[Repair] ${VENUE_ID_INDEX} is NOT in place after the build: ${problems.join('; ')}.`);
    if (after) console.error(`[Repair] Catalog definition: ${after.def}`);
    console.error('[Repair] Re-run this script once the cause is understood; an invalid leftover is dropped and rebuilt automatically, anything else is left for a human.');
    return false;
  }
  console.log(`[Repair] ${VENUE_ID_INDEX} is built: unique, on (besttime_venue_id), WHERE besttime_venue_id IS NOT NULL, valid.`);
  return true;
}

async function main() {
  const commit = process.argv.includes('--commit');
  const groups = await loadGroups();
  await report(groups);

  if (!commit) {
    console.log('[Repair] Report only. Re-run with --commit to merge these groups, clear the fabricated review counts and build the unique index.');
    return pool.end();
  }

  let merged = 0;
  let unmapped = 0;
  let movedRows = 0;
  let rivalWeekly = 0;
  let rivalRealtime = 0;
  let rivalBaselines = 0;
  for (const g of groups) {
    await mergeGroup(g);
    merged += g.orphans.length;
    unmapped += g.rivals.length;
    movedRows += g.movedRows || 0;
    rivalWeekly += g.rivalWeeklyDropped || 0;
    rivalRealtime += g.rivalRealtimeDropped || 0;
    rivalBaselines += g.rivalBaselinesDropped || 0;
    if ((merged + unmapped) % 100 === 0) {
      console.log(`[Repair] phase 1: ${merged} pseudo rows merged, ${unmapped} rows unmapped...`);
    }
  }
  console.log(`[Repair] phase 1 done. ${merged} pseudo rows merged (${movedRows} training rows moved onto their keeper), `
    + `${unmapped} real rows unmapped (${rivalWeekly} weekly rows, ${rivalRealtime} realtime rows and `
    + `${rivalBaselines} collected baseline slots removed from them as the keeper's data under another name).`);

  const cleared = await phase2();
  console.log(`[Repair] phase 2 done. ${cleared} training rows cleared.`);

  const { rows: after } = await pool.query(GROUPS_SQL);
  console.log(`[Repair] Remaining duplicate groups: ${after.length} (expected 0).`);

  // The index is the point of the whole run, so its absence is the exit code.
  const built = await buildIndex();
  if (!built) {
    console.error(`[Repair] FAILED: ${VENUE_ID_INDEX} is not in place. The merges above are committed and will not be redone; `
      + 'discoverBestTime.js keeps refusing to run and collectWeekly.js keeps checking the table by hand until it is.');
    process.exitCode = 1;
    return pool.end();
  }
  console.log('[Repair] Next: node scripts/ml/buildBaselines.js, then node scripts/ml/train/export_training_data.js.');
  return pool.end();
}

main().catch((err) => {
  console.error('[Repair] Fatal:', err.message);
  pool.end();
  process.exitCode = 1;
});
