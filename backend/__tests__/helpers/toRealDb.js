'use strict';
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const EP = require('embedded-postgres');
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./embeddedPgPort');
const { removeTempDir } = require('./removeTempDir');
const { requests } = require('./toServe');

const DB_NAME = 'flock_test';

// Call this before requiring anything that loads config/database or backend/.env.
function realDb(suite) {
  const port = pickEmbeddedPgPort(suite);
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/${DB_NAME}`;
  const dataDir = path.join(os.tmpdir(), `flock-${suite}-pg-${Date.now()}`);
  process.env.DATABASE_URL = url;
  process.env.PGSSLMODE = 'disable';
  for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
  let pg;
  let server;

  async function open() {
    pg = createEmbeddedPostgres(EP.default || EP, { suite, port, databaseDir: dataDir });
    await startEmbeddedPostgres(pg);
    await pg.createDatabase(DB_NAME);
  }

  // The app's own pool, on a fully migrated database.
  async function start() {
    await open();
    const pool = require('../../config/database');
    await require('../../db/migrate').migrate(pool);
    return pool;
  }

  async function serve(app) {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    db.base = `http://127.0.0.1:${server.address().port}`;
    return db.base;
  }

  async function stop(pool) {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool?.end().catch(() => {});
    await pg?.stop().catch(() => {});
    removeTempDir(dataDir, suite);
  }

  const db = requests({ port, url, base: null, open, start, serve, stop });
  return db;
}

module.exports = { realDb };
