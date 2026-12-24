'use strict';
// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pool = require('../config/database');

const db = { log: [], fail: false, rowCount: 0, rowsByCall: null };
pool.query = (sql, params) => {
  if (db.fail) return Promise.reject(new Error('connection terminated unexpectedly'));
  db.log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] });
  const rows = db.rowsByCall ? (db.rowsByCall.shift() || []) : [];
  return Promise.resolve({ rows, rowCount: db.rowsByCall ? rows.length : db.rowCount });
};

const sweep = require('../services/flockSweep');
const { runFlockCompletionSweep, flockSweepEnabled, graceHours, DEFAULT_GRACE_HOURS } = sweep;

function reset() {
  db.log = [];
  db.fail = false;
  db.rowCount = 0;
  db.rowsByCall = null;
  delete process.env.FLOCK_COMPLETE_AFTER_HOURS;
  delete process.env.FLOCK_SWEEP_ENABLED;
}

const lastSql = () => db.log[db.log.length - 1].sql;


test('the sweep moves confirmed flocks to completed and touches nothing else', async () => {
  reset();
  await runFlockCompletionSweep();
  assert.equal(db.log.length, 1, 'one statement per sweep');
  const sql = lastSql();
  assert.match(sql, /UPDATE flocks/i);
  assert.match(sql, /SET status = CASE WHEN status = 'confirmed' THEN 'completed' ELSE 'cancelled' END/i);
  // The three halves of the predicate, each of which is a separate way to
  // close a plan that is not over.
  assert.match(sql, /WHERE status IN \('planning', 'confirmed'\)/i);
  assert.match(sql, /event_time IS NOT NULL/i);
  assert.match(sql, /event_time < \(NOW\(\) AT TIME ZONE 'UTC'\) - make_interval\(hours => \$1::int\)/i,
    'the comparison must not depend on the Postgres session TimeZone');
});

test('one pass is a bounded loop of bounded statements, not one unbounded UPDATE', async () => {
  reset();
  // config/database.js caps every pooled statement at 15 seconds.
  db.rowCount = sweep.SWEEP_BATCH_SIZE;
  const moved = await runFlockCompletionSweep();
  assert.match(db.log[0].sql, /LIMIT \$2::int/i, 'the statement must carry a row limit');
  assert.equal(db.log[0].params[1], sweep.SWEEP_BATCH_SIZE);
  assert.equal(db.log.length, sweep.SWEEP_MAX_BATCHES,
    'a full batch means more may remain, so the pass keeps going until it is capped');
  assert.equal(moved, sweep.SWEEP_BATCH_SIZE * sweep.SWEEP_MAX_BATCHES);
});

test('a short batch ends the pass, so the steady state is still one statement', async () => {
  reset();
  db.rowCount = 2;
  const moved = await runFlockCompletionSweep();
  assert.equal(moved, 2);
  assert.equal(db.log.length, 1, 'only a FULL batch can have left anything behind');
});

test('a failure part way through reports the batches that did commit', async () => {
  reset();
  // Reporting zero would say the pass achieved nothing.
  db.rowCount = sweep.SWEEP_BATCH_SIZE;
  let calls = 0;
  const real = pool.query;
  pool.query = (sql, params) => {
    calls += 1;
    if (calls > 2) return Promise.reject(new Error('canceling statement due to statement timeout'));
    return real(sql, params);
  };
  const moved = await runFlockCompletionSweep();
  pool.query = real;
  assert.equal(moved, sweep.SWEEP_BATCH_SIZE * 2);
});

test('a planning flock past its night is cancelled, never completed', async () => {
  reset();
  await runFlockCompletionSweep();
  // Cancelled says what is true.
  const sql = lastSql();
  assert.match(sql, /WHERE status IN \('planning', 'confirmed'\)/);
  assert.match(sql, /CASE WHEN status = 'confirmed' THEN 'completed' ELSE 'cancelled' END/);
  assert.ok(!/status <>|status !=/i.test(sql), 'a set of two, never a negation that would sweep completed rows');
  assert.match(sql, /RETURNING id, status/);
});

test('overlapping passes cannot rewrite a finished plan or close one whose time just moved', async () => {
  reset();
  await runFlockCompletionSweep();
  const sql = lastSql();
  // The inner select skips rows another writer holds, and the outer UPDATE asks the
  // status and time questions again.
  assert.match(sql, /LIMIT \$2::int FOR UPDATE SKIP LOCKED \)/,
    'the batch is claimed, and a row another pass or a host edit holds is skipped rather than waited on');
  const outer = sql.slice(sql.indexOf('FOR UPDATE SKIP LOCKED )'));
  assert.match(outer, /^FOR UPDATE SKIP LOCKED \) AND status IN \('planning', 'confirmed'\) AND event_time IS NOT NULL AND web_weekly_zone IS NULL AND event_time < \(NOW\(\) AT TIME ZONE 'UTC'\) - make_interval\(hours => \$1::int\) RETURNING id, status$/,
    'the outer UPDATE re-checks the status and the time on the row it actually writes');
  assert.match(sql.slice(0, sql.indexOf('FOR UPDATE SKIP LOCKED )')), /AND web_weekly_zone IS NULL AND event_time </,
    'a plan that is on every week is moved by its own pass, never closed by this one');
});

test('the grace window is measured from event_time, not from created_at', async () => {
  reset();
  await runFlockCompletionSweep();
  assert.ok(!/created_at/i.test(lastSql()),
    'created_at is when the plan was made, which says nothing about when its night ended');
});


test('a second pass has nothing left to move', async () => {
  reset();
  db.rowCount = 3;
  const first = await runFlockCompletionSweep();
  assert.equal(first, 3);
  db.rowCount = 0;
  const second = await runFlockCompletionSweep();
  assert.equal(second, 0);
  assert.equal(db.log[0].sql, db.log[1].sql, 'the sweep is one fixed statement');
});


test('a database failure resolves instead of crashing the timer', async () => {
  reset();
  db.fail = true;
  const n = await runFlockCompletionSweep();
  assert.equal(n, 0, 'a failed sweep reports nothing moved');
});


test('the default window is twelve hours, so a 9 PM plan closes the next morning', async () => {
  reset();
  assert.equal(DEFAULT_GRACE_HOURS, 12);
  assert.equal(graceHours(), 12);
  await runFlockCompletionSweep();
  assert.deepEqual(db.log[0].params, [12, sweep.SWEEP_BATCH_SIZE]);
});

test('FLOCK_COMPLETE_AFTER_HOURS moves the window without a deploy', async () => {
  reset();
  process.env.FLOCK_COMPLETE_AFTER_HOURS = '6';
  await runFlockCompletionSweep();
  assert.deepEqual(db.log[0].params, [6, sweep.SWEEP_BATCH_SIZE]);
});

test('an unreadable or out-of-range window falls back to the default', () => {
  for (const bad of ['', '   ', 'soon', '0', '-4', '100000', 'NaN']) {
    reset();
    process.env.FLOCK_COMPLETE_AFTER_HOURS = bad;
    assert.equal(graceHours(), DEFAULT_GRACE_HOURS,
      `"${bad}" must not become the live grace window`);
  }
});

test('the sweep can be switched off, and is on unless it is', async () => {
  reset();
  assert.equal(flockSweepEnabled(), true, 'default ON');
  process.env.FLOCK_SWEEP_ENABLED = 'false';
  assert.equal(flockSweepEnabled(), false);
  const n = await runFlockCompletionSweep();
  assert.equal(n, 0);
  assert.equal(db.log.length, 0, 'a disabled sweep issues no statement at all');
  reset();
});


const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('the sweep is registered on a timer in server.js', () => {
  assert.match(SERVER, /require\('\.\/services\/flockSweep'\)/);
  assert.match(SERVER, /flockSweepInterval = setInterval\(\(\) => runFlockCompletionSweep\(io\), FLOCK_SWEEP_INTERVAL_MS\)/);
  assert.match(SERVER, /flockSweepKickoff = setTimeout\(\(\) => runFlockCompletionSweep\(io\)/);
});

test('both handles are cleared in shutdown, so no sweep fires into a closing pool', () => {
  const start = SERVER.indexOf('function shutdown(');
  assert.ok(start > -1);
  const body = SERVER.slice(start, SERVER.indexOf('process.on(\'SIGTERM\'', start));
  assert.match(body, /clearInterval\(flockSweepInterval\)/);
  assert.match(body, /clearTimeout\(flockSweepKickoff\)/);
});

test('a swept flock is announced to its members over their user rooms', async () => {
  // The sweep now fans out per accepted member, and treats io as optional so the
  // predicate tests above (which pass none) run exactly as before.
  reset();
  db.rowsByCall = [
    [{ id: 7 }, { id: 9 }],
    [{ flock_id: 7, user_id: 1 }, { flock_id: 7, user_id: 2 }, { flock_id: 9, user_id: 1 }],
  ];
  const emits = [];
  const io = { to: (room) => ({ emit: (event, payload) => emits.push({ room, event, payload }) }) };
  const n = await runFlockCompletionSweep(io);
  assert.strictEqual(n, 2);
  const memberQuery = db.log.find((q) => q.sql.includes('FROM flock_members'));
  assert.ok(memberQuery, 'members are read for the fan-out');
  assert.deepStrictEqual(memberQuery.params[0], [7, 9]);
  // Invitees hear it too, so a stale invite card leaves (lifecycle audit).
  assert.match(memberQuery.sql, /status IN \('accepted', 'invited'\)/);
  assert.deepStrictEqual(emits, [
    { room: 'user:1', event: 'flock_updated', payload: { flockId: 7, status: 'completed' } },
    { room: 'user:2', event: 'flock_updated', payload: { flockId: 7, status: 'completed' } },
    { room: 'user:1', event: 'flock_updated', payload: { flockId: 9, status: 'completed' } },
  ]);
});

test('a fan-out failure never reaches the timer, and the move still counts', async () => {
  reset();
  db.rowsByCall = [[{ id: 4 }], [{ flock_id: 4, user_id: 8 }]];
  const io = { to: () => { throw new Error('adapter gone'); } };
  const n = await runFlockCompletionSweep(io);
  assert.strictEqual(n, 1, 'the committed move is reported despite the failed fan-out');
});

test('the sweep does not write a research_analytics row', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'flockSweep.js'), 'utf8');
  // Deliberate, and worth pinning: that row records `flock_completed: true` and a time to
  // confirmation, and for a swept flock nobody observed either.
  assert.ok(!/INSERT INTO research_analytics/i.test(src));
});
