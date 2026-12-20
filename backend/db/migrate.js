// Runs backend/migrations/*.sql in name order, once each, recorded in schema_migrations.
// The first line of a file picks its mode:
//   default             one transaction; any error rolls back and fails the boot
//   -- @tolerant        statement by statement, errors logged and skipped (001 only)
//   -- @noTransaction   statement by statement, the first error fails the boot; for DDL a
//                       transaction cannot hold, such as CREATE INDEX CONCURRENTLY
const fs = require('fs');
const path = require('path');
const { REQUARANTINE_SQL, PURGE_QUEUED_BILL_PUSHES_SQL } = require('./billQuarantine');

// Fixed app-wide key for pg_advisory_lock — serializes migration runs across
// replicas / rolling deploys so two boots can't race the same file.
const MIGRATION_LOCK_KEY = 727501842;

// Losing the race is a clean FATAL: server.js exits and the platform restarts us, which
// is recoverable — a wedged boot is not.
const LOCK_WAIT_MS = 60_000;
const LOCK_POLL_MS = 1_000;
const LOCK_TIMEOUT_MS = 10_000;
const STATEMENT_TIMEOUT_MS = 300_000; // generous: covers a CONCURRENTLY build

// What `-- @requires table x` accepts as x.
const REQUIRABLE_RELKINDS = ['r', 'p', 'v', 'm', 'f'];

async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query(`SET lock_timeout = ${LOCK_TIMEOUT_MS}`);
    await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await acquireLock(client);
    try {
      await runMigrations(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    }
  } finally {
    // Passing `true` closes the backend instead; the pool opens a clean one on demand,
    // which at boot costs a single connection handshake.
    client.release(true);
  }
}

async function acquireLock(client) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_KEY]);
    if (rows[0].ok) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `could not acquire the migration advisory lock within ${LOCK_WAIT_MS}ms — another instance is still migrating`
      );
    }
    console.log('[migrate] another instance holds the migration lock, waiting...');
    await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
  }
}

// One scanner, two views of a file.
function scanSql(sql) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let comments = '';
  let code = '';
  const emit = (text, opts) => {
    comments += opts.comment ? text : blank(text);
    code += opts.code ? text : blank(text);
  };

  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const two = sql.slice(i, i + 2);

    if (inLineComment) {
      emit(ch, { comment: true });
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (two === '*/') { emit(two, {}); i += 2; inBlockComment = false; continue; }
      emit(ch, {}); i += 1;
      continue;
    }
    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) { emit(dollarTag, { code: true }); i += dollarTag.length; dollarTag = null; continue; }
      emit(ch, { code: true }); i += 1;
      continue;
    }
    if (inSingle) {
      emit(ch, {});
      if (ch === "'") {
        if (sql[i + 1] === "'") { emit("'", {}); i += 2; continue; }
        inSingle = false;
      }
      i += 1;
      continue;
    }
    if (two === '--') { inLineComment = true; emit(two, { comment: true }); i += 2; continue; }
    if (two === '/*') { inBlockComment = true; emit(two, {}); i += 2; continue; }
    if (ch === "'") { inSingle = true; emit(ch, {}); i += 1; continue; }

    const dollar = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i));
    if (dollar) { dollarTag = dollar[0]; emit(dollarTag, { code: true }); i += dollarTag.length; continue; }

    emit(ch, { code: true });
    i += 1;
  }

  return { comments, code };
}

// Split a file into statements on top-level semicolons.
function splitStatements(sql) {
  const out = [];
  let buf = '';
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const two = sql.slice(i, i + 2);

    if (inLineComment) {
      buf += ch;
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (two === '*/') { buf += two; i += 2; inBlockComment = false; continue; }
      buf += ch; i += 1;
      continue;
    }
    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) { buf += dollarTag; i += dollarTag.length; dollarTag = null; continue; }
      buf += ch; i += 1;
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") { buf += "'"; i += 2; continue; } // escaped quote
        inSingle = false;
      }
      i += 1;
      continue;
    }
    if (two === '--') { inLineComment = true; buf += two; i += 2; continue; }
    if (two === '/*') { inBlockComment = true; buf += two; i += 2; continue; }
    if (ch === "'") { inSingle = true; buf += ch; i += 1; continue; }

    const dollar = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i));
    if (dollar) { dollarTag = dollar[0]; buf += dollarTag; i += dollarTag.length; continue; }

    if (ch === ';') { out.push(buf); buf = ''; i += 1; continue; }

    buf += ch;
    i += 1;
  }
  out.push(buf);

  // Drop chunks that are only whitespace/comments (trailing text after the last
  // semicolon, file headers, etc.) — Postgres rejects an empty query string.
  return out
    .map((s) => s.trim())
    .filter((s) => s && stripComments(s).trim().length > 0);
}

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

// `-- @requires`: what a file promises to leave behind.
const REQUIRES_RE =
  /^--[ \t]*@requires[ \t]+(table|column)[ \t]+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){0,2})[ \t]*$/gm;
// Anything that mentions @requires followed by one of the two keywords.
const REQUIRES_NEARMISS_RE = /^[^\n]*@requires[ \t]+(?:table|column)\b[^\n]*$/gm;

function lineNumberAt(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') n += 1;
  return n;
}

function requirementKey(r) {
  const rel = r.schema ? `${r.schema}.${r.table}` : r.table;
  return r.kind === 'column' ? `column ${rel}.${r.column}` : `table ${rel}`;
}

// `label` is the filename, used only so a parse error can say where.
function parseRequirements(sql, label = 'migration') {
  const { comments } = scanSql(sql);
  const out = [];
  const accepted = new Set();

  REQUIRES_RE.lastIndex = 0;
  let m;
  while ((m = REQUIRES_RE.exec(comments)) !== null) {
    const [line, kind, dotted] = m;
    const parts = dotted.toLowerCase().split('.');
    if (kind === 'column') {
      if (parts.length === 2) out.push({ kind: 'column', schema: null, table: parts[0], column: parts[1] });
      else if (parts.length === 3) out.push({ kind: 'column', schema: parts[0], table: parts[1], column: parts[2] });
      else {
        throw new Error(
          `${label}:${lineNumberAt(comments, m.index)}: \`${line.trim()}\` is not a usable requirement. ` +
          '`@requires column` needs `<table>.<column>` or `<schema>.<table>.<column>`.'
        );
      }
    } else {
      if (parts.length === 1) out.push({ kind: 'table', schema: null, table: parts[0] });
      else if (parts.length === 2) out.push({ kind: 'table', schema: parts[0], table: parts[1] });
      else {
        throw new Error(
          `${label}:${lineNumberAt(comments, m.index)}: \`${line.trim()}\` is not a usable requirement. ` +
          '`@requires table` needs `<name>` or `<schema>.<name>`.'
        );
      }
    }
    accepted.add(m.index);
  }

  REQUIRES_NEARMISS_RE.lastIndex = 0;
  let n;
  while ((n = REQUIRES_NEARMISS_RE.exec(sql)) !== null) {
    const start = n.index;
    if (accepted.has(start)) continue;
    // The offsets line up because scanSql preserves length, so an accepted
    // declaration has the same index in both strings.
    throw new Error(
      `${label}:${lineNumberAt(sql, start)}: \`${n[0].trim()}\` looks like a post-condition but will not be ` +
      'checked. A declaration must be a line comment starting at column 0, outside any $$ body, block comment ' +
      'or string literal, reading exactly `-- @requires table <name>` or `-- @requires column <table>.<column>`. ' +
      'Fix it or reword the line so it does not read as one.'
    );
  }

  return out;
}

// What a file DROPS, so a stale requirement can be retired instead of fought.
function parseDrops(sql) {
  const { code } = scanSql(sql);
  const out = new Set();
  const bareTable = (raw) => raw.toLowerCase().split('.').pop().trim();

  for (const chunk of code.split(';')) {
    const dropTable = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_.]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_.]*)*)/gi;
    let t;
    while ((t = dropTable.exec(chunk)) !== null) {
      for (const name of t[1].split(',')) out.add(`table ${bareTable(name.trim())}`);
    }

    const alter = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([A-Za-z_][A-Za-z0-9_.]*)/i.exec(chunk);
    if (!alter) continue;
    const table = bareTable(alter[1]);
    const dropCol = /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi;
    let c;
    while ((c = dropCol.exec(chunk)) !== null) out.add(`column ${table}.${c[1].toLowerCase()}`);
  }
  return out;
}

// A requirement declared by `file` is void once a file sorting AFTER it drops that
// column, or drops the table the column lives on.
function effectiveRequirements(file, loaded) {
  const reqs = loaded.get(file).reqs;
  if (reqs.length === 0) return { reqs, voided: [] };

  const kept = [];
  const voided = [];
  for (const r of reqs) {
    const key = requirementKey(r);
    const bare = r.kind === 'column' ? `column ${r.table}.${r.column}` : `table ${r.table}`;
    const tableKey = `table ${r.table}`;
    let killer = null;
    for (const [other, info] of loaded) {
      if (other <= file) continue;
      if (info.drops.has(bare) || (r.kind === 'column' && info.drops.has(tableKey))) { killer = other; break; }
    }
    if (killer) voided.push({ key, by: killer });
    else kept.push(r);
  }
  return { reqs: kept, voided };
}

// Returns the requirements that are NOT satisfied, as printable strings.
async function findMissingRequirements(client, reqs) {
  const missing = [];

  const columns = new Map();
  const tables = new Map();
  for (const r of reqs) {
    if (r.kind === 'column') columns.set(requirementKey(r), r);
    else tables.set(requirementKey(r), r);
  }

  if (columns.size > 0) {
    const want = [...columns.values()];
    const { rows } = await client.query(
      `SELECT w.ord
         FROM unnest($1::text[], $2::text[], $3::text[])
              WITH ORDINALITY AS w(sch, rel, col, ord)
         JOIN pg_class c ON c.relname = w.rel
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a
           ON a.attrelid = c.oid AND a.attname = w.col
          AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relkind = ANY($4::"char"[])
          AND CASE WHEN w.sch IS NULL
                   THEN pg_catalog.pg_table_is_visible(c.oid)
                   ELSE n.nspname = w.sch
              END`,
      [
        want.map((r) => r.schema),
        want.map((r) => r.table),
        want.map((r) => r.column),
        REQUIRABLE_RELKINDS,
      ]
    );
    const have = new Set(rows.map((r) => Number(r.ord)));
    want.forEach((r, idx) => { if (!have.has(idx + 1)) missing.push(requirementKey(r)); });
  }

  if (tables.size > 0) {
    const want = [...tables.values()];
    const { rows } = await client.query(
      `SELECT w.ord
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS w(sch, rel, ord)
         JOIN pg_class c ON c.relname = w.rel
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = ANY($3::"char"[])
          AND CASE WHEN w.sch IS NULL
                   THEN pg_catalog.pg_table_is_visible(c.oid)
                   ELSE n.nspname = w.sch
              END`,
      [want.map((r) => r.schema), want.map((r) => r.table), REQUIRABLE_RELKINDS]
    );
    const have = new Set(rows.map((r) => Number(r.ord)));
    want.forEach((r, idx) => { if (!have.has(idx + 1)) missing.push(requirementKey(r)); });
  }

  return missing;
}

// Run after the file's statements, before schema_migrations is written.
async function assertRequirementsMet(client, file, reqs) {
  if (reqs.length === 0) return;
  const missing = await findMissingRequirements(client, reqs);
  if (missing.length > 0) {
    throw new Error(
      `${file} ran without raising, but ${missing.join(', ')} still missing. ` +
      'A statement was skipped or its error was swallowed; refusing to record this migration as applied.'
    );
  }
}

function migrationMode(sql) {
  const head = sql.trimStart();
  if (head.startsWith('-- @tolerant')) return 'tolerant';
  if (head.startsWith('-- @noTransaction')) return 'noTransaction';
  return 'transaction';
}

// Read and parse every file once, before anything runs. A parse error here is
// fatal and happens before the runner has touched a single row.
function loadMigrations(dir, files) {
  const loaded = new Map();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    loaded.set(file, {
      sql,
      mode: migrationMode(sql),
      reqs: parseRequirements(sql, file),
      drops: parseDrops(sql),
    });
  }
  return loaded;
}

// The row stays put throughout.
async function healFalselyAppliedMigrations(client, loaded, applied) {
  const byFile = new Map();
  const all = [];
  for (const [file, info] of loaded) {
    if (!applied.has(file)) continue;
    const { reqs } = effectiveRequirements(file, loaded);
    if (reqs.length === 0) continue;
    byFile.set(file, reqs);
    all.push(...reqs);
  }
  if (all.length === 0) return;

  const missing = new Set(await findMissingRequirements(client, all));
  if (missing.size === 0) return;

  let repaired = 0;
  const failed = [];
  for (const [file, reqs] of byFile) {
    const gone = reqs.map(requirementKey).filter((s) => missing.has(s));
    if (gone.length === 0) continue;
    console.error(
      `[migrate] ${file} is recorded as applied but ${gone.join(', ')} is missing. ` +
      're-applying it (its error was swallowed on a previous boot)'
    );
    try {
      await reapplyMigration(client, file, loaded.get(file), reqs);
      repaired += 1;
      console.log(`[migrate] repaired ${file}`);
    } catch (e) {
      failed.push(file);
      await client.query('ROLLBACK').catch(() => {});
      console.error(
        `[migrate] could not repair ${file}: ${e.message}. Nothing was changed: schema_migrations still ` +
        `records it and ${gone.join(', ')} is still missing. The service will start DEGRADED, which is the ` +
        'state it was already in, and the next boot will try again.'
      );
    }
  }
  if (failed.length > 0) {
    console.error(
      `[migrate] BOOTING DEGRADED: ${failed.join(', ')} could not be repaired` +
      (repaired > 0 ? `, ${repaired} other file(s) were` : '') +
      '. Anything reading the missing columns will fail until the next boot repairs them.'
    );
  }
}

// Re-run a file that is ALREADY recorded as applied.
async function reapplyMigration(client, file, info, reqs) {
  if (info.mode === 'transaction') {
    try {
      await client.query('BEGIN');
      await client.query(info.sql);
      await assertRequirementsMet(client, file, reqs);
      await client.query('UPDATE schema_migrations SET applied_at = NOW() WHERE name = $1', [file]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
    return;
  }

  for (const stmt of splitStatements(info.sql)) {
    try {
      await client.query(stmt);
    } catch (e) {
      if (info.mode === 'noTransaction') throw e;
      console.warn(`[migrate] ${file} tolerant skip: ${e.message}`);
    }
  }
  await assertRequirementsMet(client, file, reqs);
  await client.query('UPDATE schema_migrations SET applied_at = NOW() WHERE name = $1', [file]);
}

// Every boot, after the files.
const EVERY_BOOT = [
  {
    name: '089 bill quarantine',
    sql: REQUARANTINE_SQL,
    moved: (n) => `put ${n} bill(s) from before August 27 back in quarantine. They arrived without the flag, ` +
      'which is what a restore from a dump taken before migration 089 does.',
  },
  {
    name: '091 queued bill pushes',
    sql: PURGE_QUEUED_BILL_PUSHES_SQL,
    moved: (n) => `deleted ${n} queued push(es) carrying a figure from a quarantined bill before anything could ` +
      'send them. They came back with a restore, or were queued by an instance still running older code.',
  },
];

async function runEveryBootSteps(client) {
  for (const step of EVERY_BOOT) {
    let res;
    try {
      res = await client.query(step.sql);
    } catch (e) {
      console.error(`[migrate] FAILED every-boot step ${step.name}: ${e.message}`);
      throw e;
    }
    if (res.rowCount > 0) console.warn(`[migrate] ${step.name}: ${step.moved(res.rowCount)}`);
  }
}

async function runMigrations(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ DEFAULT NOW()
     )`
  );

  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const loaded = loadMigrations(dir, files);

  for (const file of files) {
    for (const v of effectiveRequirements(file, loaded).voided) {
      console.warn(
        `[migrate] ${file} declares \`${v.key}\` but ${v.by} drops it. The post-condition is being ignored, ` +
        'not enforced, so the drop stands. Delete that @requires line from the source.'
      );
    }
  }

  const appliedRes = await client.query('SELECT name FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.name));

  await healFalselyAppliedMigrations(client, loaded, applied);

  for (const file of files) {
    if (applied.has(file)) continue;
    const info = loaded.get(file);
    const sql = info.sql;
    const reqs = effectiveRequirements(file, loaded).reqs;
    const mode = info.mode === 'tolerant' ? ' (tolerant)' : info.mode === 'noTransaction' ? ' (no transaction)' : '';
    console.log(`[migrate] applying ${file}${mode}`);

    if (info.mode === 'tolerant') {
      const stmts = splitStatements(sql);
      let failures = 0;
      for (const stmt of stmts) {
        try {
          await client.query(stmt);
        } catch (e) {
          failures += 1;
          console.warn(`[migrate] ${file} tolerant skip: ${e.message}`);
        }
      }
      const unmet = failures === 0 ? await findMissingRequirements(client, reqs) : [];
      if (failures === 0 && unmet.length === 0) {
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      } else if (unmet.length > 0) {
        console.error(
          `[migrate] ${file}: every statement returned but ${unmet.join(', ')} is missing. ` +
          'NOT recording as applied, will retry next boot'
        );
      } else {
        // A transient error (lock, dependency, drift) must not permanently skip DDL:
        // leave the file pending so the next boot replays it.
        console.error(`[migrate] ${file}: ${failures} statement(s) failed — NOT recording as applied, will retry next boot`);
      }
    } else if (info.mode === 'noTransaction') {
      for (const stmt of splitStatements(sql)) {
        try {
          await client.query(stmt);
        } catch (e) {
          console.error(`[migrate] FAILED ${file}: ${e.message}`);
          throw e;
        }
      }
      await assertRequirementsMet(client, file, reqs);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    } else {
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await assertRequirementsMet(client, file, reqs);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error(`[migrate] FAILED ${file}: ${e.message}`);
        throw e; // boot must not continue on a half-applied schema
      }
    }
    console.log(`[migrate] applied ${file}`);
  }

  await runEveryBootSteps(client);
}

module.exports = {
  migrate,
  splitStatements,
  parseRequirements,
  parseDrops,
  findMissingRequirements,
  requirementKey,
};

// `node db/migrate.js` is step 4 of the restore drill in BACKUP-AND-VERIFICATION.md and
// the middle line of the three-line restore in scripts/encrypt-backup.md.
if (require.main === module) {
  const pool = require('../config/database');
  migrate(pool)
    .then(() => {
      console.log('[migrate] all migrations are applied');
      return pool.end();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`[migrate] FATAL: ${err.message}`);
      console.error('The database was NOT left half-migrated: the failing file rolled back.');
      console.error('Fix the migration and run this again. Do not hand-insert a schema_migrations row.');
      pool.end().catch(() => {}).finally(() => process.exit(1));
    });
}
