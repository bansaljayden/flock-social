'use strict';
// `-- @requires table x` / `-- @requires column t.c` are post-conditions that
// db/migrate.js checks after a file runs and before it records the row.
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

const { findMissingRequirements } = require('../db/migrate');

const PG_PORT = pickEmbeddedPgPort('migrationSearchPath');

let pg;
let client;
let dataDir;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-searchpath-pg-'));
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'migrationSearchPath', port: PG_PORT, databaseDir: dataDir,
  });
  await startEmbeddedPostgres(pg);
  client = new Client({
    host: '127.0.0.1', port: PG_PORT, user: 'postgres', password: 'postgres', database: 'postgres',
  });
  await client.connect();

  // A database whose search_path starts with a schema of its own.
  await client.query('CREATE SCHEMA migrations');
  await client.query('SET search_path = migrations, public');
  await client.query(`CREATE TABLE migrations.schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())`);
  await client.query('CREATE TABLE public.venue_feedback (id serial primary key, crowd_level int)');
});

test.after(async () => {
  if (client) await client.end().catch(() => {});
  if (pg) await pg.stop().catch(() => {});
  removeTempDir(dataDir, 'migrationSearchPath');
});

test('the premise: current_schema() is not where an unqualified name resolves', async () => {
  const { rows } = await client.query(
    "SELECT current_schema() AS cur, to_regclass('venue_feedback')::text AS resolved");
  assert.equal(rows[0].cur, 'migrations',
    'the ledger schema is first in the path, so it is current_schema()');
  assert.equal(rows[0].resolved, 'venue_feedback',
    'and the unqualified name still resolves, to the table in public');
  const { rows: nsp } = await client.query(
    "SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass('venue_feedback')");
  assert.equal(nsp[0].nspname, 'public',
    'if these two ever agree the rest of this file is testing nothing');
});

test('an unqualified requirement is met by the table the search path resolves to', async () => {
  // The unqualified DDL a migration runs, against the same connection, first.
  await client.query('ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS served_prediction_id INTEGER');

  const missing = await findMissingRequirements(client, [
    { kind: 'table', schema: null, table: 'venue_feedback' },
    { kind: 'column', schema: null, table: 'venue_feedback', column: 'served_prediction_id' },
  ]);
  assert.deepEqual(missing, [],
    'the column is on the table the ALTER reached and the application reads, so it is not missing');
});

test('a relation the search path does NOT resolve to cannot satisfy an unqualified requirement', async () => {
  // Same name, earlier schema, without the column.
  await client.query('CREATE TABLE migrations.venue_feedback (id serial primary key)');
  try {
    const { rows } = await client.query(
      "SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass('venue_feedback')");
    assert.equal(rows[0].nspname, 'migrations', 'the shadow now wins the lookup');

    const missing = await findMissingRequirements(client, [
      { kind: 'column', schema: null, table: 'venue_feedback', column: 'served_prediction_id' },
    ]);
    assert.deepEqual(missing, ['column venue_feedback.served_prediction_id'],
      'the visible table has no such column, and a copy in another schema does not make it present');
  } finally {
    await client.query('DROP TABLE migrations.venue_feedback');
  }
});

test('a schema-qualified requirement means that schema and no other', async () => {
  await client.query('CREATE TABLE migrations.venue_feedback (id serial primary key)');
  try {
    const met = await findMissingRequirements(client, [
      { kind: 'table', schema: 'public', table: 'venue_feedback' },
      { kind: 'column', schema: 'public', table: 'venue_feedback', column: 'served_prediction_id' },
    ]);
    assert.deepEqual(met, [], 'public.venue_feedback has the column, whatever is shadowing the bare name');

    const unmet = await findMissingRequirements(client, [
      { kind: 'column', schema: 'migrations', table: 'venue_feedback', column: 'served_prediction_id' },
    ]);
    assert.deepEqual(unmet, ['column migrations.venue_feedback.served_prediction_id'],
      'the shadow really does lack it, and naming a schema must not fall back to searching the path');
  } finally {
    await client.query('DROP TABLE migrations.venue_feedback');
  }
});

test('something that is genuinely absent is still reported missing', async () => {
  const missing = await findMissingRequirements(client, [
    { kind: 'table', schema: null, table: 'no_such_table' },
    { kind: 'column', schema: null, table: 'venue_feedback', column: 'no_such_column' },
    { kind: 'table', schema: 'no_such_schema', table: 'venue_feedback' },
  ]);
  assert.deepEqual(missing.sort(), [
    'column venue_feedback.no_such_column',
    'table no_such_schema.venue_feedback',
    'table no_such_table',
  ]);
});

test('a schema that is not on the search path at all cannot satisfy an unqualified requirement', async () => {
  await client.query('CREATE SCHEMA IF NOT EXISTS attic');
  await client.query('CREATE TABLE IF NOT EXISTS attic.forgotten_table (id serial primary key, ghost int)');
  const missing = await findMissingRequirements(client, [
    { kind: 'table', schema: null, table: 'forgotten_table' },
    { kind: 'column', schema: null, table: 'forgotten_table', column: 'ghost' },
  ]);
  assert.deepEqual(missing.sort(), [
    'column forgotten_table.ghost',
    'table forgotten_table',
  ]);
});
