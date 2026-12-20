const { Pool } = require('pg');
const { preparedName, retirePrepared } = require('../db/prepared');

// An explicit PGSSLMODE always wins. Without one, production uses TLS and accepts a
// self-signed certificate (Railway's public proxy). Railway's internal host has no TLS, so
// running on the PG* variables alone needs PGSSLMODE=disable.
const SSLMODE = String(process.env.PGSSLMODE || '').toLowerCase();
const sslConfig = SSLMODE
  ? (SSLMODE === 'disable' ? false : { rejectUnauthorized: false })
  : (process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // flocks.event_time, flocks.updated_at and the rest of database/schema.sql
  // are naive TIMESTAMP columns holding UTC wall-clock, and every sweep
  // (services/flockSweep.js, services/reconfirmSweep.js) and window test
  // (utils/reconfirm.js) compares them against NOW() AT TIME ZONE 'UTC',
  // while NOW() written INTO one of them is converted through the session's
  // TimeZone. That was only ever right because the server's default zone
  // was UTC, which is a fact about a hosting image and not about this code.
  options: '-c TimeZone=UTC',
  // For non-Railway production (AWS RDS, etc.), set rejectUnauthorized: true + provide CA cert.
  ssl: sslConfig,
  max: 20,
  idleTimeoutMillis: 30000,
  min: 2,
  // A held connection can sit silent for hours overnight; TCP keepalive stops
  // a proxy or NAT between here and Postgres from forgetting it.
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  // The server stays up on its own listener either way.
  allowExitOnIdle: true,
  // Waiting for a free pooled connection. 2s was too aggressive: under a burst
  // that briefly saturates all 20 slots, a request that would have been served
  // in 2.5s instead threw "timeout exceeded when trying to connect" out of
  // pool.connect(), which every route funnels into a generic 500. Saturation
  // then read as a broken server rather than a slow one, and the retries it
  // provoked made it worse. 10s rides out a burst; anything still waiting past
  // that is genuinely wedged and should fail.
  connectionTimeoutMillis: 10000,
  // Migrations are exempt by construction — db/migrate.js runs on one dedicated
  // connection and does `SET statement_timeout = 300000` on it before any DDL,
  // and a session-level SET overrides this connection default. A CONCURRENTLY
  // index build is not going to be killed at 15 seconds.
  statement_timeout: (() => {
    const n = parseInt(process.env.PG_STATEMENT_TIMEOUT_MS, 10);
    return Number.isInteger(n) && n >= 0 ? n : 15000;
  })(),
});

// The message and code say what happened.
pool.on('error', (err) => {
  const code = err && err.code ? ` (${err.code})` : '';
  console.error(`Unexpected database pool error: ${err && err.message}${code}`);
});

// The guard reads a statement with its string literals and comments blanked, so a word inside a
// value or a note ("we truncate the tap list") is not taken for a command.
function blankStringLiterals(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'") {                                  // string literal, '' escapes
      let j = i + 1;
      while (j < n) {
        if (sql[j] !== "'") { j++; continue; }
        if (sql[j + 1] === "'") { j += 2; continue; }
        j++;
        break;
      }
      out += "''"; i = j; continue;                   // contents gone, quotes kept
    }
    if (c === '"') {                                  // quoted identifier: a NAME,
      const close = sql.indexOf('"', i + 1);          // not data, so it stays
      const end = close === -1 ? n : close + 1;
      out += sql.slice(i, end); i = end; continue;
    }
    if (c === '$') {                                  // $$ ... $$ executes; keep it
      const m = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        const end = close === -1 ? n : close + tag.length;
        out += sql.slice(i, end); i = end; continue;
      }
    }
    out += c; i++;
  }
  return out;
}

// An unconditional DELETE empties a table as surely as a TRUNCATE. Any WHERE, any USING join and a
// DELETE inside a literal are let through, which is why this runs on the blanked text.
function isUnconditionalDelete(code) {
  if (!/\bDELETE\s+FROM\b/i.test(code)) return false;
  return code.split(';').some(
    (stmt) => /\bDELETE\s+FROM\b/i.test(stmt) && !/\bWHERE\b/i.test(stmt) && !/\bUSING\b/i.test(stmt)
  );
}

const SQL_DANGER = [
  [/\bDROP\s+TABLE\b/i, 'DROP TABLE is BLOCKED for safety. Set ALLOW_DROP_TABLES=true in .env to allow, or use migrations instead.'],
  [/\bTRUNCATE\b/i, 'TRUNCATE is BLOCKED for safety. Set ALLOW_DROP_TABLES=true in .env to allow.'],
  // `DROP OWNED BY` does the same thing wearing a role name.
  [/\bDROP\s+SCHEMA\b/i, 'DROP SCHEMA is BLOCKED for safety. Set ALLOW_DROP_TABLES=true in .env to allow, or use migrations instead.'],
  [/\bDROP\s+DATABASE\b/i, 'DROP DATABASE is BLOCKED for safety. Set ALLOW_DROP_TABLES=true in .env to allow.'],
  [/\bDROP\s+OWNED\b/i, 'DROP OWNED is BLOCKED for safety. Set ALLOW_DROP_TABLES=true in .env to allow.'],
  [/\bALTER\s+TABLE\b[\s\S]*\bDROP\s+COLUMN\b/i, 'ALTER TABLE ... DROP COLUMN is BLOCKED for safety. Write a migration, or set ALLOW_DROP_TABLES=true in .env to allow.'],
  [isUnconditionalDelete, 'DELETE with no WHERE clause is BLOCKED for safety: it empties the table. Add a WHERE, or set ALLOW_DROP_TABLES=true in .env to allow.'],
];

// Replace every SQL comment with a space, leaving quoted text alone.
function stripSqlComments(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'") {                                  // string literal, '' escapes
      let j = i + 1;
      while (j < n) {
        if (sql[j] !== "'") { j++; continue; }
        if (sql[j + 1] === "'") { j += 2; continue; }
        j++;
        break;
      }
      out += sql.slice(i, j); i = j; continue;
    }
    if (c === '"') {                                  // quoted identifier
      const close = sql.indexOf('"', i + 1);
      const end = close === -1 ? n : close + 1;
      out += sql.slice(i, end); i = end; continue;
    }
    if (c === '$') {                                  // $$ ... $$ / $tag$ ... $tag$
      const m = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        const end = close === -1 ? n : close + tag.length;
        out += sql.slice(i, end); i = end; continue;
      }
    }
    if (c === '-' && sql[i + 1] === '-') {            // line comment
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      out += ' '; continue;
    }
    if (c === '/' && sql[i + 1] === '*') {            // block comment, nestable
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; continue; }
        j++;
      }
      i = j; out += ' '; continue;
    }
    out += c; i++;
  }
  return out;
}

// A text is remembered with its answer, refusals included.
const guardVerdicts = new Map();
const GUARD_CACHE_MAX_ENTRIES = 1000;
const GUARD_CACHE_MAX_TEXT = 16384;

/** The refusal message for a statement, or null when it is allowed. */
function dangerousStatement(queryText) {
  if (!queryText || typeof queryText !== 'string') return null;
  if (process.env.ALLOW_DROP_TABLES === 'true') return null;
  const known = guardVerdicts.get(queryText);
  if (known !== undefined) return known;
  const code = blankStringLiterals(stripSqlComments(queryText));
  let verdict = null;
  for (const [rule, message] of SQL_DANGER) {
    const hit = typeof rule === 'function' ? rule(code) : rule.test(code);
    if (hit) { verdict = message; break; }
  }
  if (queryText.length <= GUARD_CACHE_MAX_TEXT && guardVerdicts.size < GUARD_CACHE_MAX_ENTRIES) {
    guardVerdicts.set(queryText, verdict);
  }
  return verdict;
}

const originalQuery = pool.query.bind(pool);

// A registered hot statement goes out named (db/prepared.js has the numbers and the
// rules).
function namedOrPlain(text, values) {
  const name = preparedName(text);
  if (!name) return originalQuery(text, values);
  return originalQuery({ name, text, values }).catch((err) => {
    if (!err || err.code !== '0A000') throw err;
    retirePrepared(text);
    return originalQuery(text, values);
  });
}

pool.query = function safeQuery(...args) {
  const queryText = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].text);
  const refusal = dangerousStatement(queryText);
  if (refusal) {
    console.error('🛡️ BLOCKED dangerous query:', queryText);
    return Promise.reject(new Error(refusal));
  }
  if (args.length === 2 && typeof args[0] === 'string' && Array.isArray(args[1])) {
    return namedOrPlain(args[0], args[1]);
  }
  return originalQuery(...args);
};

// Exposed so __tests__/poolQueryGuard.test.js can test the predicate without
// opening a connection.
pool.__dangerousStatement = dangerousStatement;
pool.__stripSqlComments = stripSqlComments;
pool.__blankStringLiterals = blankStringLiterals;

// Startup connectivity check — only in the process that is actually a server.
pool.verifyConnection = function verifyConnection() {
  return pool.query('SELECT NOW()')
    .then(() => { console.log('PostgreSQL connected'); return true; })
    .catch((err) => { console.error('PostgreSQL connection error:', err.message); return false; });
};

const entryFile = require.main && typeof require.main.filename === 'string' ? require.main.filename : '';
// `npm start` is `node server.js`; nodemon execs the same file. Matched on the
// path separator so a file called `my-server.js` does not count.
const IS_API_SERVER_BOOT = /(^|[\\/])server\.js$/.test(entryFile);
if (IS_API_SERVER_BOOT || process.env.PG_STARTUP_PING === 'true') {
  pool.verifyConnection();
}

module.exports = pool;
