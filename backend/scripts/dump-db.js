#!/usr/bin/env node
/** Restorable database dump, with no pg_dump required. */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, types } = require('pg');

// node-pg turns `timestamp without time zone` into a JavaScript Date by reading the wall
// clock the server sent as local time on the dumping machine.
const TEXT_ONLY_OIDS = new Set([
  1082, // date
  1114, // timestamp without time zone
  1115, // timestamp without time zone[]
  1182, // date[]
  114,  // json
  199,  // json[]
  3802, // jsonb
  3807, // jsonb[]
  1184, // timestamp with time zone
  1185, // timestamp with time zone[]
]);
const identityParser = (v) => v;
const DUMP_TYPES = {
  getTypeParser: (oid, format) => (
    TEXT_ONLY_OIDS.has(oid) ? identityParser : types.getTypeParser(oid, format)
  ),
};

// Where the dump is allowed to land.
const BACKUP_DIR = path.join(__dirname, '..', 'backups');
const REPO_ROOT = path.join(__dirname, '..', '..');

const OUT = path.resolve(
  process.argv[2]
    || path.join(BACKUP_DIR, `flock-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.sql`)
);

// Two comparators, because they are two different questions: - "is this the gitignored
// backups directory": must follow the FILESYSTEM's own rules.
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const under = (target, dir, fold) => {
  const t = fold ? target.toLowerCase() : target;
  const d = fold ? dir.toLowerCase() : dir;
  return t === d || t.startsWith(d + path.sep);
};
const withinBackups = (target) => under(target, BACKUP_DIR, CASE_INSENSITIVE_FS);
const withinRepo = (target) => under(target, REPO_ROOT, true);

function assertSafeOutputPath(target) {
  if (withinBackups(target)) return;

  const inRepo = withinRepo(target);
  if (!inRepo && process.env.DUMP_ALLOW_ANY_PATH === '1') return;

  console.error(
    `\nRefusing to write the dump to:\n  ${target}\n\n` +
    'A full dump contains bcrypt password hashes, Apple refresh tokens, push\n' +
    'device tokens, flock invite tokens and sensor API keys. Only backend/backups/\n' +
    `is gitignored, so ${inRepo ? 'that path is inside the repo and committable' : 'that path is outside the protected directory'}.\n\n` +
    `Write it to ${BACKUP_DIR}\n` +
    (inRepo
      ? 'Paths inside the repo are refused outright; DUMP_ALLOW_ANY_PATH does not cover them.\n'
      : 'or, if you really mean to write outside the repo, re-run with DUMP_ALLOW_ANY_PATH=1.\n')
  );
  process.exit(1);
}

// Column names whose values are credentials rather than user content.
const SENSITIVE_COLUMN = /password|secret|token|api_key|private_key|refresh/i;

// The ban-evasion digests in particular are identity data about users who are frequently
// minors.
const RETENTION_BOUND_COLUMN = /hash|digest|verifier|selector|email_key/i;

// An unquoted NULL is a real SQL NULL element, which is why that one case is not quoted.
function pgArrayBody(arr) {
  return '{' + arr.map((v) => {
    if (v === null || v === undefined) return 'NULL';
    if (Array.isArray(v)) return pgArrayBody(v);
    const s = v instanceof Date ? v.toISOString()
      : Buffer.isBuffer(v) ? `\\x${v.toString('hex')}`
        : typeof v === 'object' ? JSON.stringify(v)
          // The signed zero, for the same reason lit() carries it: a float8[]
          // element that came out of Postgres as `-0` went back in as `0`.
          : Object.is(v, -0) ? '-0'
            : String(v);
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }).join(',') + '}';
}

// Buffers become bytea hex, dates become ISO.
function lit(v, typeName) {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return `'\\x${v.toString('hex')}'`;
  if (v instanceof Date) return `'${v.toISOString()}'`;
  // Arrays: only when the COLUMN is an array type. pg parses a jsonb column
  // holding a JSON array into a JS array too, and that one must stay JSON.
  if (Array.isArray(v) && typeof typeName === 'string' && typeName.startsWith('_')) {
    return `'${pgArrayBody(v).replace(/'/g, "''")}'`;
  }
  if (typeof v === 'number') {
    // The signed zero, which String() flattens: String(-0) is "0".
    if (Number.isFinite(v)) {
      if (Object.is(v, -0)) return (typeName === 'float4' || typeName === 'float8') ? `'-0'` : '0';
      return String(v);
    }
    // NaN and +/-Infinity ARE storable, in exactly two column types: float4 and float8
    // accept them as quoted literals and hold them.
    if (typeName === 'float4' || typeName === 'float8') return `'${String(v)}'`;
    return 'NULL';
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (Array.isArray(v) || typeof v === 'object') {
    return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
  }
  return `'${String(v).replace(/'/g, "''")}'`;
}

// The documented restore is `node db/migrate.js` (schema, from the migration chain) and
// then this file (data).
function createTableStatement(table, cols) {
  const defs = cols.map((c) => {
    let def = `  "${c.column_name}" ${c.type}`;
    if (c.default_expr !== null && c.default_expr !== undefined) def += ` DEFAULT ${c.default_expr}`;
    if (c.not_null) def += ' NOT NULL';
    return def;
  });
  return `CREATE TABLE IF NOT EXISTS "${table}" (\n${defs.join(',\n')}\n);\n`;
}

async function main() {
  assertSafeOutputPath(OUT);

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. It lives in backend/.env or the Railway Postgres service.');
    process.exit(1);
  }

  const client = new Client({
    connectionString: url,
    ssl: url.includes('localhost') ? false : { rejectUnauthorized: false },
    // Railway's TCP proxy is slow to hand back the first packet and will drop an idle
    // socket mid-dump on a large table.
    connectionTimeoutMillis: 30000,
    query_timeout: 300000,
    keepAlive: true,
  });
  client.on('error', (e) => console.error('pg client error:', e.message));
  await client.connect();

  // The bigger the corpus the wider the window, and this dump takes minutes.
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

  fs.mkdirSync(path.dirname(OUT), { recursive: true });

  // Order tables so that a table is written after everything it references.
  // Self-references are ignored (they are nullable in this schema).
  const { rows: tables } = await client.query(`
    SELECT c.relname AS table
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `);

  const { rows: fks } = await client.query(`
    SELECT c.relname AS child, f.relname AS parent
    FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    JOIN pg_class f ON f.oid = co.confrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE co.contype = 'f' AND n.nspname = 'public' AND c.relname <> f.relname
  `);

  const names = tables.map((t) => t.table);
  const deps = new Map(names.map((n) => [n, new Set()]));
  for (const { child, parent } of fks) {
    if (deps.has(child) && names.includes(parent)) deps.get(child).add(parent);
  }
  const ordered = [];
  const seen = new Set();
  const visit = (n, stack = new Set()) => {
    if (seen.has(n) || stack.has(n)) return;   // cycle: emit in whatever order we reached it
    stack.add(n);
    for (const p of deps.get(n) || []) visit(p, stack);
    stack.delete(n);
    seen.add(n);
    ordered.push(n);
  };
  names.forEach((n) => visit(n));

  // Type name per column OID, so lit() can tell a text[] column from a jsonb
  // one holding a JSON array. Cheap: one query, ~600 rows.
  const { rows: pgTypes } = await client.query('SELECT oid, typname FROM pg_type');
  const typeNameByOid = new Map(pgTypes.map((t) => [Number(t.oid), t.typname]));

  // Every column of every dumped table, for the CREATE TABLE IF NOT EXISTS block written
  // below.
  const { rows: ddlCols } = await client.query(`
    SELECT c.relname   AS table_name,
           a.attname   AS column_name,
           format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS not_null,
           pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum
  `);
  const colsByTable = new Map();
  for (const c of ddlCols) {
    if (!colsByTable.has(c.table_name)) colsByTable.set(c.table_name, []);
    colsByTable.get(c.table_name).push(c);
  }

  // (No-op on Windows; correct everywhere the dump is likely to be taken from, which is a
  // Linux shell against the Railway proxy.)
  const out = fs.createWriteStream(OUT, { mode: 0o600 });
  try { fs.chmodSync(OUT, 0o600); } catch (_) { /* Windows / non-POSIX fs */ }
  const write = (s) => new Promise((res) => (out.write(s) ? res() : out.once('drain', res)));

  await write(`-- Flock data dump ${new Date().toISOString()}\n`);
  await write(`-- Restore: DATABASE_URL="$TARGET" node db/migrate.js  (builds the whole schema),\n`);
  await write(`--          then: psql "$TARGET" -v ON_ERROR_STOP=1 -f this-file\n`);
  await write(`-- Full procedure, including what a restore does NOT bring back: BACKUP-AND-VERIFICATION.md\n`);
  await write(`BEGIN;\nSET session_replication_role = replica;\n\n`);

  // Table definitions, before any INSERT and inside the same transaction as them.
  await write('-- Table definitions. IF NOT EXISTS, so these are a no-op for every\n');
  await write('-- table db/migrate.js already built; they exist for the tables it does\n');
  await write('-- not build, such as the ml_training_data_weekly_* corpus archives.\n');
  let ddlWritten = 0;
  for (const table of ordered) {
    const cols = colsByTable.get(table);
    if (!cols || !cols.length) continue;
    await write(createTableStatement(table, cols));
    ddlWritten++;
  }
  await write('\n');

  let grand = 0;
  const counts = [];
  const credentialColumns = new Set();
  const retentionColumns = new Set();
  for (const table of ordered) {
    // DUMP_TYPES, not the default parsers: see TEXT_ONLY_OIDS at the top of the file.
    const res = await client.query({ text: `SELECT * FROM "${table}"`, types: DUMP_TYPES });
    const rows = res.rows;
    if (!rows.length) { counts.push([table, 0]); continue; }
    const cols = res.fields.map((f) => f.name);
    const colType = res.fields.map((f) => typeNameByOid.get(f.dataTypeID));
    for (const c of cols) {
      if (SENSITIVE_COLUMN.test(c)) credentialColumns.add(`${table}.${c}`);
      else if (RETENTION_BOUND_COLUMN.test(c)) retentionColumns.add(`${table}.${c}`);
    }
    const collist = cols.map((c) => `"${c}"`).join(', ');
    await write(`-- ${table} (${rows.length})\n`);
    // Batch so a huge table does not become one unreadable statement.
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const values = chunk
        .map((r) => `(${cols.map((c, ci) => lit(r[c], colType[ci])).join(', ')})`)
        .join(',\n  ');
      await write(`INSERT INTO "${table}" (${collist}) VALUES\n  ${values}\nON CONFLICT DO NOTHING;\n`);
    }
    await write('\n');
    counts.push([table, rows.length]);
    grand += rows.length;
  }

  // Sequences: without this every SERIAL id collides on the first insert after a restore.
  const { rows: seqs } = await client.query(`
    SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public'
  `);
  if (seqs.length) {
    await write('-- sequences\n');
    for (const { sequence_name } of seqs) {
      const { rows } = await client.query(`SELECT last_value, is_called FROM "${sequence_name}"`);
      const { last_value, is_called } = rows[0];
      await write(`SELECT setval('"${sequence_name}"', ${last_value}, ${is_called ? 'true' : 'false'});\n`);
    }
    await write('\n');
  }

  await write(`SET session_replication_role = DEFAULT;\nCOMMIT;\n`);
  await new Promise((res) => out.end(res));
  // Close the read-only snapshot opened before the first SELECT.
  await client.query('COMMIT');
  await client.end();

  const mb = (fs.statSync(OUT).size / 1048576).toFixed(2);
  console.log(`\nWrote ${OUT}  (${mb} MB, ${grand} rows across ${ordered.length} tables,\n  plus CREATE TABLE IF NOT EXISTS for ${ddlWritten} of them)\n`);
  counts.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
    .forEach(([t, n]) => console.log(`  ${String(n).padStart(8)}  ${t}`));
  const empty = counts.filter(([, n]) => n === 0).map(([t]) => t);
  if (empty.length) console.log(`\n  empty: ${empty.join(', ')}`);

  if (credentialColumns.size || retentionColumns.size) {
    const block = ['\n  ------------------------------------------------------------------'];
    if (credentialColumns.size) {
      block.push(
        '  This file contains CREDENTIALS in cleartext, not just user data:',
        ...[...credentialColumns].sort().map((c) => `    - ${c}`)
      );
    }
    if (retentionColumns.size) {
      block.push(
        credentialColumns.size ? '' : '  This file contains regulated material, not just user data:',
        '  It also copies digest and link-record columns out of their retention',
        '  window. They expire in the database and not in this file, and',
        '  banned_identities is identity data about users who are often minors.',
        '  Treat them as sensitive even though they are hashes:',
        ...[...retentionColumns].sort().map((c) => `    - ${c}`)
      );
    }
    block.push(
      '',
      '  Treat it like a password vault: do not commit it, do not paste it',
      '  into an issue or a chat, and delete it when the restore is done.',
      '  ------------------------------------------------------------------'
    );
    console.log(block.join('\n'));
  }
}

// Exported so the literal writers can be tested, and guarded so requiring this file does
// not take a dump as a side effect.
module.exports = { lit, pgArrayBody, createTableStatement, DUMP_TYPES, TEXT_ONLY_OIDS };

if (require.main === module) {
  main().catch((err) => { console.error('Dump failed:', err.message); process.exit(1); });
}
