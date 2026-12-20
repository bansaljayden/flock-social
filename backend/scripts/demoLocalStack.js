// Embedded Postgres + seeded demo data, for screenshots.

const path = require('path');
const os = require('os');
const fs = require('fs');
const bcrypt = require('bcrypt');
const { Pool } = require('pg');
const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('../__tests__/helpers/embeddedPgPort');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

async function main() {
  const port = pickEmbeddedPgPort('demoLocalStack');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-demo-pg-'));
  const pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'demoLocalStack', port, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;

  process.env.DATABASE_URL = url;
  delete process.env.PGHOST;
  const { migrate } = require('../db/migrate');
  const pool = new Pool({ connectionString: url });
  await migrate(pool);

  const password = process.env.DEMO_PASSWORD
    || require('crypto').randomBytes(9).toString('base64url');
  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO users (email, password, name, email_verified, terms_accepted_at, date_of_birth)
     VALUES ($1, $2, $3, true, NOW(), '2004-01-15')
     ON CONFLICT (email) DO NOTHING`,
    ['demo@localhost.test', hash, 'Demo User']
  );
  console.log(`[demo] login: demo@localhost.test / ${password}`);

  // Today's REAL schedule, verbatim from production ml_sports_events.
  const gamesArg = process.argv.find((a) => a.startsWith('--games-file='));
  if (gamesArg) {
    const games = JSON.parse(fs.readFileSync(gamesArg.split('=').slice(1).join('='), 'utf8'));
    for (const g of games) {
      await pool.query(
        `INSERT INTO ml_sports_events
           (sportsdb_event_id, league, season, team_key, is_home, opponent,
            event_utc, event_local_date, event_local_time, venue_name, venue_lat, venue_lon, raw_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (sportsdb_event_id) DO NOTHING`,
        [g.sportsdb_event_id, g.league, g.season, g.team_key, g.is_home, g.opponent,
         g.event_utc, g.event_local_date, g.event_local_time, g.venue_name, g.venue_lat, g.venue_lon, g.raw_status]
      );
    }
    console.log(`[demo] seeded ${games.length} real game rows`);
  }

  await pool.end();
  console.log(`DEMO_DB_READY ${url}`);
  // Hold the postgres open until killed.
  await new Promise(() => {});
}

main().catch((err) => {
  console.error('[demo] fatal:', err);
  process.exit(1);
});
