const { Pool } = require('pg');

// A terminal that has only the PG* variables works too. An explicit PGSSLMODE wins, as in
// config/database.js; without one, TLS with Railway's self-signed certificate.
function corpusPool(options = {}) {
  const env = process.env;
  if (!env.DATABASE_URL && env.PGHOST) {
    env.DATABASE_URL = `postgresql://${encodeURIComponent(env.PGUSER || 'postgres')}:${encodeURIComponent(env.PGPASSWORD || '')}@${env.PGHOST}:`
      + `${env.PGPORT || 5432}/${env.PGDATABASE || 'railway'}`;
  }
  return new Pool({
    connectionString: env.DATABASE_URL,
    ssl: env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
    ...options,
  });
}

module.exports = { corpusPool };
