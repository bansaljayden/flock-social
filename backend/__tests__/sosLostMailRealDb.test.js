'use strict';
// An SOS whose mail provider is slow, silent or refusing, and the all-clear that follows it.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('sosLostMailRealDb');
const DB_NAME = 'flock_sos_lost_mail_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-sos-lost-mail-real-db';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const TAKEN = { sent: true, id: 'm' };
const NO_ANSWER = { sent: false, error: 'socket hang up' };
const REFUSED = { sent: false, error: 'invalid address', refused: true };

const emailService = require('../services/emailService');
let mails = [];
let answer = async () => TAKEN;
emailService.sendEmail = async (message) => {
  const mail = { to: message.to, subject: message.subject, html: message.html, settled: false };
  mails.push(mail);
  const result = await answer(message);
  mail.settled = true;
  return result;
};
const alarms = () => mails.filter((m) => /Emergency Alert/.test(m.subject));
const allClears = () => mails.filter((m) => / is OK$/.test(m.subject));

let pg;
let pool;
let dataDir;
let server;
let base;
let signUserToken;
let safety;

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-sos-lost-mail-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'sosLostMailRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);
  ({ signUserToken } = require('../middleware/auth'));
  safety = require('../routes/safety');
  const app = express();
  app.use(express.json());
  app.use('/api/safety', safety);
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}/api/safety`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'sosLostMailRealDb');
});

test.beforeEach(() => {
  mails = [];
  answer = async () => TAKEN;
  safety.__test.resetCancels();
});

let seq = 0;
async function person(...contacts) {
  seq += 1;
  const row = (await pool.query(
    "INSERT INTO users (email, password, name, email_verified) VALUES ($1, 'x', 'Ava', TRUE) RETURNING *",
    [`sos${seq}@flocktest.dev`]
  )).rows[0];
  for (const [i, name] of contacts.entries()) {
    await pool.query(
      'INSERT INTO trusted_contacts (user_id, contact_name, contact_phone, contact_email) VALUES ($1, $2, $3, $4)',
      [row.id, name, `555010${seq}${i}`, `${name.toLowerCase()}${seq}@example.com`]
    );
  }
  const token = signUserToken(row);
  const post = async (route, body = {}) => {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    id: row.id,
    press: () => post('/alert', { includeLocation: false, fresh: true }),
    imOk: () => post('/alert/cancel'),
    // Time passing, for the holds that count from an alert's own time.
    later: (ago) => pool.query(
      'UPDATE emergency_alerts SET created_at = created_at - $2::interval WHERE user_id = $1', [row.id, ago]
    ),
    without: (name) => pool.query('DELETE FROM trusted_contacts WHERE user_id = $1 AND contact_name = $2', [row.id, name]),
    row: async () => (await pool.query('SELECT * FROM emergency_alerts WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [row.id])).rows[0],
  };
}

// Holds every alarm until `let` is called with what the provider finally says.
function holdAlarms() {
  let release;
  const gate = new Promise((r) => { release = r; });
  answer = (m) => (/Emergency Alert/.test(m.subject) ? gate : Promise.resolve(TAKEN));
  return (result) => release(result);
}

async function until(check, what) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`never happened: ${what}`);
}

test('"I\'m OK" pressed while the alarm is still being mailed waits for it, then goes to whoever got it', async () => {
  const ava = await person('Mum', 'Dad');
  const answerAlarms = holdAlarms();
  const pressed = ava.press();
  await until(() => alarms().length === 2, 'both alarms are with the provider');

  const names = (r) => r.contact_recipients.map((c) => [c.name, c.unconfirmed]);
  assert.deepStrictEqual(names(await ava.row()), [['Mum', true], ['Dad', true]], 'a restart now would still know who');

  let done = false;
  const ok = ava.imOk().then((r) => { done = true; return r; });
  await until(async () => (await ava.row()).withdrawn_at !== null, 'the stand-down is on the row');
  assert.strictEqual(done, false, 'it is not "nothing to stand down"');
  assert.strictEqual(allClears().length, 0, 'and it does not overtake the alarm');

  answerAlarms(TAKEN);
  const res = await ok;
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.message, 'Mum and Dad have been told you are OK');
  assert.deepStrictEqual(allClears().map((m) => m.to).sort(), alarms().map((m) => m.to).sort());
  assert.ok(allClears().every((m) => /has withdrawn the emergency alert you were sent/.test(m.html)));
  assert.strictEqual((await pressed).status, 200);
  assert.deepStrictEqual(names(await ava.row()), [['Mum', undefined], ['Dad', undefined]]);
});

test('if that alarm then reaches nobody, the stand-down says so, mails nobody and costs nothing', async () => {
  const ava = await person('Mum');
  const answerAlarms = holdAlarms();
  const pressed = ava.press();
  await until(() => alarms().length === 1, 'the alarm is with the provider');
  const ok = ava.imOk();
  await until(async () => (await ava.row()).withdrawn_at !== null, 'the stand-down is on the row');
  answerAlarms(REFUSED);

  const res = await ok;
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.nothingToCancel, true);
  assert.match(res.body.error, /did not reach anyone/);
  assert.strictEqual(allClears().length, 0);
  const alert = await pressed;
  assert.strictEqual(alert.status, 502);
  assert.strictEqual(alert.body.contactsUnconfirmed, 0);
  assert.match(alert.body.error, /could not be delivered to any contact/);
  assert.deepStrictEqual((await ava.row()).contact_recipients, []);
});

test('an alarm the provider never answered for is "cannot tell", and its contact still gets the all-clear', async () => {
  const ava = await person('Mum');
  answer = async (m) => (/Emergency Alert/.test(m.subject) ? NO_ANSWER : TAKEN);
  const alert = await ava.press();
  assert.strictEqual(alert.status, 502);
  assert.strictEqual(alert.body.contactsAlerted, 0);
  assert.strictEqual(alert.body.contactsUnconfirmed, 1);
  assert.match(alert.body.error, /cannot tell whether your alert reached Mum\..*call 911/i);

  const again = await ava.press();
  assert.strictEqual(again.status, 502, 'and the next press is not held back');

  const ok = await ava.imOk();
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(allClears().length, 1);
  assert.match(allClears()[0].html, /could not confirm that it reached you\. They have withdrawn it and say they are safe/);
});

test('one contact confirmed and one not: both are named, and both hear it is over', async () => {
  const ava = await person('Mum', 'Dad', 'Sam');
  answer = async (m) => {
    if (!/Emergency Alert/.test(m.subject)) return TAKEN;
    if (/^dad/.test(m.to)) throw new Error('reply lost');
    return /^sam/.test(m.to) ? REFUSED : TAKEN;
  };
  const alert = await ava.press();
  assert.strictEqual(alert.status, 200);
  assert.strictEqual(alert.body.message, 'Mum has been told. We could not confirm it reached Dad. 1 contact could not be reached');
  assert.strictEqual((await ava.row()).contacts_alerted, 1, 'the cooldown counts confirmed sends only');

  const ok = await ava.imOk();
  assert.strictEqual(ok.body.message, 'Mum and Dad have been told you are OK');
  const to = (who) => allClears().find((m) => m.to.startsWith(who)).html;
  assert.match(to('mum'), /withdrawn the emergency alert you were sent/);
  assert.match(to('dad'), /could not confirm that it reached you/);
  assert.strictEqual(allClears().length, 2, 'nobody who never got the alarm is told it is over');
});

test('a second press while the first is being mailed is told so, in a form the app can read', async () => {
  const ava = await person('Mum');
  const answerAlarms = holdAlarms();
  const first = ava.press();
  await until(() => alarms().length === 1, 'the alarm is with the provider');
  const second = await ava.press();
  assert.strictEqual(second.status, 429);
  assert.strictEqual(second.body.sending, true);
  assert.notStrictEqual(second.body.alreadySent, true);
  answerAlarms(TAKEN);
  assert.strictEqual((await first).status, 200);
});

// The row as a server mailing an alarm leaves it: nobody confirmed yet, `ago` since the press.
async function mailedElsewhere(ava, ago) {
  return (await pool.query(
    `INSERT INTO emergency_alerts (user_id, contacts_alerted, flock_recipient_ids, contact_recipients, created_at)
     VALUES ($1, 0, '{}'::int[], $2::jsonb, (NOW() AT TIME ZONE 'UTC') - $3::interval) RETURNING id`,
    [ava.id, JSON.stringify([{ name: 'Mum', email: 'mum@example.com', unconfirmed: true }]), ago]
  )).rows[0].id;
}

test('a server that restarted while mailing still knows who to tell', async () => {
  const ava = await person('Mum');
  await mailedElsewhere(ava, '20 seconds');
  const ok = await ava.imOk();
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.deepStrictEqual(allClears().map((m) => m.to), ['mum@example.com']);
});

test('a claim left by a server that stopped halfway does not hold the next press back', async () => {
  const ava = await person('Mum');
  const id = await mailedElsewhere(ava, '5 seconds');
  const early = await ava.press();
  assert.deepStrictEqual([early.status, early.body.sending], [429, true], 'it may still be going out');
  await pool.query("UPDATE emergency_alerts SET created_at = created_at - INTERVAL '10 seconds' WHERE id = $1", [id]);
  assert.strictEqual((await ava.press()).status, 200, 'nobody can be mailing it any more');
  assert.strictEqual(alarms().length, 1);
});

test('an alert counts its mailing time from its own claim, not from a wait for the lock before it', async () => {
  const ava = await person('Mum');
  const other = await pool.connect();
  let released;
  let pressed;
  try {
    await other.query('BEGIN');
    await other.query("SELECT pg_advisory_xact_lock(hashtext('safety:' || $1::text))", [String(ava.id)]);
    pressed = ava.press();
    await new Promise((r) => setTimeout(r, 600));
    released = (await other.query("SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at")).rows[0].at;
    await other.query('COMMIT');
  } finally {
    other.release();
  }
  assert.strictEqual((await pressed).status, 200);
  assert.ok((await ava.row()).created_at >= released);
});

test('a contact the first "I\'m OK" could not reach hears it from the next, even one for a later alert', async () => {
  const ava = await person('Mum', 'Dad');
  assert.strictEqual((await ava.press()).status, 200);
  answer = async (m) => (/ is OK$/.test(m.subject) && /^dad/.test(m.to) ? NO_ANSWER : TAKEN);
  const first = await ava.imOk();
  assert.strictEqual(first.body.message, 'Mum has been told you are OK. We could not confirm it reached Dad, so call them');
  assert.strictEqual(first.body.contactsMissed, 1);

  // Dad comes off the list, and there is a second alarm he never gets.
  await ava.without('Dad');
  await ava.later('3 minutes');
  mails = [];
  answer = async () => TAKEN;
  assert.strictEqual((await ava.press()).body.message, 'Mum has been told');
  assert.strictEqual((await ava.imOk()).body.message, 'Mum and Dad have been told you are OK');

  // Told once is told: saying it again is for the newest alert only, and mails nobody twice.
  mails = [];
  assert.strictEqual((await ava.imOk()).body.message, 'Mum has been told you are OK');
  assert.strictEqual(mails.length, 0);
});

test('"I\'m OK" pressed again goes only to whoever the first one missed', async () => {
  const ava = await person('Mum', 'Dad', 'Sam');
  assert.strictEqual((await ava.press()).status, 200);
  answer = async (m) => (/^(dad|sam)/.test(m.to) ? REFUSED : TAKEN);
  const first = await ava.imOk();
  assert.strictEqual(first.body.message, 'Mum has been told you are OK. We could not confirm it reached Dad and Sam, so call them');
  assert.strictEqual(first.body.contactsMissed, 2);

  mails = [];
  answer = async () => TAKEN;
  const second = await ava.imOk();
  assert.strictEqual(second.body.message, 'Dad and Sam have been told you are OK');
  assert.strictEqual(second.body.contactsMissed, 0);
  assert.deepStrictEqual(allClears().map((m) => m.to.replace(/\d+@.*/, '')).sort(), ['dad', 'sam']);
});

test('two contacts on one address are one email, and both are named', async () => {
  const ava = await person('Mum', 'Mum at work');
  await pool.query("UPDATE trusted_contacts SET contact_email = CASE contact_name WHEN 'Mum' THEN 'mum@example.com' ELSE 'Mum@Example.com' END WHERE user_id = $1", [ava.id]);
  const pressed = await ava.press();
  assert.strictEqual(pressed.body.message, 'Mum and Mum at work have been told');
  assert.strictEqual(alarms().length, 1);
  assert.match(alarms()[0].html, /You are the only contact/);
  assert.strictEqual((await ava.imOk()).status, 200);
  assert.strictEqual(allClears().length, 1);
});

test('"I\'m OK" before the plan has heard an alarm no email got through for keeps it from ringing', async () => {
  const ava = await person('Mum');
  const friend = await person();
  const { rows: [plan] } = await pool.query(
    "INSERT INTO flocks (name, creator_id, status, event_time) VALUES ('Tacos', $1, 'confirmed', NOW() AT TIME ZONE 'UTC') RETURNING id", [ava.id]
  );
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted'), ($1, $3, 'accepted')", [plan.id, ava.id, friend.id]);
  const { query } = pool;
  let letGo;
  const held = new Promise((r) => { letGo = r; });
  let recorded;
  const leg = new Promise((r) => { recorded = r; });
  pool.query = async (text, ...rest) => {
    if (/FROM flock_members fm/.test(text)) await held;
    const out = await query.call(pool, text, ...rest);
    if (/SELECT withdrawn_at FROM emergency_alerts/.test(text)) recorded(out.rows[0]);
    return out;
  };
  try {
    answer = async () => REFUSED;
    assert.strictEqual((await ava.press()).status, 502);
    const ok = await ava.imOk();
    assert.strictEqual(ok.body.nothingToCancel, true);
    letGo();
    assert.notStrictEqual((await leg).withdrawn_at, null, 'the leg finds it stood down');
    assert.deepStrictEqual((await ava.row()).flock_recipient_ids, []);
  } finally {
    letGo();
    pool.query = query;
  }
});

test('one that was cut off before it could mail anybody is made up for by the next', async () => {
  const ava = await person('Mum', 'Dad');
  assert.strictEqual((await ava.press()).status, 200);
  const { query } = pool;
  pool.query = (text, ...rest) => (text === 'SELECT name FROM users WHERE id = $1'
    ? Promise.reject(new Error('connection reset')) : query.call(pool, text, ...rest));
  try {
    assert.strictEqual((await ava.imOk()).status, 500);
  } finally {
    pool.query = query;
  }
  assert.strictEqual(allClears().length, 0);

  await ava.without('Dad');
  await ava.later('3 minutes');
  assert.strictEqual((await ava.press()).body.message, 'Mum has been told');
  assert.strictEqual((await ava.imOk()).body.message, 'Mum and Dad have been told you are OK');
});

test('a database that stumbles while "I\'m OK" waits or works does not cost the person their all-clear', async () => {
  const ava = await person('Mum');
  const id = await mailedElsewhere(ava, '1 second');
  const { query } = pool;
  let failing = /ORDER BY created_at DESC$/;
  let failed = 0;
  pool.query = (text, ...rest) => {
    if (typeof text === 'string' && failing.test(text) && failed < 3) {
      failed += 1;
      return Promise.reject(new Error('connection reset'));
    }
    return query.call(pool, text, ...rest);
  };
  try {
    const ok = ava.imOk();
    await until(() => failed === 3, 'three reads in a row failed');
    await pool.query('UPDATE emergency_alerts SET contacts_alerted = 1 WHERE id = $1', [id]);
    assert.strictEqual((await ok).status, 200, 'the wait goes on past them');

    // And a failure that does end one is not one of the three tries in a quarter of an hour.
    const untold = JSON.stringify([{ name: 'Mum', email: 'mum@example.com' }]);
    await pool.query('UPDATE emergency_alerts SET contact_recipients = $2::jsonb WHERE id = $1', [id, untold]);
    failing = /^SELECT name FROM users WHERE id = \$1$/;
    for (const round of [1, 2, 3]) {
      failed = 2;
      assert.strictEqual((await ava.imOk()).status, 500, `round ${round}`);
    }
    failed = 3;
    assert.strictEqual((await ava.imOk()).status, 200);
  } finally {
    pool.query = query;
  }
});

test('an alarm the old server is still mailing during a deploy is waited for by the new one', async () => {
  const ava = await person('Mum');
  const id = await mailedElsewhere(ava, '1 second');
  let done = false;
  const ok = ava.imOk().then((r) => { done = true; return r; });
  await until(async () => (await ava.row()).withdrawn_at !== null, 'the stand-down is on the row');
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(done, false);
  assert.strictEqual(allClears().length, 0);
  await pool.query(
    'UPDATE emergency_alerts SET contacts_alerted = 1, contact_recipients = $2::jsonb WHERE id = $1',
    [id, JSON.stringify([{ name: 'Mum', email: 'mum@example.com' }])]
  );
  assert.strictEqual((await ok).body.message, 'Mum has been told you are OK');
  assert.match(allClears()[0].html, /withdrawn the emergency alert you were sent/);
});

test('an all-clear the provider is slow with is dropped once SOS has been pressed again', async () => {
  const ava = await person('Mum');
  await mailedElsewhere(ava, '70 seconds');
  const wanted = [];
  answer = async (m) => {
    if (/Emergency Alert/.test(m.subject)) return TAKEN;
    wanted.push(await m.stillWanted());
    assert.strictEqual((await ava.press()).status, 200, 'a new alarm goes out meanwhile');
    wanted.push(await m.stillWanted());
    return NO_ANSWER;
  };
  const ok = await ava.imOk();
  assert.deepStrictEqual(wanted, [true, false]);
  assert.strictEqual(ok.status, 502);
  assert.match(ok.body.error, /They still have your alert\. Call them\./);
  assert.strictEqual((await ava.row()).withdrawn_at, null, 'the new alarm stands');
});

