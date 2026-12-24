// Run: node --test (from backend/)
const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'alert-preferences-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.PAYWALL_ENABLED;

const pool = require('../config/database');
const { ROSTER_BLOCK_SQL } = require('../utils/blocks');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  // The accept asks whether anybody on the roster has a block with the joiner
  // (utils/blocks.js). Nobody in this file has one.
  if (sql === ROSTER_BLOCK_SQL) return Promise.resolve({ rows: [], rowCount: 0 });
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).replace(/\s+/g, ' ').slice(0, 140)}`));
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      log.push({ sql: String(sql).trim(), params: null });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

function on(re, fn) { handlers.push([re, fn]); }

// Auth and the push helper are replaced BEFORE the router is required: the router
// destructures pushIfOffline at module load, so a later swap is invisible to it.
const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };
authMod.requireVerified = (req, _res, next) => { next(); };

const pushHelper = require('../services/pushHelper');
let pushCalls = [];
// Default behaviour resolves immediately; the ordering tests swap in a promise
// that never settles, which is the only way to prove the response does not wait.
let pushBehaviour = async () => ({ skipped: true, reason: 'disabled' });
pushHelper.pushIfOffline = (io, userId, title, body, data) => {
  pushCalls.push({ userId, title, body, data });
  return pushBehaviour(io, userId, title, body, data);
};

const flocksRouter = require('../routes/flocks');
const firebaseService = require('../services/firebaseService');
const crowdAlerts = require('../services/crowdAlerts');

const io = {
  sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
  to() { return { emit() {} }; },
};

const app = express();
app.use(express.json());
app.set('io', io);
app.use('/api/flocks', flocksRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

function reset() {
  handlers = [];
  log = [];
  pushCalls = [];
  pushBehaviour = async () => ({ skipped: true, reason: 'disabled' });
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  pushHelper._resetDebounce();
  flocksRouter.__resetBudgets?.();
}

async function call(method, pathname, body) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

// A request that must come back even though the push fan-out never settles.
// Without the race a regression HANGS the suite instead of failing it.
async function callWithin(ms, method, pathname, body) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('TIMED_OUT'), ms); });
  try {
    return await Promise.race([call(method, pathname, body), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// A promise the test controls, so "the route awaited the push" and "the route
// answered first" are distinguishable rather than a matter of timing luck.
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// It has to tolerate a STRING, and that is not defensive padding.
const { wantsCrowdAlerts } = require('../services/crowdAlerts').__testables;

test('an account that never touched the setting still gets crowd alerts', () => {
  // The alert is about a flock this user accepted, at a venue their group chose, inside a
  // three-hour window before an event they committed to, at most once per flock.
  assert.strictEqual(wantsCrowdAlerts(null), true, 'no user_settings row at all');
  assert.strictEqual(wantsCrowdAlerts({}), true, 'a settings blob with other keys only');
  assert.strictEqual(wantsCrowdAlerts({ theme: 'dark' }), true);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: null }), true, 'explicit null is "unset"');
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: undefined }), true);
});

test('switching the setting off is honoured whether it arrives as a boolean or a string', () => {
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: false }), false);
  // The shape the client's own localStorage round-trip produces.
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 'false' }), false);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 'False' }), false);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: ' false ' }), false);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 'off' }), false);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: '0' }), false);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 0 }), false);
});

test('switching the setting on is honoured in the same shapes', () => {
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: true }), true);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 'true' }), true);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: 1 }), true);
});

test('a settings value we cannot read is not treated as consent to stop', () => {
  // Unreadable means "unset", which is the documented default.
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: { nested: true } }), true);
  assert.strictEqual(wantsCrowdAlerts({ crowdAlerts: ['false'] }), true);
  assert.strictEqual(wantsCrowdAlerts('not an object'), true);
  assert.strictEqual(wantsCrowdAlerts([]), true);
});

function scriptBusyFlock(memberRows) {
  on(/DELETE FROM crowd_alert_sends WHERE sent_at/i, () => ({ rowCount: 0 }));
  on(/FROM flocks f\s+WHERE f\.status/i, () => ({
    rows: [{
      id: 7, name: 'Fri', venue_id: 'p1', venue_name: 'The Pearl',
      venue_latitude: 40, venue_longitude: -74,
      event_time: new Date(Date.now() + 90 * 60 * 1000),
    }],
  }));
  on(/SELECT 1 FROM crowd_alert_sends/i, () => ({ rows: [], rowCount: 0 }));
  on(/FROM ml_venues/i, () => ({
    rows: [{ google_types: ['bar', 'night_club'], review_count: 4000, rating: 4.5, price_level: 2, timezone: 'America/New_York' }],
  }));
  on(/FROM flock_members/i, () => ({ rows: memberRows }));
  on(/FROM users u/i, () => ({ rows: [{ is_banned: false, actor_banned: false, can_see: true }] }));
}

async function runSweep(memberRows) {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-08-15T00:00:00Z') }); // Fri 8pm ET
  reset();
  const sent = [];
  let claimed = 0;
  let released = 0;
  scriptBusyFlock(memberRows);
  on(/INSERT INTO crowd_alert_sends/i, () => { claimed += 1; return { rowCount: 1 }; });
  on(/DELETE FROM crowd_alert_sends WHERE flock_id/i, () => { released += 1; return { rowCount: 1 }; });

  const prevIsEnabled = firebaseService.isEnabled;
  const prevSend = firebaseService.sendPushToUser;
  firebaseService.isEnabled = () => true;
  firebaseService.sendPushToUser = async (userId, title, body, data) => {
    sent.push({ userId, title, body, data });
    return { sent: 1, failed: 0 };
  };
  try {
    await crowdAlerts.checkCrowdAlerts();
  } finally {
    firebaseService.isEnabled = prevIsEnabled;
    firebaseService.sendPushToUser = prevSend;
    mock.timers.reset();
  }
  const memberQuery = log.find((q) => /flock_members/i.test(q.sql) && !/INSERT|UPDATE/i.test(q.sql));
  return { sent, claimed, released, memberQuery };
}

test('the sweep asks the database what each recipient wants before it pushes', async () => {
  const { memberQuery } = await runSweep([{ user_id: 1, user_settings: null }]);
  assert.ok(memberQuery, 'the sweep read flock_members at all');
  assert.match(
    memberQuery.sql, /LEFT JOIN\s+user_settings\s+us\s+ON\s+us\.user_id\s*=\s*fm\.user_id/i,
    'the sweep must join the table the preference lives in'
  );
  assert.match(
    memberQuery.sql, /us\.settings\s+AS\s+user_settings/i,
    'a preference the sweep never reads is a preference that does not exist'
  );
});

test('a member who switched crowd alerts off is not pushed', async () => {
  const { sent, claimed } = await runSweep([{ user_id: 1, user_settings: { crowdAlerts: false } }]);
  assert.strictEqual(sent.length, 0, 'an opted-out member must receive nothing');
  assert.strictEqual(claimed, 0, 'no recipients means no claim to burn');
});

test('the string form the client round-trip produces switches it off too', async () => {
  const { sent } = await runSweep([{ user_id: 1, user_settings: { crowdAlerts: 'false' } }]);
  assert.strictEqual(sent.length, 0, 'localStorage stringifies booleans; the switch must still work');
});

test('one member opting out does not silence the alert for everybody else', async () => {
  const { sent } = await runSweep([
    { user_id: 1, user_settings: { crowdAlerts: false } },
    { user_id: 2, user_settings: null },
    { user_id: 3, user_settings: { crowdAlerts: true } },
  ]);
  assert.deepStrictEqual(sent.map((s) => s.userId).sort(), [2, 3]);
});

test('a member with no settings row still receives the alert', async () => {
  // Pins the default-on decision end to end, not just in the pure function.
  const { sent, claimed } = await runSweep([{ user_id: 9, user_settings: null }]);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].userId, 9);
  assert.strictEqual(claimed, 1);
  assert.strictEqual(sent[0].data.type, 'crowd_alert');
});

// pushBehaviour is a promise that never settles.
function scriptConfirmUpdate() {
  on(/SELECT creator_id FROM flocks WHERE id/i, () => ({ rows: [{ creator_id: 1 }] }));
  // The update and join routes read the plan's status first; every plan in this file is open.
  on(/SELECT status FROM flocks WHERE id = \$1/i, () => ({ rows: [{ status: 'planning' }] }));
  on(/UPDATE flocks\s+SET name/i, () => ({
    rows: [{ id: 42, name: 'Taco Night', venue_name: 'Blue Bottle', status: 'confirmed', budget_ceiling: null, event_time: '2026-08-15T23:00:00Z' }],
  }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted' AND user_id != \$2/i, () => ({ rows: [{ user_id: 2 }] }));
  on(/FROM user_blocks/i, () => ({ rows: [] }));
}

test('confirming a flock answers the client before the push fan-out settles', async () => {
  reset();
  scriptConfirmUpdate();
  const held = deferred();
  pushBehaviour = () => held.promise;

  const res = await callWithin(2000, 'PUT', '/api/flocks/42', { status: 'confirmed' });
  held.resolve({ skipped: true });
  assert.notStrictEqual(res, 'TIMED_OUT', 'an unreachable Firebase held the response open');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.flock.status, 'confirmed');
});

test('the confirmation push still goes out after the response', async () => {
  reset();
  scriptConfirmUpdate();
  const res = await call('PUT', '/api/flocks/42', { status: 'confirmed' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(pushCalls.length, 1, 'moving the push after the response must not delete it');
  assert.strictEqual(pushCalls[0].userId, 2);
  assert.strictEqual(pushCalls[0].title, "It's happening!");
  assert.deepStrictEqual(pushCalls[0].data, { type: 'flock_confirmed', flockId: '42' });
});

test('a push failure never turns a committed flock update into a 500', async () => {
  reset();
  scriptConfirmUpdate();
  pushBehaviour = async () => { throw new Error('FCM unreachable'); };
  const res = await call('PUT', '/api/flocks/42', { status: 'confirmed' });
  assert.strictEqual(res.status, 200, 'the update committed; the client must not be told otherwise');
});

test('a push that throws SYNCHRONOUSLY after the response never tries to answer twice', async () => {
  // Promise.allSettled absorbs a REJECTED promise, so an `async` throw proves nothing
  // about the guards around this block.
  reset();
  scriptConfirmUpdate();
  const rejections = [];
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  pushBehaviour = () => { throw new Error('FCM client blew up'); };
  try {
    const res = await call('PUT', '/api/flocks/42', { status: 'confirmed' });
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(rejections.map(String), [], 'a post-response throw must be handled where it happens');
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

function scriptAttendance() {
  on(/SELECT creator_id, status, name FROM flocks WHERE id/i, () => ({ rows: [{ creator_id: 1, status: 'completed', name: 'Taco Night' }] }));
  on(/UPDATE flock_members SET attendance/i, () => ({ rowCount: 1 }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'$/i, () => ({ rows: [{ user_id: 2 }] }));
  on(/FROM flock_members fm\s+JOIN flocks f/i, () => ({ rows: [{ cnt: '2' }] }));
  on(/FROM UNNEST\(\$1::int\[\]\) AS t\(uid\)/i, (p) => ({
    rows: (p[0] || []).map((uid) => ({ uid, joined: 2, attended: 2 })),
  }));
  on(/UPDATE users SET reliability_score/i, () => ({ rowCount: 1 }));
  on(/FROM user_blocks/i, () => ({ rows: [] }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted' AND user_id != \$2/i, () => ({ rows: [{ user_id: 2 }] }));
}

test('marking attendance answers the client before the push fan-out settles', async () => {
  reset();
  scriptAttendance();
  const held = deferred();
  pushBehaviour = () => held.promise;

  const res = await callWithin(2000, 'POST', '/api/flocks/42/attendance', { attendance: [{ userId: 2, attended: true }] });
  held.resolve({ skipped: true });
  assert.notStrictEqual(res, 'TIMED_OUT', 'an unreachable Firebase held the response open');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
});

test('the attendance push still goes out after the response', async () => {
  reset();
  scriptAttendance();
  const res = await call('POST', '/api/flocks/42/attendance', { attendance: [{ userId: 2, attended: true }] });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(pushCalls.length, 1);
  assert.strictEqual(pushCalls[0].userId, 2);
  assert.strictEqual(pushCalls[0].title, 'Attendance recorded');
});

function scriptJoin() {
  // The join route reads the plan's status first.
  on(/SELECT status FROM flocks WHERE id = \$1/i, () => ({ rows: [{ status: 'planning' }] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/i, () => ({ rows: [{ status: 'invited' }] }));
  // The flock row lock the join takes before its UPDATE, the same one billing
  // reads the roster under. BEGIN and COMMIT pass through the client fake above.
  on(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/i, () => ({ rows: [{ id: 42 }] }));
  on(/UPDATE flock_members SET status = 'accepted'/i, () => ({ rows: [{ flock_id: 42, user_id: 1, status: 'accepted' }], rowCount: 1 }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted' AND user_id != \$2/i, () => ({ rows: [] }));
  on(/FROM user_blocks/i, () => ({ rows: [] }));
  on(/SELECT creator_id, name FROM flocks WHERE id/i, () => ({ rows: [{ creator_id: 99, name: 'Taco Night' }] }));
}

test('joining a flock answers the client before the creator push settles', async () => {
  reset();
  scriptJoin();
  const held = deferred();
  pushBehaviour = () => held.promise;

  const res = await callWithin(2000, 'POST', '/api/flocks/42/join');
  held.resolve({ skipped: true });
  assert.notStrictEqual(res, 'TIMED_OUT', 'an unreachable Firebase held the response open');
  assert.strictEqual(res.status, 200);
});

test('the join push still names the joiner and still goes out', async () => {
  reset();
  scriptJoin();
  const res = await call('POST', '/api/flocks/42/join');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(pushCalls.length, 1);
  assert.strictEqual(pushCalls[0].userId, 99);
  assert.strictEqual(pushCalls[0].data.fromUserId, '1', 'the block gate needs the actor');
});

function scriptInvite() {
  on(/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2 AND status = 'accepted'/i, () => ({ rows: [{ id: 1 }] }));
  on(/SELECT id, name(?:, status)? FROM flocks WHERE id/i,
    () => ({ rows: [{ id: 42, name: 'Taco Night', status: 'planning' }] }));
  on(/SELECT status FROM flocks WHERE id = \$1/i, () => ({ rows: [{ status: 'planning' }] }));
  on(/COUNT\(\*\)::int AS n FROM flock_members/i, () => ({ rows: [{ n: 2 }] }));
  on(/SELECT user_id, status FROM flock_members WHERE flock_id = \$1 AND user_id = ANY\(\$2::int\[\]\)/i, () => ({ rows: [] }));
  on(/SELECT id, name FROM users WHERE id = ANY\(\$1::int\[\]\)/i, (p) => ({
    rows: (p[0] || []).map((id) => ({ id: Number(id), name: 'Bo' })),
  }));
  on(/FROM user_blocks/i, () => ({ rows: [] }));
  on(/INSERT INTO flock_members/i, () => ({ rows: [{ flock_id: 42, user_id: 5, status: 'invited' }], rowCount: 1 }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted' AND user_id != \$2/i, () => ({ rows: [] }));
}

test('inviting answers the client before the invite pushes settle', async () => {
  reset();
  scriptInvite();
  const held = deferred();
  pushBehaviour = () => held.promise;

  const res = await callWithin(2000, 'POST', '/api/flocks/42/invite', { user_ids: [5] });
  held.resolve({ skipped: true });
  assert.notStrictEqual(res, 'TIMED_OUT', 'a 25-person invite held the response open on Firebase');
  assert.strictEqual(res.status, 200);
});

test('the confirmation push body contains no em dash and still says what it needs to', async () => {
  reset();
  scriptConfirmUpdate();
  await call('PUT', '/api/flocks/42', { status: 'confirmed' });
  const body = pushCalls[0].body;
  assert.ok(!/[—–]/.test(body), `em dash in push body: ${body}`);
  assert.match(body, /Taco Night/);
  assert.match(body, /Blue Bottle/);
});

test('the attendance push body contains no em dash', async () => {
  reset();
  scriptAttendance();
  await call('POST', '/api/flocks/42/attendance', { attendance: [{ userId: 2, attended: true }] });
  const body = pushCalls[0].body;
  assert.ok(!/[—–]/.test(body), `em dash in push body: ${body}`);
  assert.match(body, /Taco Night/);
});

function codeOnly(line) {
  let s = line;
  const slash = s.indexOf('//');
  if (slash !== -1) s = s.slice(0, slash);
  const dash = s.indexOf('--');
  if (dash !== -1) s = s.slice(0, dash);
  if (/console\.(log|warn|error|info)/.test(s)) return '';
  return s;
}

for (const rel of ['routes/flocks.js', 'routes/venueProfile.js', 'services/crowdAlerts.js']) {
  test(`no em dash reaches a user from ${rel}`, () => {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    const offenders = src.split('\n')
      .map((line, i) => ({ n: i + 1, code: codeOnly(line) }))
      .filter(({ code }) => /[—–]/.test(code));
    assert.deepStrictEqual(
      offenders.map((o) => `${rel}:${o.n}:${o.code.trim()}`), [],
      'No em dash in user-visible text. Use a period, a comma, or restructure.'
    );
  });
}

// The venue switch that reads nothing (PINNED OPEN, deliberately)
function exemptSend(file, code) {
  if (file === 'roostNotice.js') {
    const one = code.match(/sendEmail\s*\(/g) || [];
    return one.length === 1 && /subject: roostNoticeSubject\(/.test(code);
  }
  // The verify decision's email, which routes/admin.js sends through this file, and the
  // operator's notice about a claim, which goes to no venue owner.
  if (file === 'venueClaimDecision.js') {
    const two = code.match(/sendEmail\s*\(/g) || [];
    return two.length === 2
      && /subject: VERIFY_DECIDED_SUBJECT\(/.test(code)
      && /claimNoticeRecipients\(\)\.map\(\(to\) => emailService\.sendEmail\(\{\s*to,/.test(code);
  }
  if (file !== 'admin.js') return false;
  const sends = code.match(/sendEmail\s*\(/g) || [];
  if (sends.length !== 3) return false;
  return /subject: WARN_SUBJECT/.test(code)
    && /subject: BAN_SUBJECT/.test(code)
    && /subject: REPORT_FOLLOWUP_SUBJECT/.test(code);
}

test('any file that notifies a venue owner must read notification_prefs', () => {
  const roots = [path.join(__dirname, '..', 'routes'), path.join(__dirname, '..', 'services')];
  const offenders = [];
  for (const dir of roots) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.js')) continue;
      const full = path.join(dir, file);
      const src = fs.readFileSync(full, 'utf8');
      // Comment prose in venueProfile.js names all of these; strip line comments
      // so the guard reads code, not the note explaining the guard.
      const code = src.split('\n').map((l) => codeOnly(l)).join('\n');
      const looksUpOwner = /venue_profiles/.test(code);
      const sends = /push(Always|IfOffline|IfOfflineDebounced)\s*\(|sendPushToUser\s*\(|sendEmail\s*\(/.test(code);
      if (looksUpOwner && sends && !/notification_prefs/.test(code) && !exemptSend(file, code)) {
        offenders.push(`${path.basename(dir)}/${file}`);
      }
    }
  }
  assert.deepStrictEqual(
    offenders, [],
    'A send to a venue owner must honour venue_profiles.notification_prefs, or the dashboard switch is a lie. '
    + 'If you just built the first one: read the note above this test, wire the column, and delete this guard.'
  );
});
