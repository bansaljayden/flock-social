'use strict';
// A create sent again after its answer was lost, and a place changed while "Still in?" is open.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jsonRequest = require('./helpers/jsonRequest');
const { listen } = require('./helpers/testServer');

const db = require('./helpers/realDb')('createRetryRealDb');
process.env.JWT_SECRET = 'test-secret-for-create-retry';

const pushMod = require('../services/pushHelper');
let pushes = [];
pushMod.pushIfOffline = async (_io, userId, title) => { pushes.push({ userId, title }); return { sent: 1 }; };
// What a plan save sends to members who are not looking, once it has answered.
let quiet = [];
let pushOn = false;
pushMod.pushIfOfflineDebounced = async (_io, userId, title, body) => { quiet.push(body); return { skipped: true }; };
pushMod.isPushConfigured = () => pushOn;
const toldQuietly = async () => { await new Promise((r) => setTimeout(r, 250)); return quiet; };

let pool;
let server;
let base;
let signUserToken;
let emits = [];
const io = {
  to: (room) => ({ emit: (event, data) => emits.push({ room, event, data }) }),
  in: () => ({ socketsLeave() {} }),
  socketsLeave() {},
};

test.before(async () => {
  pool = await db.start();
  ({ signUserToken } = require('../middleware/auth'));
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/flocks', require('../routes/flocks'));
  server = http.createServer(app);
  base = await listen(server);
});
test.after(() => db.stop(server));
test.beforeEach(() => { emits = []; pushes = []; quiet = []; pushOn = false; });

let seq = 0;
async function mkUser(name) {
  seq += 1;
  const { rows } = await pool.query(
    "INSERT INTO users (email, password, name, email_verified) VALUES ($1, 'x', $2, true) RETURNING *",
    [`${name.toLowerCase()}.${seq}@createretry.test`, name]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}
const call = (method, p, user, body) => jsonRequest(method, `${base}/api/flocks${p}`, body, { token: user.token });
const plansOf = async (user) => (await pool.query('SELECT id FROM flocks WHERE creator_id = $1 ORDER BY id', [user.id])).rows.map((r) => r.id);
const inviteEmits = () => emits.filter((e) => e.event === 'flock_invite_received').map((e) => e.room).sort();

const AT = new Date(Date.now() + 5 * 3600000).toISOString();
const form = (ids, over) => ({
  name: 'Friday', venue_name: 'The Bar', venue_id: 'ChIJcreateRetry0001', venue_address: '1 Main St',
  venue_latitude: 40.1, venue_longitude: -75.2, event_time: AT, invited_user_ids: ids,
  budget_enabled: true, budget_context: 'dinner', ghost_mode_enabled: true, ...over,
});

test('the same form sent again gets the plan it already made, in the same shape, and tells nobody twice', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  const first = await call('POST', '', host, form([ana.id, ben.id]));
  assert.equal(first.status, 201, first.text);
  const again = await call('POST', '', host, form([ben.id, ana.id]));
  assert.equal(again.status, 201, again.text);
  assert.deepEqual(again.body, first.body);
  assert.deepEqual(await plansOf(host), [first.body.flock.id]);
  assert.deepEqual(inviteEmits(), [`user:${ana.id}`, `user:${ben.id}`].sort());
  assert.deepEqual(pushes.map((p) => p.userId).sort(), [ana.id, ben.id].sort());
});

test('taps at the same moment make one plan', async () => {
  const [host, ana] = [await mkUser('Host'), await mkUser('Ana')];
  // Holding the host's row stops the first at its insert, so the second arrives before it commits.
  const hold = await pool.connect();
  let taps;
  try {
    await hold.query('BEGIN');
    await hold.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [host.id]);
    taps = [1, 2].map(() => call('POST', '', host, form([ana.id])));
    const deadline = Date.now() + 10000;
    for (;;) {
      const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
      if (rows.length === 2) break;
      if (Date.now() > deadline) throw new Error('the two creates never both waited');
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    await hold.query('ROLLBACK');
    hold.release();
  }
  const answers = await Promise.all(taps);
  assert.deepEqual(answers.map((a) => a.status), [201, 201]);
  assert.equal((await plansOf(host)).length, 1);
  assert.equal(new Set(answers.map((a) => a.body.flock.id)).size, 1);
  assert.equal(inviteEmits().length, 1);
});

test('a plan with no place, time or friends is matched too', async () => {
  const host = await mkUser('Host');
  await call('POST', '', host, { name: 'Bare' });
  await call('POST', '', host, { name: 'Bare' });
  assert.equal((await plansOf(host)).length, 1);
});

test('anything different on the form makes its own plan, and a new friend is invited', async () => {
  const [ana, ben] = [await mkUser('Ana'), await mkUser('Ben')];
  const changes = {
    'a friend added': form([ana.id, ben.id]),
    'a friend taken off': form([]),
    'another name': form([ana.id], { name: 'Saturday' }),
    'another place': form([ana.id], { venue_id: 'ChIJcreateRetry0002' }),
    'another time': form([ana.id], { event_time: new Date(Date.parse(AT) + 3600000).toISOString() }),
    'no budget': form([ana.id], { budget_enabled: false, budget_context: undefined }),
  };
  for (const [what, body] of Object.entries(changes)) {
    const host = await mkUser('Host');
    await call('POST', '', host, form([ana.id]));
    const second = await call('POST', '', host, body);
    assert.equal(second.status, 201, second.text);
    assert.equal((await plansOf(host)).length, 2, what);
    assert.deepEqual(second.body.invited_user_ids, body.invited_user_ids, what);
  }
});

test('a friend the first create could not invite does not make it a different plan', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [ben.id, host.id]);
  await call('POST', '', host, form([ana.id, ben.id]));
  const again = await call('POST', '', host, form([ana.id, ben.id]));
  assert.deepEqual(again.body.invited_user_ids, [ana.id]);
  assert.equal((await plansOf(host)).length, 1);
});

test('somebody else with the same form gets a plan of their own', async () => {
  const [host, other] = [await mkUser('Host'), await mkUser('Other')];
  await call('POST', '', host, form([]));
  await call('POST', '', other, form([]));
  assert.equal((await plansOf(other)).length, 1);
});

test('a plan that was reached, changed, left, closed or made a while ago is not handed back', async () => {
  const cases = {
    'its link was made': (id, host) => call('POST', `/${id}/invite-link`, host, {}),
    'a message is on it': (id, host) => pool.query("INSERT INTO messages (flock_id, sender_id, message_text) VALUES ($1, $2, 'hi')", [id, host.id]),
    'it was edited': (id, host) => call('PUT', `/${id}`, host, { venue_rating: 4 }),
    'a friend left it': async (id, host, ana) => {
      await pool.query("UPDATE flock_members SET status = 'accepted' WHERE flock_id = $1 AND user_id = $2", [id, ana.id]);
      return call('POST', `/${id}/leave`, ana);
    },
    'it was cancelled': (id, host) => call('PUT', `/${id}`, host, { status: 'cancelled' }),
    'the host left it': (id, host) => call('POST', `/${id}/leave`, host),
    'it is old': (id) => pool.query("UPDATE flocks SET created_at = created_at - INTERVAL '11 minutes', updated_at = updated_at - INTERVAL '11 minutes' WHERE id = $1", [id]),
  };
  for (const [what, act] of Object.entries(cases)) {
    const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
    const first = await call('POST', '', host, form([ana.id, ben.id]));
    const done = await act(first.body.flock.id, host, ana);
    assert.ok(done.status === undefined || done.status === 200, `${what}: ${done.text}`);
    const second = await call('POST', '', host, form([ana.id, ben.id]));
    assert.equal(second.status, 201, second.text);
    assert.notEqual(second.body.flock.id, first.body.flock.id, what);
    assert.deepEqual(second.body.invited_user_ids, [ana.id, ben.id], what);
  }
});

test('a friend who already said yes does not make the retry a second plan', async () => {
  const [host, ana] = [await mkUser('Host'), await mkUser('Ana')];
  const first = await call('POST', '', host, form([ana.id]));
  await pool.query("UPDATE flock_members SET status = 'accepted' WHERE flock_id = $1 AND user_id = $2", [first.body.flock.id, ana.id]);
  const again = await call('POST', '', host, form([ana.id]));
  assert.equal(again.body.flock.id, first.body.flock.id);
});

// A finished plan of the host's with these friends in it, and "Do it again" on it.
async function donePlan(host, friends) {
  const { rows: [plan] } = await pool.query(
    `INSERT INTO flocks (name, creator_id, venue_name, venue_id, venue_address, status, budget_enabled, budget_context, ghost_mode_enabled)
     VALUES ('Friday', $1, 'The Bar', 'ChIJcreateRetry0001', '1 Main St', 'completed', true, 'dinner', true) RETURNING id`,
    [host.id]
  );
  await pool.query(
    "INSERT INTO flock_members (flock_id, user_id, status) SELECT $1, t.uid, 'accepted' FROM UNNEST($2::int[]) AS t(uid)",
    [plan.id, [host.id, ...friends.map((f) => f.id)]]
  );
  return plan.id;
}
const again = (id, host) => call('POST', `/${id}/rerun`, host, { event_time: AT });
const sorted = (ids) => [...ids].sort((a, b) => a - b);

test('"Do it again" sent again lands in the plan the first one made, and tells nobody twice', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  const old = await donePlan(host, [ana, ben]);
  const first = await again(old, host);
  assert.equal(first.status, 201, first.text);
  assert.deepEqual(sorted(first.body.invited_user_ids), sorted([ana.id, ben.id]));
  // Somebody who said no in between is not asked a second time.
  await pool.query("UPDATE flock_members SET status = 'declined' WHERE flock_id = $1 AND user_id = $2", [first.body.flock.id, ben.id]);
  const second = await again(old, host);
  assert.equal(second.status, 201, second.text);
  assert.equal(second.body.flock.id, first.body.flock.id);
  assert.deepEqual(sorted(second.body.invited_user_ids), sorted([ana.id, ben.id]));
  assert.deepEqual(await plansOf(host), [old, first.body.flock.id]);
  assert.deepEqual(inviteEmits(), [`user:${ana.id}`, `user:${ben.id}`].sort());
  assert.deepEqual(sorted(pushes.map((p) => p.userId)), sorted([ana.id, ben.id]));
  const { rows } = await pool.query('SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2', [first.body.flock.id, ben.id]);
  assert.equal(rows[0].status, 'declined');
});

test('two "Do it again" taps at the same moment make one plan and invite each friend once', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  const old = await donePlan(host, [ana, ben]);
  // Holding the host's row stops the first at its insert, so the second arrives before it commits.
  const hold = await pool.connect();
  let taps;
  try {
    await hold.query('BEGIN');
    await hold.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [host.id]);
    taps = [1, 2].map(() => again(old, host));
    const deadline = Date.now() + 10000;
    for (;;) {
      const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
      if (rows.length === 2) break;
      if (Date.now() > deadline) throw new Error('the two reruns never both waited');
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    await hold.query('ROLLBACK');
    hold.release();
  }
  const answers = await Promise.all(taps);
  assert.deepEqual(answers.map((a) => a.status), [201, 201]);
  assert.equal(new Set(answers.map((a) => a.body.flock.id)).size, 1);
  assert.equal((await plansOf(host)).length, 2);
  assert.deepEqual(inviteEmits(), [`user:${ana.id}`, `user:${ben.id}`].sort());
  const { rows } = await pool.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'invited' ORDER BY user_id", [answers[0].body.flock.id]
  );
  assert.deepEqual(rows.map((r) => r.user_id), sorted([ana.id, ben.id]));
});

test('a friend the first "Do it again" did not reach is invited into the same plan, and a plan already in use gets a new one', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  const old = await donePlan(host, [ana, ben]);
  const first = await again(old, host);
  await pool.query('DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2', [first.body.flock.id, ben.id]);
  emits = [];
  const second = await again(old, host);
  assert.equal(second.body.flock.id, first.body.flock.id);
  assert.deepEqual(sorted(second.body.invited_user_ids), sorted([ana.id, ben.id]));
  assert.deepEqual(inviteEmits(), [`user:${ben.id}`]);

  await pool.query("INSERT INTO messages (flock_id, sender_id, message_text) VALUES ($1, $2, 'hi')", [first.body.flock.id, host.id]);
  const third = await again(old, host);
  assert.equal(third.status, 201, third.text);
  assert.notEqual(third.body.flock.id, first.body.flock.id);
  assert.deepEqual(sorted(third.body.invited_user_ids), sorted([ana.id, ben.id]));
});

test('attendance saved again with the same marks tells nobody twice, and a changed mark tells that one person', async () => {
  const [host, ana, ben] = [await mkUser('Host'), await mkUser('Ana'), await mkUser('Ben')];
  const id = await donePlan(host, [ana, ben]);
  const mark = async (benCame) => {
    pushes = [];
    const res = await call('POST', `/${id}/attendance`, host, { attendance: [
      { userId: host.id, attended: true }, { userId: ana.id, attended: true }, { userId: ben.id, attended: benCame },
    ] });
    assert.equal(res.status, 200, res.text);
    await new Promise((r) => setTimeout(r, 250));
    return sorted(pushes.filter((p) => p.title === 'Attendance recorded').map((p) => p.userId));
  };
  assert.deepEqual(await mark(true), sorted([ana.id, ben.id]));
  assert.deepEqual(await mark(true), []);
  assert.deepEqual(await mark(false), [ben.id]);
});

// A confirmed plan with "Still in?" open, answered by a member and a guest.
async function askedPlan({ startsIn = 2, status = 'confirmed' } = {}) {
  const [host, ana] = [await mkUser('Host'), await mkUser('Ana')];
  const { rows: [plan] } = await pool.query(
    `INSERT INTO flocks (name, creator_id, venue_name, venue_id, venue_latitude, venue_longitude, status, event_time, reconfirm_opened_at)
     VALUES ('Dinner', $1, 'The Bar', 'ChIJcreateRetry0001', 40, -75, $2,
             (NOW() AT TIME ZONE 'UTC') + make_interval(hours => $3::int), NOW() - INTERVAL '10 minutes') RETURNING id`,
    [host.id, status, startsIn]
  );
  await pool.query(
    "INSERT INTO flock_members (flock_id, user_id, status, reconfirmed_at) VALUES ($1, $2, 'accepted', NOW()), ($1, $3, 'accepted', NOW())",
    [plan.id, host.id, ana.id]
  );
  await pool.query("INSERT INTO guest_rsvps (flock_id, name, status, reconfirmed_at) VALUES ($1, 'Cleo', 'in', NOW())", [plan.id]);
  const state = async () => (await pool.query(
    `SELECT f.reconfirm_opened_at IS NOT NULL AS open,
            (SELECT COUNT(*)::int FROM flock_members WHERE flock_id = f.id AND reconfirmed_at IS NOT NULL)
          + (SELECT COUNT(*)::int FROM guest_rsvps WHERE flock_id = f.id AND reconfirmed_at IS NOT NULL) AS answers
       FROM flocks f WHERE f.id = $1`, [plan.id]
  )).rows[0];
  return { host, id: plan.id, state };
}
const place = (over) => ({ venue_name: 'Elsewhere', venue_id: 'ChIJcreateRetry0009', venue_latitude: 40, venue_longitude: -75, ...over });

test('a new place closes "Still in?" and clears every answer about the old one', async () => {
  const { host, id, state } = await askedPlan();
  const res = await call('PUT', `/${id}`, host, place());
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.flock.venue_name, 'Elsewhere');
  assert.equal(res.body.flock.reconfirm_opened_at, null);
  assert.deepEqual(await state(), { open: false, answers: 0 });
  assert.ok(emits.filter((e) => e.event === 'flock_updated').every((e) => e.data.reconfirm_reset === true));
  assert.ok(emits.some((e) => e.event === 'flock_updated'));
});

test('the same place again, by id or by name, keeps the answers', async () => {
  for (const same of [
    place({ venue_name: 'The Bar and Grill', venue_id: 'ChIJcreateRetry0001' }),
    place({ venue_name: 'The Bar', venue_id: undefined }),
  ]) {
    const { host, id, state } = await askedPlan();
    const res = await call('PUT', `/${id}`, host, same);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(await state(), { open: true, answers: 3 });
  }
});

test('saving the place a plan already has tells nobody it moved, and a different place tells the others once', async () => {
  pushOn = true;
  for (const same of [
    place({ venue_name: 'The Bar and Grill', venue_id: 'ChIJcreateRetry0001' }),
    place({ venue_name: 'The Bar', venue_id: undefined }),
  ]) {
    const { host, id } = await askedPlan();
    assert.equal((await call('PUT', `/${id}`, host, same)).status, 200);
  }
  assert.deepEqual(await toldQuietly(), []);

  const { host, id } = await askedPlan();
  assert.equal((await call('PUT', `/${id}`, host, place())).status, 200);
  assert.deepEqual(await toldQuietly(), ['Dinner is now at Elsewhere.']);
});

test('a lock-in sent again after its answer was lost announces the plan once', async () => {
  pushOn = true;
  const { host, id } = await askedPlan({ status: 'planning' });
  const lockIn = { ...place({ venue_name: 'The Bar', venue_id: 'ChIJcreateRetry0001' }), status: 'confirmed' };
  for (let i = 0; i < 2; i += 1) assert.equal((await call('PUT', `/${id}`, host, lockIn)).status, 200);
  assert.deepEqual(await toldQuietly(), []);
  assert.deepEqual(pushes.map((p) => p.title), ["It's happening!"]);
});

test('once the plan has started or is done, moving on does not erase who was still in', async () => {
  for (const plan of [{ startsIn: -1 }, { status: 'completed' }]) {
    const { host, id, state } = await askedPlan(plan);
    const res = await call('PUT', `/${id}`, host, place());
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(await state(), { open: true, answers: 3 });
  }
});
