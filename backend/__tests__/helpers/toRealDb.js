'use strict';
const fs = require('node:fs');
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

// Runs a migration as db/migrate does in @noTransaction mode: each statement on its own,
// on one connection.
async function runStatements(pool, file) {
  const { splitStatements } = require('../../db/migrate');
  const client = await pool.connect();
  try {
    for (const stmt of splitStatements(fs.readFileSync(file, 'utf8'))) await client.query(stmt);
  } finally {
    client.release(true);
  }
}

// What `fn` returns once it is truthy, or null after `timeoutMs`.
async function pollUntil(fn, timeoutMs, everyMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

module.exports = { realDb, runStatements, pollUntil };
