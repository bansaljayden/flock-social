// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');

process.env.JWT_SECRET = 'sos-flock-test-secret';

const pool = require('../config/database');
const pushHelper = require('../services/pushHelper');

let queries = [];
let memberRows = [];
let pushes = [];
let emitted = [];

pool.query = (sql, params) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  queries.push({ sql: flat, params: params || [] });
  if (/FROM flock_members fm/.test(flat) || /FROM users u WHERE u\.id = ANY/.test(flat)) {
    return Promise.resolve({ rows: memberRows, rowCount: memberRows.length });
  }
  return Promise.resolve({ rows: [], rowCount: 0 });
};

pushHelper.pushAlways = async (userId, title, body, data) => {
  pushes.push({ userId, title, body, data });
  return { sent: true };
};

const safety = require('../routes/safety');
const { __test } = safety;

const io = { to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) };
const USER = { id: 1, name: 'Ava' };

function reset() { queries = []; memberRows = []; pushes = []; emitted = []; }

// The helper is not exported today, so these drive it the way the route does: through the
// module's test seam if there is one, else by asserting the route source.
const alertFlockMembers = __test && __test.alertFlockMembers;

test('the flock alert helper is reachable from a test at all', () => {
  assert.strictEqual(typeof alertFlockMembers, 'function',
    'routes/safety.js does not expose alertFlockMembers, so nothing below is exercising the real code');
});

test('every accepted member of a confirmed plan happening now is told', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  reset();
  memberRows = [{ user_id: 2 }, { user_id: 3 }];
  // The shape readCoords returns, { lat, lng }: the test used to pass
  // { latitude, longitude } and so never noticed the payload carried neither.
  const out = await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 });
  assert.strictEqual(out.notified, 2);
  assert.strictEqual(emitted[0].payload.latitude, 40.6, 'the map pin must reach the flock');
  assert.strictEqual(emitted[0].payload.longitude, -75.4);
  assert.deepStrictEqual(pushes.map((p) => p.userId).sort(), [2, 3]);
  assert.deepStrictEqual(emitted.map((e) => e.room).sort(), ['user:2', 'user:3']);
  assert.strictEqual(emitted[0].event, 'safety_alert');
});

test('the query excludes the sender, blocks in both directions, and banned accounts', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  // This is the same doctrine friendDiscoveryBans.test.js writes out.
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, null);
  const q = queries.find((x) => /FROM flock_members fm/.test(x.sql));
  assert.ok(q, 'the member lookup never ran');
  assert.match(q.sql, /fm\.user_id <> \$1/, 'the sender would be told about their own SOS');
  assert.match(q.sql, /b\.blocker_id = \$1 AND b\.blocked_id = fm\.user_id/, 'somebody the sender blocked is still told');
  assert.match(q.sql, /b\.blocker_id = fm\.user_id AND b\.blocked_id = \$1/, 'somebody who blocked the sender is still told');
  assert.match(q.sql, /is_banned/, 'a banned account is still told');
  assert.match(q.sql, /f\.status = 'confirmed'/, 'a plan nobody confirmed would notify people who are not out');
  assert.match(q.sql, /event_time BETWEEN/, 'every plan ever joined would fire, not tonight');
});

test('the push carries the actor, which is what makes pushHelper block-check it', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  // canNotify refuses a push whose actor is blocked and does not check a payload with no
  // actor at all.
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, null);
  assert.strictEqual(pushes[0].data.fromUserId, '1');
  assert.strictEqual(pushes[0].data.type, 'safety_alert',
    'the type is what exempts this from quiet hours in pushHelper');
});

test('each push copy names the account it was sent to', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  // A notification outlives the session that received it, and the app draws this alarm
  // straight from the payload.
  reset();
  memberRows = [{ user_id: 2 }, { user_id: 3 }];
  await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 });
  assert.strictEqual(pushes.length, 2);
  for (const p of pushes) {
    assert.strictEqual(p.data.toUserId, String(p.userId), 'a copy must name the account it was pushed to');
    assert.strictEqual(p.data.fromUserId, '1');
    assert.strictEqual(p.data.latitude, 40.6);
  }
});

test('location travels only when it was shared, and is absent rather than null', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 });
  assert.strictEqual(pushes[0].data.latitude, 40.6);
  assert.match(pushes[0].body, /shared their location/i);

  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, null);
  assert.ok(!('latitude' in pushes[0].data),
    'a null coordinate in the payload is indistinguishable from one at the equator');
  assert.ok(!/shared their location/i.test(pushes[0].body));
});

test('nobody on a qualifying plan means no push and no throw', async (t) => {
  if (!alertFlockMembers) return t.skip('no seam');
  reset();
  memberRows = [];
  const out = await alertFlockMembers(io, USER, null);
  assert.strictEqual(out.notified, 0);
  assert.strictEqual(pushes.length, 0);
  assert.strictEqual(emitted.length, 0);
});

test('the route never lets this leg change the answer the sender already got', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'safety.js'), 'utf8');
  const at = src.indexOf('alertFlockMembers(req.app.get');
  assert.ok(at > -1, 'the route no longer calls the flock leg');
  const before = src.slice(0, at);
  assert.ok(before.lastIndexOf('res.json({') > before.lastIndexOf('await alertFlockMembers'),
    'the flock leg runs before the response, so a push failure could turn a delivered SOS into an error');
  const call = src.slice(at, at + 400);
  assert.match(call, /\.catch\(/, 'an unhandled rejection here would take the process down on Node 18+');
});


const notifyFlockStandDown = __test && __test.notifyFlockStandDown;

test('the stand-down helper is exposed, so the tests below drive the real code', () => {
  assert.strictEqual(typeof notifyFlockStandDown, 'function');
});

test('a stand-down reaches each member with the OK, over socket and push', async () => {
  reset();
  memberRows = [{ user_id: 2 }, { user_id: 3 }];
  const result = await notifyFlockStandDown(io, USER);
  assert.strictEqual(result.notified, 2);

  assert.deepStrictEqual(emitted.map((e) => e.room).sort(), ['user:2', 'user:3']);
  for (const e of emitted) {
    assert.strictEqual(e.event, 'safety_alert_cancelled');
    assert.strictEqual(e.payload.fromUserId, '1');
    assert.strictEqual(e.payload.fromUserName, 'Ava');
    assert.ok(e.payload.at, 'the withdrawal is timestamped like the alarm');
  }
  assert.deepStrictEqual(pushes.map((x) => x.userId).sort(), [2, 3]);
  for (const x of pushes) {
    assert.strictEqual(x.data.type, 'safety_alert_cancelled');
    assert.match(x.title, /Ava says they are OK/);
    // Same recipient rule as the alarm: the app acts on a safety tap only for
    // the account the copy names.
    assert.strictEqual(x.data.toUserId, String(x.userId));
  }
});

test('alarm and stand-down cannot drift apart: one audience query serves both', async () => {
  // The stand-down must reach the SAME people the alarm reached.
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, null);
  const alarmSql = queries.find((q) => /FROM flock_members fm/.test(q.sql));
  reset();
  memberRows = [{ user_id: 2 }];
  await notifyFlockStandDown(io, USER);
  const downSql = queries.find((q) => /FROM flock_members fm/.test(q.sql));
  assert.ok(alarmSql && downSql);
  assert.strictEqual(downSql.sql, alarmSql.sql);
  assert.deepStrictEqual(downSql.params, alarmSql.params);
});

test('a stand-down with no qualifying flock does nothing and does not throw', async () => {
  reset();
  memberRows = [];
  const result = await notifyFlockStandDown(io, USER);
  assert.deepStrictEqual(result, { notified: 0 });
  assert.strictEqual(pushes.length, 0);
  assert.strictEqual(emitted.length, 0);
});

test('the all-clear rings through the night, because the alarm it withdraws did', () => {
  const { RINGS_THROUGH_THE_NIGHT } = require('../services/pushHelper');
  assert.ok(RINGS_THROUGH_THE_NIGHT.has('safety_alert'), 'the alarm (already pinned elsewhere)');
  assert.ok(RINGS_THROUGH_THE_NIGHT.has('safety_alert_cancelled'),
    'an all-clear held until morning is a night spent acting on an ended emergency');
});



test('a stand-down with the recorded audience goes to exactly those people and asks nothing about the flock', async () => {
  // The old query re-derived the audience from live flock status, so a plan
  // the sweep had marked completed answered no rows and the alarm stayed up.
  reset();
  memberRows = [{ user_id: 2 }, { user_id: 3 }];
  const result = await notifyFlockStandDown(io, USER, 9, [2, 3, 3, 'x', -1]);
  assert.strictEqual(result.notified, 2);
  const q = queries.find((x) => /FROM users u/.test(x.sql));
  assert.ok(q, 'the snapshot query was not issued');
  assert.match(q.sql, /u\.id = ANY\(\$2::int\[\]\)/);
  assert.ok(!/flock_members|f\.status|event_time/.test(q.sql), 'the flock must not be consulted');
  assert.match(q.sql, /is_banned/);
  assert.match(q.sql, /user_blocks/);
  assert.deepStrictEqual(q.params, [1, [2, 3, 3]], 'ids are coerced; junk is dropped; duplicates are the query\'s to collapse');
  assert.ok(!queries.some((x) => /FROM flock_members fm/.test(x.sql)), 'the live audience query is the fallback only');
  assert.deepStrictEqual(emitted.map((e) => e.room).sort(), ['user:2', 'user:3']);
});

test('an escalation after an alert with no coordinates is "location", never "moved"', () => {
  const { escalationKind } = __test;
  assert.strictEqual(escalationKind({ latitude: null, longitude: null }), 'location');
  assert.strictEqual(escalationKind({}), 'location');
  assert.strictEqual(escalationKind({ latitude: 40.7, longitude: -74 }), 'moved');
  assert.strictEqual(escalationKind({ latitude: '40.7', longitude: '-74.0' }), 'moved');
});


test('a coarse fix reaches the flock as an area, with its radius', async () => {
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 }, 1, null, { fixMetres: 2400 });
  assert.strictEqual(pushes[0].data.accuracy, 2400);
  assert.strictEqual(emitted[0].payload.accuracy, 2400, 'the live screen gets it as well as the tray');
  assert.match(pushes[0].body, /shared an approximate location, within about 2\.4 km/);
  assert.doesNotMatch(pushes[0].body, /shared their location/);
});

test('a good fix carries its radius and keeps the ordinary wording', async () => {
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 }, 1, null, { fixMetres: 18.4 });
  assert.strictEqual(pushes[0].data.accuracy, 18);
  assert.match(pushes[0].body, /shared their location/);
});

test('no position means no radius, and a radius the phone did not really give is dropped', async () => {
  for (const [coords, fixMetres] of [[null, 2400], [{ lat: 40.6, lng: -75.4 }, 'wide'], [{ lat: 40.6, lng: -75.4 }, 0], [{ lat: 40.6, lng: -75.4 }, undefined]]) {
    reset();
    memberRows = [{ user_id: 2 }];
    await alertFlockMembers(io, USER, coords, 1, null, { fixMetres });
    assert.ok(!('accuracy' in pushes[0].data), `radius leaked for ${JSON.stringify([coords, fixMetres])}`);
  }
});

test('the route hands the flock leg the radius it read', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'safety.js'), 'utf8');
  assert.match(src, /const flockLeg = \{\s*fixMetres,/);
  assert.match(src, /alertFlockMembers\(req\.app\.get\('io'\), req\.user, coords, emailsSent, alertId, flockLeg\)/);
});

test('a follow-up rings the recorded audience of the alert it follows, not the live plan', async () => {
  reset();
  memberRows = [{ user_id: 2 }, { user_id: 3 }];
  await alertFlockMembers(io, USER, { lat: 40.6, lng: -75.4 }, 1, null, { audienceIds: [2, 3, 'x'] });
  const q = queries.find((x) => /FROM users u WHERE u\.id = ANY/.test(x.sql));
  assert.ok(q, 'the recorded audience was asked');
  assert.deepStrictEqual(q.params, [1, [2, 3]]);
  assert.ok(!queries.some((x) => /FROM flock_members fm/.test(x.sql)), 'the live plan was not consulted');
  assert.deepStrictEqual(pushes.map((p) => p.userId).sort(), [2, 3]);

  // An empty or absent list asks the live plan, which is also the answer when
  // the first alert's own leg has not written its list yet.
  reset();
  memberRows = [{ user_id: 2 }];
  await alertFlockMembers(io, USER, null, 1, null, { audienceIds: [] });
  assert.ok(queries.some((x) => /FROM flock_members fm/.test(x.sql)));
});
