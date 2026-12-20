'use strict';
// scripts/dump-db.js writes the only copy of the only asset in this company that money
// cannot rebuild.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Client } = require('pg');
const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('dumpLiteralRestore');

// scripts/dump-db.js calls dotenv.config() at module scope, and backend/.env points
// DATABASE_URL at the LIVE Railway database.
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres`;
// And PGSSLMODE, for the same reason and with teeth: backend/.env sets it, pg reads it
// natively out of the environment, and embedded Postgres is built without SSL.
process.env.PGSSLMODE = 'disable';

const { lit, createTableStatement, DUMP_TYPES } = require('../scripts/dump-db');

let pg;
let client;
let dataDir;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-dumplit-pg-'));
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'dumpLiteralRestore', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);

  // Railway's Postgres is UTF8, users.interests is free text a person types on a phone,
  // and a dump that cannot carry an emoji is a dump that loses rows on restore.
  const bootstrap = new Client({
    host: '127.0.0.1', port: PG_PORT, user: 'postgres', password: 'postgres', database: 'postgres',
    ssl: false,
  });
  await bootstrap.connect();
  await bootstrap.query(
    "CREATE DATABASE flock_dump_literals ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'"
  );
  await bootstrap.end();

  client = new Client({
    host: '127.0.0.1', port: PG_PORT, user: 'postgres', password: 'postgres',
    database: 'flock_dump_literals', ssl: false,
  });
  await client.connect();

  const { rows: [enc] } = await client.query('SHOW server_encoding');
  assert.equal(enc.server_encoding, 'UTF8',
    'the whole point of the database above; if this is not UTF8 the unicode case below proves nothing');
});

test.after(async () => {
  if (client) await client.end().catch(() => {});
  if (pg) await pg.stop().catch(() => {});
  removeTempDir(dataDir, 'dumpLiteralRestore');
});

async function roundTrip(sqlType, value) {
  const table = `t_${Math.random().toString(36).slice(2, 10)}`;
  await client.query(`CREATE TABLE ${table} (v ${sqlType})`);

  // The type name exactly as pg_type spells it, which is what the dump resolves
  // per column OID. text[] is `_text`, jsonb is `jsonb`.
  const { rows: [{ typname }] } = await client.query(
    `SELECT t.typname FROM pg_attribute a
       JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = $1::regclass AND a.attname = 'v'`,
    [table]
  );

  const literal = lit(value, typname);
  await client.query(`INSERT INTO ${table} (v) VALUES (${literal})`);
  // DUMP_TYPES, because that is what scripts/dump-db.js reads a row with.
  const { rows } = await client.query({ text: `SELECT v FROM ${table}`, types: DUMP_TYPES });
  return { back: rows[0].v, literal, typname };
}

// roundTrip above starts from a JavaScript value, which is the right shape for asking
// "does lit write this correctly".
async function dumpAndRestore(sqlType, seedSql) {
  const stamp = Math.random().toString(36).slice(2, 10);
  const live = `live_${stamp}`;
  const restored = `restored_${stamp}`;
  await client.query(`CREATE TABLE ${live} (v ${sqlType})`);
  await client.query(`CREATE TABLE ${restored} (v ${sqlType})`);
  await client.query(`INSERT INTO ${live} (v) VALUES (${seedSql})`);

  const { rows: [{ typname }] } = await client.query(
    `SELECT t.typname FROM pg_attribute a
       JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = $1::regclass AND a.attname = 'v'`,
    [live]
  );
  const { rows: [read] } = await client.query({ text: `SELECT v FROM ${live}`, types: DUMP_TYPES });
  const literal = lit(read.v, typname);
  await client.query(`INSERT INTO ${restored} (v) VALUES (${literal})`);

  const textOf = async (t) => (await client.query(`SELECT v::text AS x FROM ${t}`)).rows[0].x;
  return { before: await textOf(live), after: await textOf(restored), literal, typname };
}

test('a text[] column restores every value a person can type into it', async () => {
  // users.interests is TEXT[] and user-supplied. Each of these breaks a
  // different naive array serializer.
  const cases = [
    [[], 'empty array'],
    [['climbing'], 'one plain element'],
    [['climbing', 'live music'], 'a space'],
    [['a,b'], 'a comma, which would otherwise split into two elements'],
    [['say "hi"'], 'double quotes, the array delimiter'],
    [['back\\slash'], 'a backslash, the array escape character'],
    [['{braces}'], 'braces, which open and close an array'],
    [[''], 'an empty string, which is not the same as NULL'],
    [['NULL'], 'the literal word NULL as DATA, which must not become a SQL NULL'],
    [[null], 'a real SQL NULL element, which must not become the string "NULL"'],
    [['tab\there', 'new\nline'], 'whitespace that is not a space'],
    [['café', '日本語', '🕊'], 'non-ASCII'],
    [['a', null, '', 'NULL', 'b,c'], 'all of it at once, order preserved'],
  ];

  for (const [value, what] of cases) {
    const { back, literal } = await roundTrip('text[]', value);
    assert.deepEqual(back, value, `text[] round trip failed for ${what}: literal was ${literal}`);
  }
});

test('an integer[] column restores every value the schema can hold', async () => {
  // emergency_alerts.flock_recipient_ids (migration 063) is INTEGER[], the first integer
  // array in the schema.
  const cases = [
    [[], 'empty array, the column default'],
    [[7], 'one id'],
    [[2, 3, 3], 'duplicates, which the audience query collapses and the row must not'],
    [[1, 2147483647], 'the int4 ceiling'],
    [[-1], 'a negative, which no writer produces but the type allows'],
    [[5, null, 9], 'a real SQL NULL element'],
  ];
  for (const [value, what] of cases) {
    const { back, literal } = await roundTrip('integer[]', value);
    assert.deepEqual(back, value, `integer[] round trip failed for ${what}: literal was ${literal}`);
  }
});

test('a jsonb column keeps JSON, and is not confused with an array column', async () => {
  // pg parses a jsonb column holding a JSON array into a JavaScript array, identically to
  // how it parses a text[] column.
  const cases = [
    [`'{}'`, 'an empty JSON object'],
    [`'[]'`, 'an empty JSON array'],
    [`'["a","b"]'`, 'a JSON array of strings, the shape that collides with text[]'],
    [`'[1,2,3]'`, 'a JSON array of numbers'],
    [`'{"tier":"pro","seats":4}'`, 'a JSON object'],
    [`'{"nested":{"a":[1,{"b":"c"}]}}'`, 'nesting'],
    [`'{"quote''d":"it''s fine"}'`, 'single quotes, which must be doubled'],
    [`'{"note":"has \\"double\\" quotes"}'`, 'double quotes inside JSON'],
    [`'{"a":"café 🕊"}'`, 'non-ASCII inside JSON'],
    // The four the driver's read used to destroy. A jsonb column accepts every
    // one of them and this schema's columns are all typed, not shaped.
    [`'5'`, 'a top-level number, which lit wrote as bare 5 into a jsonb column'],
    [`'-1.5e3'`, 'a top-level float'],
    [`'true'`, 'a top-level boolean, which lit wrote as TRUE'],
    [`'"hello"'`, 'a top-level string, which lit wrote unquoted as JSON'],
    [`'null'`, 'a top-level JSON null, which lit turned into a SQL NULL SILENTLY'],
  ];

  for (const [seed, what] of cases) {
    const r = await dumpAndRestore('jsonb', seed);
    assert.equal(r.after, r.before, `jsonb round trip failed for ${what}: literal was ${r.literal}`);
  }

  for (const [seed, what] of [
    [`'{ "a" : [1, 2], "b" : null }'`, 'json keeps its own spacing'],
    [`'null'`, 'a top-level json null'],
    [`'5'`, 'a top-level json number'],
  ]) {
    const r = await dumpAndRestore('json', seed);
    assert.equal(r.after, r.before, `json round trip failed for ${what}: literal was ${r.literal}`);
  }

  // And JSON NULL is not SQL NULL, stated on its own because it is the case that fails
  // without raising anything.
  const jsonNull = await dumpAndRestore('jsonb', `'null'`);
  assert.equal(jsonNull.before, 'null', 'the seed must actually be a JSON null, not a SQL NULL');
  assert.notEqual(jsonNull.literal, 'NULL',
    'a JSON null is being written as the SQL keyword NULL again. The column comes back SQL NULL, no '
    + 'error is raised at any point, and nothing downstream can tell the restore changed the row.');

  // An array column and a jsonb column holding the same JavaScript value still
  // take different literals, which is the original regression in one line.
  assert.equal(lit(['a', 'b'], '_text'), `'{"a","b"}'`);
  assert.equal(lit(['a', 'b'], 'jsonb'), `'["a","b"]'`);
});
test('no literal asserts a type, because the column already has one', async () => {
  // The regression in one assertion.
  const samples = [
    lit(['a', 'b'], '_text'),
    lit(['a', 'b'], 'jsonb'),
    lit({ a: 1 }, 'jsonb'),
    lit({ a: 1 }, 'json'),
    lit([], '_text'),
    lit([], 'jsonb'),
    lit('plain', 'text'),
  ];
  for (const s of samples) {
    assert.ok(!/::/.test(s), `a dump literal must carry no cast, got ${s}`);
  }
});

test('the scalar types the schema actually holds survive the trip', async () => {
  // Not exhaustive over Postgres, exhaustive over THIS schema: the column types
  // a Flock dump has to carry.
  const now = new Date('2026-08-13T19:44:32.725Z');

  // timestamptz still starts from a Date here, because a Date is what a CALLER hands the
  // app and this line is about lit() writing one correctly.
  const ts = await roundTrip('timestamptz', now);
  assert.equal(
    new Date(`${String(ts.back).replace(' ', 'T')}`.replace(/([+-]\d\d)$/, '$1:00')).toISOString(),
    now.toISOString(),
    'timestamptz written from a JS Date must still land on the same instant'
  );

  const buf = Buffer.from([0x00, 0xff, 0x27, 0x5c, 0x0a]);
  const by = await roundTrip('bytea', buf);
  assert.ok(buf.equals(by.back), 'bytea, including a NUL, a quote and a backslash byte');

  assert.equal((await roundTrip('boolean', true)).back, true, 'boolean true');
  assert.equal((await roundTrip('boolean', false)).back, false, 'boolean false');
  assert.equal((await roundTrip('integer', 0)).back, 0, 'integer zero, which is falsy');
  assert.equal((await roundTrip('integer', -42)).back, -42, 'a negative integer');
  assert.equal((await roundTrip('text', '')).back, '', 'the empty string, which is not NULL');
  assert.equal((await roundTrip('text', "o'brien")).back, "o'brien", 'an apostrophe in a name');
  assert.equal((await roundTrip('text', 'multi\nline\ttext')).back, 'multi\nline\ttext', 'newlines and tabs');
  assert.equal((await roundTrip('text', "\\'")).back, "\\'", 'a backslash next to a quote');

  // NULL is NULL in every column type, and must never become the string 'NULL'.
  for (const t of ['text', 'integer', 'timestamptz', 'jsonb', 'text[]', 'boolean']) {
    assert.equal((await roundTrip(t, null)).back, null, `NULL in a ${t} column`);
  }
});

test('a naive timestamp comes back as the same wall clock it went in as', async () => {
  // Four hours, on this box, with no error.
  const cases = [
    [`'2026-08-13 19:44:32.725'`, 'an ordinary row timestamp'],
    [`'2026-03-08 02:30:00'`, 'the spring-forward gap, an hour that does not exist in local time'],
    [`'2026-11-01 01:30:00'`, 'the fall-back hour, which happens twice in local time'],
    [`'2026-12-31 23:59:59.999999'`, 'microseconds, which a JS Date truncates'],
    [`'1999-01-01 00:00:00'`, 'a date before this machine\'s current DST rule'],
    [`'infinity'`, 'infinity, which new Date() cannot represent and toISOString() throws on'],
    [`'-infinity'`, 'negative infinity'],
  ];
  for (const [seed, what] of cases) {
    const r = await dumpAndRestore('timestamp', seed);
    assert.equal(r.after, r.before,
      `a naive timestamp did not survive the trip (${what}): the database held ${r.before}, `
      + `the dump wrote ${r.literal}, and the restore produced ${r.after}. `
      + 'flocks.event_time is the time a plan is FOR, so this is every plan in the product '
      + 'moving by the offset of whichever machine took the backup.');
  }
});

test('a timestamptz keeps its microseconds, its infinities and its out-of-Date years', async () => {
  const cases = [
    [`'2026-08-13 19:44:32.725123+00'`, 'microseconds, which is what NOW() writes into 85 columns of this schema'],
    [`'2026-08-13 19:44:32.725+00'`, 'milliseconds, the precision a Date happens to survive'],
    [`'infinity'`, 'infinity, which pg parses to the NUMBER Infinity and lit() turned into a SQL NULL'],
    [`'-infinity'`, 'negative infinity, the same'],
    [`'0001-01-01 00:00:00+00 BC'`, 'a BC date, whose toISOString() is year 0000 and ABORTS the restore'],
    [`'12026-08-13 00:00:00+00'`, 'a year past 9999, whose expanded toISOString() ABORTS the restore'],
    [`NULL`, 'a real SQL NULL, which must stay one'],
  ];
  for (const [seed, what] of cases) {
    const r = await dumpAndRestore('timestamptz', seed);
    assert.equal(r.after, r.before,
      `a timestamptz did not survive the trip (${what}): the database held ${r.before}, the dump wrote `
      + `${r.literal}, and the restore produced ${r.after}. Every created_at, updated_at, expires_at and `
      + 'settled_at in this schema is this type.');
  }

  // And the array form, which goes with it for the same reason _timestamp goes with
  // timestamp.
  for (const [seed, what] of [
    [`ARRAY['2026-08-13 19:44:32.725123+00'::timestamptz, NULL, 'infinity'::timestamptz]`,
      'timestamptz[] carrying microseconds, a real NULL element and an infinity'],
    [`'{}'::timestamptz[]`, 'an EMPTY timestamptz[], which is not NULL'],
  ]) {
    const r = await dumpAndRestore('timestamptz[]', seed);
    assert.equal(r.after, r.before, `timestamptz[] round trip failed for ${what}: literal was ${r.literal}`);
  }

  const stamp = Math.random().toString(36).slice(2, 10);
  const live = `tzlive_${stamp}`;
  const restored = `tzrest_${stamp}`;
  await client.query(`CREATE TABLE ${live} (v timestamptz)`);
  await client.query(`CREATE TABLE ${restored} (v timestamptz)`);
  await client.query(`INSERT INTO ${live} (v) VALUES ('2026-08-13 19:44:32.725123+00')`);
  try {
    for (const [dumpTz, restoreTz] of [
      ['UTC', 'UTC'],
      ['America/New_York', 'UTC'],
      ['UTC', 'Asia/Kolkata'],
      ['America/New_York', 'Asia/Kolkata'],
      ['Australia/Lord_Howe', 'America/Anchorage'],
    ]) {
      await client.query(`SET TIME ZONE '${dumpTz}'`);
      const { rows: [read] } = await client.query({ text: `SELECT v FROM ${live}`, types: DUMP_TYPES });
      const literal = lit(read.v, 'timestamptz');
      await client.query(`SET TIME ZONE '${restoreTz}'`);
      await client.query(`TRUNCATE ${restored}`);
      await client.query(`INSERT INTO ${restored} (v) VALUES (${literal})`);
      await client.query(`SET TIME ZONE 'UTC'`);
      const before = (await client.query(`SELECT v::text AS x FROM ${live}`)).rows[0].x;
      const after = (await client.query(`SELECT v::text AS x FROM ${restored}`)).rows[0].x;
      assert.equal(after, before,
        `a timestamptz dumped under ${dumpTz} and restored under ${restoreTz} landed on a different instant: `
        + `${before} -> ${after} via ${literal}`);
    }
  } finally {
    // Every other test in this file reads `v::text`, which for this type is rendered in
    // the SESSION's zone.
    await client.query(`SET TIME ZONE 'UTC'`);
  }
});

test('a date column survives the trip whatever side of UTC the dumping machine is on', async () => {
  // date has the same defect in waiting.
  for (const seed of [`'2026-08-13'`, `'2026-01-01'`, `'2026-12-31'`]) {
    const r = await dumpAndRestore('date', seed);
    assert.equal(r.after, r.before, `a date moved: ${r.before} -> ${r.after} via ${r.literal}`);
  }
});

test('a time column survives the trip, including the edges only postgres accepts', async () => {
  for (const seed of [`'19:30:00'`, `'00:00:00'`, `'23:59:59.999999'`, `'24:00:00'`]) {
    const r = await dumpAndRestore('time', seed);
    assert.equal(r.after, r.before, `a time moved: ${r.before} -> ${r.after} via ${r.literal}`);
  }
});

test('a float that is not finite keeps its value, and every other type still refuses to emit invalid SQL', async () => {
  // True, and irrelevant: pg only ever hands back a NaN from a float column, because
  // float4 and float8 are the only types that can hold one.
  for (const seed of [`'NaN'`, `'Infinity'`, `'-Infinity'`]) {
    const r = await dumpAndRestore('float8', seed);
    assert.equal(r.after, r.before, `float8 ${seed} became ${r.after} via ${r.literal}`);
  }
  const r4 = await dumpAndRestore('real', `'NaN'`);
  assert.equal(r4.after, r4.before, 'float4 NaN');

  for (const t of ['int4', 'int8', 'numeric', 'text', undefined]) {
    assert.equal(lit(NaN, t), 'NULL', `lit(NaN, ${t})`);
    assert.equal(lit(Infinity, t), 'NULL', `lit(Infinity, ${t})`);
  }
});

test('the remaining column types this schema holds survive the trip', async () => {
  // The types the sweep below finds that the cases above do not already cover one at a
  // time.
  const cases = [
    ['numeric(10,2)', `'12345678.91'`, 'bill_split_shares.amount, a user-typed money value'],
    ['numeric', `'NaN'`, 'numeric NaN, which unlike float8 has always round-tripped as a quoted string'],
    ['int8', `9007199254740993`, 'a bigint past 2^53, where a JS number stops being exact'],
    ['int2', `-32768`, 'the smallest smallint'],
    ['uuid', `'0f8fad5b-d9cb-469f-a165-70867728950e'`, 'guest_rsvps.guest_token'],
    ['varchar(20)', `'a''b\\c'`, 'a varchar holding a quote and a backslash'],
    // QUOTED, and that is the whole case.
    ['float8', `'-0.0'`, 'negative zero, which String() flattens to 0'],
    ['real', `'-0.0'`, 'float4 negative zero'],
    ['float8[]', `ARRAY['-0.0'::float8]`, 'a negative zero inside an array, which pgArrayBody flattened too'],
    ['float8', `5e-324`, 'the smallest subnormal double, where a lazy String() loses digits'],
    ['float8', `1.7976931348623157e308`, 'the largest finite double'],
    ['bytea', `'\\x0027225c0aff'`, 'bytea carrying a NUL, a quote and a backslash byte'],
    ['inet', `'203.0.113.9'`, 'inet, which this suite has always claimed to cover and did not'],
    // bpchar arrived with migration 130: sensor_table_states.state is CHAR(1), one letter
    // of f, s, w or c.
    ['char(1)', `'w'`, 'sensor_table_states.state, a one-letter table state'],
    ['char(4)', `'ab'`, 'a char shorter than its width, which comes back blank-padded'],
  ];
  for (const [sqlType, seed, what] of cases) {
    const r = await dumpAndRestore(sqlType, seed);
    assert.equal(r.after, r.before, `${what}: ${r.before} -> ${r.after} via ${r.literal}`);
  }
});

// So the schema is built here, from the migration chain, and the set of column types it
// actually contains is compared against the set exercised above.
const ROUND_TRIPPED = new Set([
  '_int4', '_text', 'bool', 'bpchar', 'bytea', 'date', 'float4', 'float8', 'int2', 'int4', 'int8',
  'json', 'jsonb', 'numeric', 'text', 'time', 'timestamp', 'timestamptz', 'uuid', 'varchar',
]);

test('every column type the migration chain produces has a case in this file', async () => {
  const { Pool } = require('pg');
  const bootstrap = new Client({
    host: '127.0.0.1', port: PG_PORT, user: 'postgres', password: 'postgres', database: 'postgres', ssl: false,
  });
  await bootstrap.connect();
  await bootstrap.query("CREATE DATABASE flock_dump_schema ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'");
  await bootstrap.end();

  const url = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/flock_dump_schema`;
  const pool = new Pool({ connectionString: url, ssl: false });
  try {
    // The same entry point BACKUP-AND-VERIFICATION.md's restore procedure runs.
    await require('../db/migrate').migrate(pool);

    const { rows } = await pool.query(`
      SELECT t.typname, count(*)::int AS n, min(c.relname || '.' || a.attname) AS example
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_type t ON t.oid = a.atttypid
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
       GROUP BY t.typname
       ORDER BY t.typname`);

    assert.ok(rows.length >= 10,
      `the sweep found ${rows.length} column types, which means the chain did not build the schema`);

    const uncovered = rows.filter((r) => !ROUND_TRIPPED.has(r.typname));
    assert.deepEqual(uncovered.map((r) => `${r.typname} (${r.n} columns, e.g. ${r.example})`), [],
      'a migration has introduced a column type that nothing in this file round-trips through a real\n'
      + 'restore. Add a case to the tests above and the type name to ROUND_TRIPPED, or the backup\n'
      + 'silently starts carrying a type lit() has never been asked about. Two already went wrong this\n'
      + 'way: text[] (the ::jsonb cast, which made the whole file unrestorable) and timestamp (the\n'
      + 'four-hour shift), and both were invisible until somebody wrote the case down.\n\n'
      + 'interval is the one waiting: pg parses it into a plain object, lit falls through to\n'
      + 'JSON.stringify, and the restore dies on `invalid input syntax for type interval`. There is no\n'
      + 'interval column today, which is the only reason it is not a live defect.');

    // And the other direction, so the list cannot rot into naming types that
    // left the schema years ago.
    const live = new Set(rows.map((r) => r.typname));
    // float4/json are held deliberately: the schema has no column of either
    // today, and both are one migration away (a REAL score, a json payload).
    const stale = [...ROUND_TRIPPED].filter((t) => !live.has(t) && !['float4', 'json'].includes(t));
    assert.deepEqual(stale, [],
      'ROUND_TRIPPED names types this schema no longer has. A stale entry lets a real gap hide behind '
      + 'a list that looks complete.');
  } finally {
    await pool.end().catch(() => {});
  }
});


// The catalog read from main(), narrowed to one table. Kept in the same shape so
// the columns this test feeds createTableStatement are the columns the dump does.
async function ddlColumns(table) {
  const { rows } = await client.query(
    `SELECT c.relname   AS table_name,
            a.attname   AS column_name,
            format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null,
            pg_get_expr(d.adbin, d.adrelid) AS default_expr
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [table]
  );
  return rows;
}

test('a table no migration creates is rebuilt from the dump, column for column', async () => {
  await client.query(`
    CREATE TABLE ddl_weekly_w1 (
      id            integer NOT NULL,
      venue_name    character varying(50) DEFAULT 'unknown'::character varying,
      busyness_pct  numeric(10,2),
      score         double precision,
      google_types  text[],
      observed_at   timestamp without time zone,
      collected_at  timestamp with time zone DEFAULT now() NOT NULL,
      payload       jsonb DEFAULT '{}'::jsonb
    )`);
  const before = await ddlColumns('ddl_weekly_w1');
  const stmt = createTableStatement('ddl_weekly_w1', before);

  assert.match(stmt, /^CREATE TABLE IF NOT EXISTS "ddl_weekly_w1" \(/,
    'the IF NOT EXISTS is the whole reason this is safe to emit for all 66 tables');

  // A database built from the migration chain alone does not have this table.
  await client.query('DROP TABLE ddl_weekly_w1');
  await client.query(stmt);

  assert.deepEqual(await ddlColumns('ddl_weekly_w1'), before,
    'the rebuilt table differs from the one the rows were read out of');

  // And it actually takes the rows. lit() writes the literals; this is the
  // INSERT the dump would emit for them.
  const cols = ['id', 'venue_name', 'busyness_pct', 'score', 'google_types', 'observed_at', 'collected_at', 'payload'];
  const vals = [
    lit(7, 'int4'), lit("O'Malley's", 'varchar'), lit('12.50', 'numeric'), lit(0.5, 'float8'),
    lit(['bar', 'night_club'], '_text'), lit('2026-08-13 19:44:32.725', 'timestamp'),
    lit('2026-08-13 15:44:32.725123-04', 'timestamptz'), lit({ a: 1 }, 'jsonb'),
  ];
  await client.query(`INSERT INTO ddl_weekly_w1 (${cols.join(', ')}) VALUES (${vals.join(', ')})`);
  const { rows } = await client.query('SELECT count(*)::int AS n FROM ddl_weekly_w1');
  assert.equal(rows[0].n, 1);
});

test('the same statement is a no-op against a table the migrations already built', async () => {
  await client.query('CREATE TABLE ddl_existing (id serial PRIMARY KEY, note text NOT NULL)');
  await client.query(`INSERT INTO ddl_existing (note) VALUES ('kept')`);

  const stmt = createTableStatement('ddl_existing', await ddlColumns('ddl_existing'));
  assert.ok(stmt.includes(`DEFAULT nextval('ddl_existing_id_seq'::regclass)`),
    'the SERIAL default has to be in the statement for this test to be measuring anything');

  await client.query(stmt);
  await client.query(stmt);

  const { rows } = await client.query('SELECT note FROM ddl_existing');
  assert.deepEqual(rows, [{ note: 'kept' }], 'the no-op touched the data');

  // The DDL deliberately carries no keys or constraints, and re-running it must
  // not have removed the ones the migration put there either.
  const { rows: [pk] } = await client.query(
    `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'ddl_existing'::regclass AND contype = 'p'`
  );
  assert.equal(pk.n, 1, 'the primary key the migration created is gone');
});
