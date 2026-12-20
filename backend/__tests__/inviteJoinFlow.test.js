// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'invite-join-flow-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const pool = require('../config/database');

// ── Fixture plumbing (same shape as guestInviteHardening.test.js) ──────────
let handlers = [];
let log = [];

function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, raw: String(sql), params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = fn(params || [], flat);
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.resolve({ rows: [], rowCount: 0 });
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      log.push({ sql: String(sql).trim(), raw: String(sql), params: null });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

const pushMod = require('../services/pushHelper');
let pushes = [];
pushMod.pushIfOffline = async (io, userId, title, body, data) => {
  pushes.push({ userId, title, body, data });
  return { skipped: true, reason: 'test' };
};
pushMod.pushIfOfflineDebounced = async () => ({ skipped: true, reason: 'test' });

const guest = require('../routes/guest');

let emits = [];
const io = {
  to(room) { return { emit(event, payload) { emits.push({ room, event, payload }); } }; },
  in() { return { disconnectSockets() {} }; },
};

const app = express();
app.use(express.json());
app.set('io', io);
app.use('/api/guest', guest.router);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  emits = [];
  pushes = [];
  guest.newGuestLog.clear();
  guest.guestActionLog.clear();
  guest.joinLog.clear();
  require('../routes/flocks').__resetBudgets();
});

function on(re, fn) { handlers.push([re, fn]); }
function ran(re) { return log.filter((q) => re.test(q.sql)); }

const TOKEN = 'ABCDEFGHJKLM';

const link = (over = {}) => ({
  flock_id: 42, name: 'Dinner', event_time: '2026-09-01T01:00:00Z', venue_name: 'The Bar',
  status: 'planning', host_name: 'Ava Brooks', ...over,
});

// A signed-in caller. `tv` must match the row the auth middleware reads back or
// the token is rejected as revoked.
const VIEWER = {
  id: 7, email: 'sam@example.com', name: 'Sam Rivera', role: 'user',
  email_verified: true, is_banned: false, token_version: 0,
};

function tokenFor(user) {
  return jwt.sign({ userId: user.id, tv: user.token_version || 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

/** Answer the middleware's user lookup with this row. */
function scriptViewer(over = {}) {
  const user = { ...VIEWER, ...over };
  on(/SELECT id, email, name, role, email_verified, is_banned, token_version FROM users WHERE id = \$1/,
    () => ({ rows: [user] }));
  return user;
}

/** Everything the announcement half needs, so a successful join can complete. */
function scriptAnnounce() {
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'/,
    () => ({ rows: [{ user_id: 9 }, { user_id: 11 }] }));
  on(/FROM user_blocks/, () => ({ rows: [] }));
  on(/SELECT creator_id, name FROM flocks WHERE id = \$1/, () => ({ rows: [{ creator_id: 9, name: 'Dinner' }] }));
}

async function join(user, over = {}) {
  const res = await fetch(`${base}/api/guest/${over.token || TOKEN}/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(user ? { Authorization: `Bearer ${tokenFor(user)}` } : {}),
    },
    ...(over.body ? { body: JSON.stringify(over.body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: { 'retry-after': res.headers.get('retry-after') || undefined } };
}

const guestSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'guest.js'), 'utf8');
const authSrc = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'auth.js'), 'utf8');


test('no session is a 401 and the database is never asked about the link', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  const res = await join(null);
  assert.strictEqual(res.status, 401);
  assert.strictEqual(ran(/FROM flock_invite_links/).length, 0,
    'an anonymous caller must not even learn whether the token resolves');
});

test('a banned account cannot join through a link', async () => {
  // A ban is the whole reason chat is account-only. If a banned user could walk
  // back in through an invite link, the moderation stack would be decorative.
  scriptViewer({ is_banned: true });
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 403);
  assert.match(res.body.error, /suspended/i);
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0, 'nothing is written');
  assert.strictEqual(emits.length, 0, 'and no member screen hears about it');
});

test('an unverified account cannot join, and the refusal is written three times over', async () => {
  scriptViewer({ email_verified: false });
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.emailVerificationRequired, true);
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0);

  // Layer 1: the route mounts requireVerified.
  assert.match(guestSrc, /router\.post\('\/:token\/join',\s*\n\s*authenticate,\s*\n\s*requireVerified,/,
    'the route opts in explicitly');
  // Layer 2: the middleware deny list, which survives the route being renamed.
  assert.match(authSrc, /\{ method: 'POST', pattern: \/\^\\\/api\\\/guest\\\/\[\^\/\]\+\\\/join\$\/ \}/,
    'the URL backstop lists the new join path');
  // Layer 3: the write itself, which survives both middlewares being dropped.
  assert.match(guestSrc, /INSERT INTO flock_members[\s\S]*?WHERE EXISTS \(SELECT 1 FROM users u WHERE u\.id = \$2::int AND u\.email_verified IS NOT FALSE\)/,
    'the promotion itself refuses an unverified account');
});

test('there is still no unauthenticated write to chat anywhere on this surface', () => {
  // Guest RSVP and guest vote are inert rows; a message is user content on a public link
  // with no age gate, no account and no ban behind it.
  assert.ok(!/INSERT INTO messages/i.test(guestSrc), 'guest.js must never insert a message');
  assert.ok(!/send_message|new_message/.test(guestSrc), 'and must never emit one');

  // Exactly one route here is authenticated, and it is the join.
  const authed = guestSrc.match(/^\s*authenticate,$/gm) || [];
  assert.strictEqual(authed.length, 1, 'exactly one authenticated route in the guest router');
});


test('a dead, revoked or deleted-flock token is the same 404 a stranger gets', async () => {
  scriptViewer();
  const res = await join(VIEWER);
  assert.strictEqual(res.status, 404);
  assert.deepStrictEqual(res.body, { error: 'This invite link is no longer active' },
    'a signed-in caller learns no more about which tokens exist than an anonymous one');
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0);
});

test('a malformed token is a 400 before the database hears about it', async () => {
  scriptViewer();
  for (const bad of ['abcdefg', 'A'.repeat(65)]) {
    log = [];
    const res = await join(VIEWER, { token: bad });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(ran(/FROM flock_invite_links/).length, 0);
  }
});

test('a cancelled or completed plan refuses the join with a 409', async () => {
  for (const status of ['cancelled', 'completed']) {
    handlers = []; log = []; emits = [];
    guest.joinLog.clear();
    scriptViewer();
    on(/FROM flock_invite_links/, () => ({ rows: [link({ status })] }));
    scriptAnnounce();

    const res = await join(VIEWER);
    assert.strictEqual(res.status, 409, `${status} must not accept new members`);
    assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0);
  }
});


test('a stranger with the link becomes an accepted member and is told where to go', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: true });

  const ins = ran(/INSERT INTO flock_members/)[0];
  assert.ok(ins, 'the membership is written');
  assert.deepStrictEqual(ins.params, [42, 7], 'parameterized, and scoped to this link and this caller');
  assert.match(ins.sql, /'accepted'/, 'accepted, because accepted is what buys the chat');

  // The cap check and the write are serialized, for the same reason the guest
  // INSERT is: read-then-write on a route several people hit at once.
  assert.ok(ran(/pg_advisory_xact_lock/).length > 0, 'the write is serialized per flock');
  assert.ok(log.some((q) => q.sql === 'BEGIN') && log.some((q) => q.sql === 'COMMIT'));
});

test('a link join takes the flock lock before the membership statement', async () => {
  // POST /api/billing/:flockId/create divides the bill across the accepted roster it
  // reads under `SELECT id FROM flocks WHERE id = $1 FOR UPDATE`.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  const order = [];
  on(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => { order.push('lock'); return { rows: [{ id: 42 }] }; });
  on(/INSERT INTO flock_members/, () => { order.push('join'); return { rows: [{ id: 501 }], rowCount: 1 }; });
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(order, ['lock', 'join'],
    'the membership must be minted under the lock billing holds, not beside it');
  const begin = log.findIndex((q) => q.sql === 'BEGIN');
  const commit = log.findIndex((q) => q.sql === 'COMMIT');
  const joinAt = log.findIndex((q) => /INSERT INTO flock_members/.test(q.sql));
  assert.ok(begin > -1 && commit > -1 && begin < joinAt && joinAt < commit,
    'the membership statement must sit inside the transaction, not before or after it');
});

test('joining with the guest identity the page carried through signup retires its RSVP row', async () => {
  // The page stashes the guest UUID through signup and the join hides the row it proves
  // ownership of, in the same transaction as the membership.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  on(/UPDATE guest_rsvps SET is_hidden = TRUE/, () => ({ rows: [], rowCount: 1 }));
  scriptAnnounce();

  const uuid = '11111111-2222-4333-8444-555555555555';
  const res = await join(VIEWER, { body: { guestToken: uuid } });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: true });

  const hide = ran(/UPDATE guest_rsvps SET is_hidden = TRUE/)[0];
  assert.ok(hide, 'the guest row is retired');
  assert.deepStrictEqual(hide.params, [42, uuid, VIEWER.id],
    'scoped to this flock, the UUID the device holds, and the account whose name the row must carry');
  assert.match(hide.sql, /COALESCE\(is_hidden, false\) = false/,
    'an already-hidden row (a moderator takedown) is left exactly as the moderator put it');
  // Inside the same transaction as the membership, not after it.
  const commitAt = log.findIndex((q) => q.sql === 'COMMIT');
  const hideAt = log.findIndex((q) => /UPDATE guest_rsvps SET is_hidden = TRUE/.test(q.sql));
  assert.ok(hideAt > -1 && hideAt < commitAt, 'hidden before COMMIT, so the count is never wrong');
});

test('a garbage guest token hides nothing and cannot fail the join', async () => {
  // A stale stash, a doctored request, or a token from some other flock must never cost
  // somebody the membership: the join is the point, the cleanup is riding along.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER, { body: { guestToken: 'not-a-uuid; DROP TABLE guest_rsvps' } });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: true });
  assert.strictEqual(ran(/UPDATE guest_rsvps/).length, 0, 'nothing non-UUID reaches the database');
});

test('a blocked account cannot walk into the flock through the share link', async () => {
  // This route minted an accepted membership with no block check at all.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/JOIN user_blocks/, () => ({ rows: [{ '?column?': 1 }] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 403);
  // Telling the joiner which member blocked them would hand over the exact fact the block
  // exists to withhold: that this person is on this plan.
  assert.deepStrictEqual(res.body, { error: 'You cannot join this plan.', code: 'CANNOT_JOIN' });
  assert.ok(!/block/i.test(JSON.stringify(res.body)), 'the word does not appear either');

  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0, 'no membership is written');
  assert.strictEqual(ran(/pg_advisory_xact_lock/).length, 0,
    'a refusal never takes the per-flock lock');
  assert.ok(log.some((q) => q.sql === 'ROLLBACK'), 'the transaction it was asked in is rolled back');
  assert.ok(!log.some((q) => q.sql === 'COMMIT'), 'and nothing commits');
  assert.strictEqual(emits.length, 0);
  assert.strictEqual(pushes.length, 0, 'and the host is not pushed a name they blocked');
});

test('the link door asks the block question under the plan\'s row lock, the way the in-app accept does', async () => {
  // planFlowRaces.test.js forces that interleaving on a real database; this pins where
  // the question sits.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/JOIN user_blocks/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200, res.text);
  const at = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = log.findIndex((q) => q.sql === 'BEGIN');
  const rowLock = at(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const status = at(/^SELECT status FROM flocks WHERE id = \$1$/);
  const asked = at(/JOIN user_blocks/);
  const insert = at(/INSERT INTO flock_members/);
  assert.ok(begin > -1 && begin < rowLock, 'inside the transaction');
  assert.ok(rowLock < asked, 'after the plan\'s row is held');
  assert.ok(status < asked, 'after the status read the join commits against');
  assert.ok(asked < at(/pg_advisory_xact_lock/) && asked < insert, 'and before the lock and the write');
});

test('the block gate is bidirectional and reads the whole accepted roster', async () => {
  // Bidirectional, matching utils/blocks.js: it does not matter which side pressed the
  // button, and the query has to say so.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/JOIN user_blocks/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200, 'a clean roster still joins');

  const q = ran(/JOIN user_blocks/)[0];
  assert.ok(q, 'the gate is asked at all');
  assert.match(q.sql, /b\.blocker_id = \$2 AND b\.blocked_id = fm\.user_id/);
  assert.match(q.sql, /b\.blocked_id = \$2 AND b\.blocker_id = fm\.user_id/);
  assert.match(q.sql, /fm\.status = 'accepted'/, 'the roster, not every invited row');
  assert.deepStrictEqual(q.params, [42, 7], 'parameterized on the resolved flock and the JWT caller');
  assert.strictEqual(ran(/JOIN user_blocks/).length, 1, 'asked once, not once per member');
});

test('an existing accepted member is not evicted by a block made after they joined', async () => {
  // The gate is about a NEW membership, so it must not even be asked here.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  on(/JOIN user_blocks/, () => ({ rows: [{ '?column?': 1 }] }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: false });
  assert.strictEqual(ran(/JOIN user_blocks/).length, 0,
    'the already-in answer comes first and costs one indexed read');
});

test('the flock hears about it exactly the way it hears about an invite acceptance', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  await join(VIEWER);
  // The response is sent before the fan-out; give the after-response work a tick.
  await new Promise((r) => setTimeout(r, 30));

  const responded = emits.filter((e) => e.event === 'flock_invite_responded');
  assert.ok(responded.length > 0, 'members are told somebody joined');
  for (const e of responded) {
    assert.match(e.room, /^user:/, 'per-member rooms, not the flock room a host is rarely sitting in');
    assert.strictEqual(e.payload.action, 'accepted');
    assert.strictEqual(e.payload.userId, 7);
    assert.ok(!('email' in e.payload), 'no email crosses to a member screen');
  }

  // The block check ran, so a joiner is never announced to somebody who
  // blocked them.
  assert.ok(ran(/FROM user_blocks/).length > 0, 'the fan-out is block-aware');

  // And an offline host gets the same push an invite acceptance sends.
  assert.strictEqual(pushes.length, 1);
  assert.strictEqual(pushes[0].userId, 9);
  assert.match(pushes[0].title, /Sam Rivera is going!/);
  assert.strictEqual(pushes[0].data.type, 'flock_rsvp');
});

// A link is how a whole group arrives at once, which made this the likeliest place in the
// app to produce the burst routes/flocks.js built the RSVP digest to stop.
test('a second person through the same link is batched, not a second interruption', async () => {
  const scriptJoinable = (user) => {
    handlers = [];
    scriptViewer(user);
    on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
    on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
    on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
    on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
    scriptAnnounce();
  };

  scriptJoinable({});
  await join(VIEWER);
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(pushes.length, 1, 'the first arrival is still immediate; that is the reward of hosting');

  pushes = [];
  const second = { ...VIEWER, id: 8, name: 'Jo Kim', email: 'jo@example.com' };
  scriptJoinable(second);
  await join(second);
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(pushes.length, 0, 'the second arrival waits for the window instead of buzzing the host again');

  await require('../routes/flocks').__testables.flushRsvpWindow('42');
  assert.strictEqual(pushes.length, 1);
  assert.strictEqual(pushes[0].userId, 9);
  assert.strictEqual(pushes[0].title, 'Jo Kim is going!');
  assert.strictEqual(pushes[0].data.fromUserId, '8');
});

test('an announcement failure never turns a committed join into a 500', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 1 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'/, () => {
    throw new Error('socket fan-out exploded');
  });

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200, 'the membership is committed; the broadcast is not the caller\'s problem');
  assert.strictEqual(res.body.joined, true);
});


test('someone already in the flock is sent to the chat, silently', async () => {
  // The host tapping their own share link, or anyone re-opening it later. This
  // must not be an error, must not re-announce, and must not write.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: false });
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0, 'nothing is written');
  assert.strictEqual(emits.length, 0, 'nothing is announced twice');
  assert.strictEqual(pushes.length, 0, 'and the host is not notified again');
  assert.strictEqual(ran(/pg_advisory_xact_lock/).length, 0,
    'the common re-tap costs one indexed read, not a transaction');
});

test('an already-invited account joins without being counted as new weight', async () => {
  // The cap exists to stop a leaked link packing a flock, and a row the host created is
  // not a link walk-up, so it is not capped.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'invited' }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.joined, true);
  assert.strictEqual(ran(/SELECT COUNT\(\*\)::int AS n FROM flock_members/).length, 0,
    'an invited account is not measured against the walk-up cap');
});


test('a leaked link cannot pack a flock past the member cap', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/,
    () => ({ rows: [{ n: guest.LINK_JOIN_MEMBER_CAP }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  scriptAnnounce();

  const res = await join(VIEWER);
  assert.strictEqual(res.status, 409);
  assert.match(res.body.error, /full/i);
  assert.strictEqual(res.body.flockFull, true);
  assert.strictEqual(res.headers['retry-after'], undefined,
    'a permanent cap must not carry a Retry-After, which is a promise that waiting works');
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0, 'the refused join writes nothing');
  assert.ok(log.some((q) => q.sql === 'ROLLBACK'), 'and the transaction is rolled back');
});

test('one account cannot spend the route in a loop', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  // Never a member, so every call does the full amount of work — which is
  // exactly the shape the budget exists to bound.
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 1 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [], rowCount: 0 }));
  scriptAnnounce();

  const cap = guest.JOINS_PER_USER_PER_FLOCK;
  for (let i = 0; i < cap; i++) {
    const res = await join(VIEWER);
    assert.strictEqual(res.status, 200, `try ${i + 1} of ${cap}`);
  }
  const refused = await join(VIEWER);
  assert.strictEqual(refused.status, 429);
  assert.match(refused.body.error, /hour/i);
  assert.ok(!/\bminute\b/i.test(refused.body.error),
    'an hourly window is telling the caller to come back in a minute again');
  assert.ok(refused.body.retryAfterSeconds > 60 * 50,
    'the machine-readable window is shorter than the limit it describes');
  assert.strictEqual(refused.headers['retry-after'], String(refused.body.retryAfterSeconds),
    'the header and the body disagree about the same window');
});

test('the budget is keyed per user AND per flock, so one abuser cannot lock others out', () => {
  const log2 = guest.joinLog;
  log2.clear();
  assert.match(guestSrc, /joinCounter\.allow\(`\$\{req\.user\.id\}\|\$\{link\.flock_id\}`\)/,
    'the key is the pair, not the user alone');
});


test('a member who answered the link by name before signing in has that guest row retired too', async () => {
  // The hide and the vote carry run in one transaction for this branch too, and the
  // removal is announced after the response the way the new-member path announces it.
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  on(/UPDATE guest_rsvps SET is_hidden = TRUE/, () => ({ rows: [{ id: 77 }], rowCount: 1 }));
  // The guest's pick, and whether it is newer than any vote the account holds.
  on(/FROM guest_votes gv WHERE gv\.flock_id = \$1 AND gv\.guest_rsvp_id = ANY\(\$3::int\[\]\)/,
    () => ({ rows: [{ venue_name: 'The Bar', newest: true }] }));
  on(/INSERT INTO venue_votes/, () => ({ rows: [{ venue_name: 'The Bar' }], rowCount: 1 }));
  scriptAnnounce();

  const uuid = '11111111-2222-4333-8444-555555555555';
  const res = await join(VIEWER, { body: { guestToken: uuid } });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, { flockId: 42, flockName: 'Dinner', joined: false });
  const hid = ran(/UPDATE guest_rsvps SET is_hidden = TRUE/);
  assert.strictEqual(hid.length, 1, 'the guest row must be retired for an existing member too');
  assert.deepStrictEqual(hid[0].params, [42, uuid, VIEWER.id]);
  const promoted = ran(/INSERT INTO venue_votes/);
  assert.strictEqual(promoted.length, 1, 'and the guest vote comes with them');
  assert.deepStrictEqual(promoted[0].params, [42, VIEWER.id, 'The Bar']);
  assert.strictEqual(ran(/INSERT INTO flock_members/).length, 0, 'no second membership');
  // One transaction: the hide, the vote and the clearing of any other vote
  // land together or not at all.
  const at = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = at(/^BEGIN/);
  const commit = at(/^COMMIT/);
  assert.ok(begin > -1 && begin < at(/UPDATE guest_rsvps SET is_hidden = TRUE/)
    && at(/INSERT INTO venue_votes/) < commit, 'the hide and the carried vote commit together');
  // The order every join takes: flockvote:, the plan's row, and only then the guest row.
  assert.ok(at(/flockvote:/) > begin && at(/flockvote:/) < at(/^SELECT id FROM flocks WHERE id = \$1 FOR UPDATE$/)
    && at(/^SELECT id FROM flocks WHERE id = \$1 FOR UPDATE$/) < at(/^SELECT status FROM flocks WHERE id = \$1$/)
    && at(/^SELECT status FROM flocks WHERE id = \$1$/) < at(/UPDATE guest_rsvps SET is_hidden = TRUE/),
  'flockvote:, then the plan\'s row and its status, then the guest row');
});


function scriptCarry({ newest }) {
  on(/FROM guest_votes gv WHERE gv\.flock_id = \$1 AND gv\.guest_rsvp_id = ANY\(\$3::int\[\]\)/,
    () => ({ rows: [{ venue_name: 'The Bar', newest }] }));
  on(/INSERT INTO venue_votes/, () => ({ rows: [{ venue_name: 'The Bar' }], rowCount: 1 }));
  on(/DELETE FROM venue_votes/, () => ({ rows: [], rowCount: 1 }));
  // broadcastGuestVote's tally and roster reads.
  on(/MIN\(venue_id\) FILTER/, () => ({ rows: [{ venue_name: 'The Bar', venue_id: null, member_count: 1, voter_rows: [] }] }));
  on(/AS guest_count/, () => ({ rows: [] }));
}

test('a newer guest pick replaces the member\'s other vote, never sits beside it', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  on(/UPDATE guest_rsvps SET is_hidden = TRUE/, () => ({ rows: [{ id: 77 }], rowCount: 1 }));
  scriptCarry({ newest: true });
  scriptAnnounce();

  const res = await join(VIEWER, { body: { guestToken: '11111111-2222-4333-8444-555555555555' } });
  assert.strictEqual(res.status, 200, res.text);
  const lock = log.findIndex((q) => /pg_advisory_xact_lock\(hashtext\('flockvote:' \|\| \$1::text \|\| ':' \|\| \$2::text\)\)/.test(q.sql));
  assert.ok(lock > -1, 'the member vote routes\' own lock is taken');
  assert.deepStrictEqual(log[lock].params, ['42', String(VIEWER.id)]);
  const ins = log.findIndex((q) => /INSERT INTO venue_votes/.test(q.sql));
  const del = log.findIndex((q) => /^DELETE FROM venue_votes WHERE flock_id = \$1 AND user_id = \$2 AND venue_name <> \$3$/.test(q.sql));
  assert.ok(lock < ins && ins < del, 'lock, then the pick is written, then every other venue is cleared');
  assert.deepStrictEqual(log[del].params, [42, VIEWER.id, 'The Bar']);
  assert.match(log[ins].sql, /WHERE EXISTS \(SELECT 1 FROM flocks WHERE id = \$1::int AND status NOT IN \('completed', 'cancelled'\)\)/,
    'written only while the plan is open, like every vote write');
  assert.doesNotMatch(log[ins].sql, /ON CONFLICT DO NOTHING/, 'the copy that left two votes is gone');
});

test('an older guest pick does not overwrite a vote the member cast since, and the tally still moves', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  on(/UPDATE guest_rsvps SET is_hidden = TRUE/, () => ({ rows: [{ id: 77 }], rowCount: 1 }));
  scriptCarry({ newest: false });
  scriptAnnounce();

  const res = await join(VIEWER, { body: { guestToken: '11111111-2222-4333-8444-555555555555' } });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(ran(/INSERT INTO venue_votes/).length, 0, 'the member\'s newer vote stands');
  assert.strictEqual(ran(/DELETE FROM venue_votes/).length, 0, 'and is not cleared');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(emits.some((e) => e.event === 'new_vote' && Array.isArray(e.payload.votes)),
    'the guest vote left the guest tally, so members get the re-tallied new_vote');
});

test('a new member\'s carried vote follows the same rule inside the join transaction', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM flock_members/, () => ({ rows: [{ n: 4 }] }));
  on(/INSERT INTO flock_members/, () => ({ rows: [{ id: 501 }], rowCount: 1 }));
  on(/UPDATE guest_rsvps SET is_hidden = TRUE/, () => ({ rows: [{ id: 77 }], rowCount: 1 }));
  scriptCarry({ newest: true });
  scriptAnnounce();

  const res = await join(VIEWER, { body: { guestToken: '11111111-2222-4333-8444-555555555555' } });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.joined, true);
  const at = (re) => log.findIndex((q) => re.test(q.sql));
  const commit = at(/^COMMIT/);
  assert.ok(at(/^BEGIN/) < at(/flockvote:/) && at(/flockvote:/) < at(/FOR UPDATE/),
    'the vote routes\' lock, then the plan\'s row');
  assert.ok(at(/FOR UPDATE/) < at(/INSERT INTO flock_members/)
    && at(/INSERT INTO flock_members/) < at(/INSERT INTO venue_votes/)
    && at(/DELETE FROM venue_votes/) < commit,
    'then the membership, then the vote, then one COMMIT');
});

test('a member re-tapping the link with no guest identity is still the one indexed read', async () => {
  scriptViewer();
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT status FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/,
    () => ({ rows: [{ status: 'accepted' }] }));
  scriptAnnounce();
  const res = await join(VIEWER);
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(ran(/UPDATE guest_rsvps/).length, 0, 'nothing to retire, nothing touched');
});
