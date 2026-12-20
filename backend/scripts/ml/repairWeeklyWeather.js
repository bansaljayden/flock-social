// Clear the fabricated weather from typical-week rows.

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const { Pool } = require('pg');

if (!process.env.DATABASE_URL && process.env.PGHOST) {
  const host = process.env.PGHOST;
  const port = process.env.PGPORT || 5432;
  const user = process.env.PGUSER || 'postgres';
  const pass = process.env.PGPASSWORD || '';
  const db = process.env.PGDATABASE || 'railway';
  process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
});

// `collection_mode = 'weekly'` is the whole safety argument: realtime rows carry a real
// reading taken at the time of a real observation and must keep it.
const WEEKLY_WITH_WEATHER = `
  collection_mode = 'weekly'
    AND (temperature IS NOT NULL
      OR humidity IS NOT NULL
      OR wind_speed IS NOT NULL
      OR weather_condition IS NOT NULL
      OR weather_condition_code IS NOT NULL
      OR is_raining IS NOT NULL)`;

const BATCH = 50000;

async function main() {
  const commit = process.argv.includes('--commit');

  const { rows: before } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM ml_training_data WHERE ${WEEKLY_WITH_WEATHER}`
  );
  console.log(`[Repair] ${before[0].n} weekly rows carry a weather reading they cannot have.`);

  // Said out loud because it is the guard that makes this safe to run.
  const { rows: safe } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM ml_training_data
      WHERE collection_mode <> 'weekly' AND temperature IS NOT NULL`
  );
  console.log(`[Repair] ${safe[0].n} non-weekly rows carry weather and are OUT OF SCOPE.`);

  if (before[0].n === 0) {
    console.log('[Repair] Nothing to do.');
    return pool.end();
  }
  if (!commit) {
    console.log('[Repair] Report only. Re-run with --commit to clear those six columns.');
    return pool.end();
  }

  let total = 0;
  for (;;) {
    const res = await pool.query(`
      UPDATE ml_training_data
         SET temperature = NULL,
             humidity = NULL,
             wind_speed = NULL,
             weather_condition = NULL,
             weather_condition_code = NULL,
             is_raining = NULL
       WHERE id IN (
         SELECT id FROM ml_training_data
          WHERE ${WEEKLY_WITH_WEATHER}
          ORDER BY id
          LIMIT ${BATCH}
       )`);
    if (res.rowCount === 0) break;
    total += res.rowCount;
    console.log(`[Repair] ${total} rows cleared...`);
  }
  console.log(`[Repair] Done. ${total} rows cleared.`);

  const { rows: after } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM ml_training_data WHERE ${WEEKLY_WITH_WEATHER}`
  );
  console.log(`[Repair] Remaining: ${after[0].n} (expected 0).`);
  return pool.end();
}

main().catch((err) => {
  console.error('[Repair] Fatal:', err.message);
  pool.end();
  process.exitCode = 1;
});
