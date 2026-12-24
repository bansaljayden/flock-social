'use strict';
const os = require('node:os');
const path = require('node:path');
const EP = require('embedded-postgres');
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./embeddedPgPort');
const { removeTempDir } = require('./removeTempDir');

// Call this before anything loads config/database, which reads DATABASE_URL as it loads.
module.exports = function realDb(suite) {
  const port = pickEmbeddedPgPort(suite);
  const databaseDir = path.join(os.tmpdir(), `flock-${suite}-pg-${Date.now()}`);
  for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT', 'FIREBASE_SERVICE_ACCOUNT', 'RESEND_API_KEY']) {
    delete process.env[k];
  }
  process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${port}/flock_test`;
  process.env.PGSSLMODE = 'disable';
  process.env.NODE_ENV = 'test';

  let pg;
  let pool;
  return {
    async start() {
      pg = createEmbeddedPostgres(EP.default || EP, { suite, port, databaseDir });
      await startEmbeddedPostgres(pg);
      await pg.createDatabase('flock_test');
      pool = require('../../config/database');
      await require('../../db/migrate').migrate(pool);
      return pool;
    },
    async stop(server) {
      if (server) await new Promise((resolve) => server.close(resolve));
      await pool?.end().catch(() => {});
      await pg?.stop().catch(() => {});
      removeTempDir(databaseDir, suite);
    },
  };
};
