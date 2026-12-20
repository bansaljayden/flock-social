// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.MODERATION_ALERT_EMAIL = 'jayden@example.com';
// The alert goes through services/opsAlert.js, which also pushes to each ADMIN_USER_IDS
// account.
delete process.env.ADMIN_USER_IDS;

// The clock is pinned to the middle of a UTC day (helpers/pinnedClock.js) before the
// service loads.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 6, 15, 12, 0, 0));
test.after(() => pinnedClock.restore());

const pool = require('../config/database');

let freshRows = 1;
// Default to a healthy full window, so a test that cares only about volume says so by
// setting freshRows alone.
let freshHours = 26;
let queryError = null;
const ledger = new Set();
pool.query = async (text) => {
  if (queryError) throw queryError;
  const sql = String(text).replace(/\s+/g, ' ');
  if (sql.includes('DELETE FROM ops_alert_ledger')) {
    ledger.clear();
    return { rows: [] };
  }
  if (sql.includes('INSERT INTO ops_alert_ledger')) {
    const key = 'collection_heartbeat:' + new Date().toISOString().slice(0, 10);
    if (ledger.has(key)) return { rows: [] };
    ledger.add(key);
    return { rows: [{ sent_on: key }] };
  }
  return { rows: [{ n: freshRows, hours: freshHours }] };
};

const sent = [];
// The stub keeps the real contract.
let sendThrows = false;
let sendResult = null;
require('../services/emailService').sendEmail = async (msg) => {
  if (sendThrows) throw new Error('resend is down');
  if (sendResult) return sendResult;
  sent.push(msg);
  return { sent: true, id: 'test' };
};

const hb = require('../services/collectionHeartbeat');

test('a healthy day means silence', async () => {
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  // The trailing 26 hours as measured in production on 2026-09-06.
  freshRows = 3779;
  freshHours = 26;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 0);
});

test('a run that died partway still alerts, and says so', async () => {
  // The shape a throttle wall produces: the run started, wrote a handful
  // of rows, and aborted. A nonzero test would have stayed silent here.
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  freshRows = 20;
  freshHours = 26;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 1, 'twenty rows against roughly 3,000 is a failure, not a day');
  assert.match(sent[0].subject, /failing partway/);
  assert.match(sent[0].text, /Only 20 live crowd observations/);
});

test('the floor is sized for the hourly cadence, not the old nightly one', async () => {
  // Anything that lowers the floor back under a real collapse has to fail here.
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  freshRows = 250;
  freshHours = 26;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 1, '250 rows is a 93% collapse and must alarm');
  assert.match(sent[0].subject, /failing partway/);
});

test('a collector whose rows stopped landing alarms while its row count still looks fine', async () => {
  // The failure the row floor cannot see.
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  freshRows = 1800;
  freshHours = 6;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 1, '1,800 rows over 6 of 26 hours is a stopped cron');
  assert.match(sent[0].subject, /stopped landing rows/);
  assert.match(sent[0].text, /only across 6 distinct hours/,
    'the email distinguishes a stopped cron from a throttled one');
  // The email must not blame the schedule alone; it names the vendor-side cause and the
  // log line that tells the two apart.
  assert.match(sent[0].text, /BestTime is returning no live readings/);
  assert.match(sent[0].text, /wrote 0 rows/);
});

test('a stopped pipeline mails once per day, even across restarts', async () => {
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  freshRows = 0;
  await hb.runCollectionHeartbeat();
  // A deploy restarts the process; the ledger, not process memory, must be
  // what remembers. reset() models the restart.
  hb.__test.reset();
  await hb.runCollectionHeartbeat();
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 1, 'a redeploy must not re-mail the same day, 2026-09-01 did exactly that twice');
  assert.match(sent[0].subject, /collection has stopped/);
  assert.strictEqual(sent[0].to, 'jayden@example.com');
  assert.match(sent[0].text, /BESTTIME/, 'the email names where to look first');
});

test('a database failure is caught, never thrown', async () => {
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  queryError = new Error('database blip');
  await assert.doesNotReject(() => hb.runCollectionHeartbeat());
  queryError = null;
  assert.strictEqual(sent.length, 0);
});

test('a failed send releases the day claim instead of buying silence', async () => {
  // The claim is taken before the send so concurrent sweeps cannot double mail.
  hb.__test.reset();
  ledger.clear();
  sent.length = 0;
  freshRows = 0;
  sendThrows = true;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 0, 'nothing was sent');
  assert.strictEqual(ledger.size, 0, 'the claim was released, so the next sweep can retry');
  sendThrows = false;
  await hb.runCollectionHeartbeat();
  assert.strictEqual(sent.length, 1, 'the retry sends once the provider recovers');
});

test('a send that RESOLVES as failed releases the claim too, and is not logged as mailed', async () => {
  // The shape every real failure takes.
  const MAILED = /Alert sent by|Alert mailed|\[HEARTBEAT\] Collection \w+:/;
  const capture = async (fn) => {
    const logged = [];
    const realError = console.error;
    console.error = (...a) => logged.push(a.join(' '));
    try {
      await fn();
    } finally {
      console.error = realError;
    }
    return logged;
  };
  for (const failure of [
    { sent: false, error: 'Too many requests', refused: true },
    { sent: false, error: 'This operation was aborted' },
    { sent: false, error: 'per-recipient daily cap', refused: true },
    { sent: false, skipped: true },
  ]) {
    hb.__test.reset();
    ledger.clear();
    sent.length = 0;
    freshRows = 0;
    sendResult = failure;
    const logged = await capture(() => hb.runCollectionHeartbeat());
    assert.strictEqual(ledger.size, 0, `${JSON.stringify(failure)} kept the day's claim, so nothing retries until tomorrow`);
    assert.ok(!logged.some((l) => MAILED.test(l)), `${JSON.stringify(failure)} was logged as mailed`);
    assert.ok(logged.some((l) => /NOT delivered/.test(l)), 'the failure is said out loud');
    assert.ok(logged.some((l) => /collection has stopped, and the alert was NOT delivered/.test(l)),
      'the failure line names what went unreported');

    sendResult = null;
    const recovered = await capture(() => hb.runCollectionHeartbeat());
    assert.strictEqual(sent.length, 1, 'the next sweep mails once the provider recovers');
    assert.ok(recovered.some((l) => MAILED.test(l)), 'a delivered alert is logged as sent');
    assert.ok(!recovered.some((l) => /NOT delivered/.test(l)), 'and not as undelivered');
  }
});

test('the kill switch works and defaults open', () => {
  assert.strictEqual(hb.heartbeatEnabled(), true, 'default is on');
  process.env.HEARTBEAT_DISABLED = 'TRUE';
  assert.strictEqual(hb.heartbeatEnabled(), false, 'case-insensitive kill switch');
  delete process.env.HEARTBEAT_DISABLED;
});

test('the collection heartbeat has a switch of its own, which leaves the cost heartbeat on', () => {
  const cost = require('../services/costHeartbeat');
  const saved = { all: process.env.HEARTBEAT_DISABLED, one: process.env.COLLECTION_HEARTBEAT_DISABLED };
  try {
    delete process.env.HEARTBEAT_DISABLED;
    process.env.COLLECTION_HEARTBEAT_DISABLED = 'True';
    assert.strictEqual(hb.heartbeatEnabled(), false, 'the collection alert is off');
    assert.strictEqual(cost.costHeartbeatEnabled(), true, 'the cost alerts are not');
    process.env.COLLECTION_HEARTBEAT_DISABLED = 'false';
    assert.strictEqual(hb.heartbeatEnabled(), true, 'only the literal true turns it off');
    // The shared switch still stops both.
    process.env.HEARTBEAT_DISABLED = 'true';
    assert.strictEqual(hb.heartbeatEnabled(), false);
    assert.strictEqual(cost.costHeartbeatEnabled(), false);
  } finally {
    if (saved.all === undefined) delete process.env.HEARTBEAT_DISABLED; else process.env.HEARTBEAT_DISABLED = saved.all;
    if (saved.one === undefined) delete process.env.COLLECTION_HEARTBEAT_DISABLED; else process.env.COLLECTION_HEARTBEAT_DISABLED = saved.one;
  }
});

test('server boot wires the heartbeat on an hourly interval', () => {
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(SRC, /runCollectionHeartbeat, HEARTBEAT_MS/);
});
