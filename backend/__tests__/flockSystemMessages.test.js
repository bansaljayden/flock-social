const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { fakeSocket, fakeIo } = require('./helpers/fakeChatSocket');
const answerSql = require('./helpers/answerSql');

const pool = require('../config/database');
const { SYSTEM_KINDS, writeSystemMessage } = require('../utils/systemMessages');

test.after(() => { pool.end?.().catch(() => {}); });

test('writeSystemMessage refuses an empty value and an unknown kind', async () => {
  const calls = [];
  pool.query = async (sql) => { calls.push(sql); return { rows: [{ id: 1 }] }; };
  assert.strictEqual(await writeSystemMessage(3, 1, SYSTEM_KINDS.VENUE_SET, '   '), null,
    'an empty row draws a grey line the reader has to interpret, and message_text is NOT NULL');
  assert.strictEqual(await writeSystemMessage(3, 1, 'not_a_kind', 'Kome'), null);
  assert.strictEqual(calls.length, 0, 'neither may reach the database');
});

const HANDLERS_SRC = fs.readFileSync(path.join(__dirname, '..', 'sockets', 'handlers.js'), 'utf8').replace(/\r\n/g, '\n');
const ROUTES_SRC = fs.readFileSync(path.join(__dirname, '..', 'routes', 'messages.js'), 'utf8').replace(/\r\n/g, '\n');
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', 'migrations', '067_flock_system_messages.sql'), 'utf8'
).replace(/\r\n/g, '\n');

test("no client-facing type list learned 'system'", () => {
  /* Four lists stand between the wire and that: two allowedTypes on the socket sends, two
     express-validator isIn chains. */
  const allowed = HANDLERS_SRC.match(/const allowedTypes = \[[^\]]*\]/g) || [];
  assert.strictEqual(allowed.length, 2, 'both socket send paths still clamp the type');
  for (const list of allowed) {
    assert.ok(!list.includes('system'), `a socket send path accepts 'system': ${list}`);
  }

  const validators = ROUTES_SRC.match(/'message type'\)\.isIn\(\[[^\]]*\]\)/g) || [];
  assert.strictEqual(validators.length, 2, 'both REST senders still validate the type');
  for (const v of validators) {
    assert.ok(!v.includes('system'), `a REST validator accepts 'system': ${v}`);
  }
});


test('the migration widens the CHECK rather than leaving it to drift again', () => {
  assert.match(MIGRATION, /DROP CONSTRAINT IF EXISTS messages_message_type_check/);
  assert.match(MIGRATION, /CHECK \(message_type IN \('text', 'venue_card', 'image', 'system'\)\)/);
  assert.match(MIGRATION, /ADD COLUMN IF NOT EXISTS system_kind VARCHAR\(32\)/);
});

test('system_kind carries NO check constraint, deliberately', () => {
  /* The client renders an unknown kind as nothing, so an unrecognised value is inert
     instead of fatal. */
  assert.ok(!/system_kind[^;]*CHECK/i.test(MIGRATION),
    'a CHECK here recreates the drift that made system rows unstorable for months');
});
