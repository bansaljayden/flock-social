'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const jsonRequest = require('./helpers/jsonRequest');
const { listen } = require('./helpers/testServer');

const realDb = require('./helpers/realDb');

const db = realDb('budgetBillIntegrity');
process.env.JWT_SECRET = 'test-secret-for-budget-bill-integrity';

// The "You owe" pushes the bill route asks for, noted on their way to the real sender.
const pushSender = require('../services/pushHelper');
const sendPush = pushSender.pushIfOffline;
const owed = [];
pushSender.pushIfOffline = (toIo, userId, title, body, data) => {
  if (data && data.type === 'bill_created') owed.push({ userId, body });
  return sendPush(toIo, userId, title, body, data);
};

let pool;
let server;
let base;
let signUserToken;
let seq = 0;

// Every socket event the routes send, by room, in the order they were sent.
const emits = [];
const io = {
  sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
  to(room) {
    const op = { except() { return op; }, emit(event, payload) { emits.push({ room, event, payload }); } };
    return op;
  },
  in() { return { socketsLeave() {}, disconnectSockets() {} }; },
  socketsLeave() {},
};

test.before(async () => {
  pool = await db.start();

  ({ signUserToken } = require('../middleware/auth'));

  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/budget', require('../routes/budget'));
  app.use('/api/billing', require('../routes/billing'));
  app.use('/api/flocks', require('../routes/flocks'));
  app.use('/api/guest', require('../routes/guest').router);
  // The data export, which lists a person's bill shares (section 9).
  app.use('/api/users', require('../routes/users'));
  server = http.createServer(app);
  base = await listen(server);
});

test.after(() => db.stop(server));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const call = (method, url, { token, body, headers = {} } = {}) =>
  jsonRequest(method, base + url, body, { token, headers });

async function mkUser(name) {
  seq += 1;
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, email_verified)
     VALUES ($1, 'x', $2, true) RETURNING *`,
    [`u${seq}-${Date.now()}@budgetbill.test`, name]
  );
  return { ...rows[0], token: signUserToken(rows[0]) };
}

async function mkFlock(creator, members, { budget = true, ghost = true, status = 'confirmed' } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO flocks (name, creator_id, status, event_time, budget_enabled, ghost_mode_enabled)
     VALUES ('Dinner', $1, $2, (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 days', $3, $4) RETURNING id`,
    [creator.id, status, budget, ghost]
  );
  const flockId = rows[0].id;
  for (const m of [creator, ...members]) {
    await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [flockId, m.id]);
  }
  return flockId;
}

async function mkLink(flockId, creator) {
  seq += 1;
  const token = `BudgBill${seq}x${flockId}zzzz`.slice(0, 20);
  await pool.query('INSERT INTO flock_invite_links (token, flock_id, created_by) VALUES ($1, $2, $3)', [token, flockId, creator.id]);
  return token;
}

async function mkGuest(flockId, name) {
  const { rows } = await pool.query(
    "INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, $2, 'in') RETURNING id, guest_token",
    [flockId, name]
  );
  return rows[0];
}

const submit = (flockId, user, amount) => call('POST', `/api/budget/${flockId}/submit`, {
  token: user.token, body: amount === 'skip' ? { amount: 0, skipped: true } : { amount },
});
const leave = (flockId, user) => pool.query('DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2', [flockId, user.id]);
const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond) => { for (let i = 0; i < 400 && !cond(); i += 1) await sleep(5); };

test('the last member without an answer leaving settles the budget for everybody still in', async () => {
  const [ana, bo, cy, dee, eve] = await Promise.all(['Ana', 'Bo', 'Cy', 'Dee', 'Eve'].map(mkUser));
  const flockId = await mkFlock(ana, [bo, cy, dee, eve]);
  for (const [who, amount] of [[ana, 40], [bo, 60], [cy, 80]]) {
    const r = await submit(flockId, who, amount);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.budgetLocked, false);
  }
  const plan = () => one('SELECT budget_locked, budget_ceiling FROM flocks WHERE id = $1', [flockId]);
  const settled = () => emits.filter((e) => e.event === 'budget_updated' && e.payload.flockId === flockId && e.payload.budgetLocked);

  // Dee has not answered either, so one of them leaving settles nothing.
  assert.equal((await call('POST', `/api/flocks/${flockId}/leave`, { token: eve.token })).status, 200);
  await sleep(200);
  assert.equal((await plan()).budget_locked, false);

  assert.equal((await call('POST', `/api/flocks/${flockId}/leave`, { token: dee.token })).status, 200);
  await until(() => settled().length > 0);
  assert.equal(settled()[0]?.payload.ceiling, 40);
  const row = await plan();
  assert.equal(row.budget_locked, true);
  assert.equal(Number(row.budget_ceiling), 40);
});

test('a payer cannot hand the bill on once somebody has paid them, and the payment stays theirs', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const flockId = await mkFlock(alice, [bob, carol]);

  let r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 60 } });
  assert.equal(r.status, 201, r.text);
  r = await call('POST', `/api/billing/${flockId}/settle`, { token: bob.token });
  assert.equal(r.status, 200, r.text);

  // Alice names Bob as payer after Bob has paid her his $20.
  r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 60, paidBy: bob.id } });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'PAYMENTS_RECORDED');

  // Nothing moved: Alice is still the payer and Bob's payment is still his.
  const bill = await one('SELECT id, paid_by FROM bill_splits WHERE flock_id = $1', [flockId]);
  assert.equal(bill.paid_by, alice.id);
  const bobRow = await one('SELECT amount, paid_amount, settled FROM bill_split_shares WHERE bill_id = $1 AND user_id = $2', [bill.id, bob.id]);
  assert.equal(bobRow.settled, true);
  assert.equal(Number(bobRow.amount), 20);
  const links = await call('GET', `/api/billing/${flockId}/payment-links`, { token: carol.token });
  assert.equal(links.status, 200, links.text);
  assert.equal(links.body.payTo, 'Alice', 'the links point at whoever really holds the bill');
  assert.equal(links.body.amount, 20);

  // A payment to Carol's credit blocks it the same way, and Alice can still
  // correct the total: Bob's $20 rides across as credit on his new $30.
  r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 90 } });
  assert.equal(r.status, 201, r.text);
  const bobShare = r.body.bill.shares.find((s) => s.userId === bob.id);
  assert.deepEqual(
    { amount: bobShare.amount, paidAmount: bobShare.paidAmount, outstanding: bobShare.outstanding, settled: bobShare.settled },
    { amount: 30, paidAmount: 20, outstanding: 10, settled: false }
  );
  r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 90, paidBy: carol.id } });
  assert.equal(r.status, 409, 'a carried credit is a payment on record too');
});

test('with nothing paid yet, the payer can still hand the bill on, and owes the new payer', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const flockId = await mkFlock(alice, [bob, carol]);

  let r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 60 } });
  assert.equal(r.status, 201, r.text);
  r = await call('POST', `/api/billing/${flockId}/create`, { token: alice.token, body: { totalAmount: 60, paidBy: bob.id } });
  assert.equal(r.status, 201, r.text);
  const by = Object.fromEntries(r.body.bill.shares.map((s) => [s.userId, s]));
  assert.equal(by[alice.id].settled, false, 'the former payer owes the new one');
  assert.equal(by[alice.id].outstanding, 20);
  assert.equal(by[bob.id].settled, true, 'the new payer is square with themselves');
  const links = await call('GET', `/api/billing/${flockId}/payment-links`, { token: alice.token });
  assert.equal(links.body.payTo, 'Bob');
});

test('two members and a guest who all answer do not settle, and the member count on the wire says why', async () => {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const flockId = await mkFlock(ann, [ben]);
  const link = await mkLink(flockId, ann);
  const gus = await mkGuest(flockId, 'Gus');

  assert.equal((await submit(flockId, ann, 40)).status, 200);
  emits.length = 0;
  const guestAnswer = await call('POST', `/api/guest/${link}/budget`, { body: { guestToken: gus.guest_token, amount: 35 } });
  assert.equal(guestAnswer.status, 200, guestAnswer.text);
  assert.equal(guestAnswer.body.budgetLocked, false);
  assert.ok(!('memberCount' in guestAnswer.body), 'the guest door\'s own reply is unchanged');
  // The room's copy of the guest's answer carries the member count.
  const toAnn = emits.filter((e) => e.event === 'budget_updated' && e.room === `user:${ann.id}`);
  assert.equal(toAnn.at(-1).payload.memberCount, 2);

  const last = await submit(flockId, ben, 50);
  assert.equal(last.status, 200, last.text);
  assert.equal(last.body.submissionCount, 3, 'three people answered');
  assert.equal(last.body.totalMembers, 3);
  assert.equal(last.body.memberCount, 2, 'two of them are members');
  assert.equal(last.body.isReady, false);
  assert.equal(last.body.budgetLocked, false, 'a guest made three and the budget settled');
  assert.equal(last.body.ceiling, null);

  const status = await call('GET', `/api/budget/${flockId}`, { token: ann.token });
  assert.equal(status.body.memberCount, 2);
  assert.equal(status.body.totalMembers, 3);
  assert.equal(status.body.isReady, false);
  const lock = await call('POST', `/api/budget/${flockId}/lock`, { token: ann.token });
  assert.equal(lock.status, 400, 'the creator cannot lock it either');
  const f = await one('SELECT budget_locked, budget_ceiling FROM flocks WHERE id = $1', [flockId]);
  assert.deepEqual({ locked: f.budget_locked, ceiling: f.budget_ceiling }, { locked: false, ceiling: null });

  // A third member makes three, and the guest's $35 is the number.
  const dee = await mkUser('Dee');
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [flockId, dee.id]);
  const settling = await submit(flockId, dee, 60);
  assert.equal(settling.body.budgetLocked, true);
  assert.equal(settling.body.ceiling, 35, 'a guest\'s amount binds the number');
});

test('a reset takes the ghost-commit shell with it, so the next estimate is the next number', async () => {
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const d = await mkUser('Dot');
  const flockId = await mkFlock(a, [b, c, d]);

  for (const [u, amt] of [[a, 40], [b, 50], [c, 60]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await submit(flockId, d, 70)).body.ceiling, 40);
  let r = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: a.token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.estimatedShare, 40);
  const shell = await one('SELECT id, total_amount FROM bill_splits WHERE flock_id = $1 AND paid_by IS NULL', [flockId]);
  assert.equal(Number(shell.total_amount), 160, 'the ceiling times four members');

  r = await call('POST', `/api/budget/${flockId}/reset`, { token: a.token });
  assert.equal(r.status, 200, r.text);
  assert.equal((await pool.query('SELECT 1 FROM bill_splits WHERE flock_id = $1', [flockId])).rowCount, 0,
    'the shell estimated from the cleared number survived the reset');
  assert.equal((await pool.query('SELECT 1 FROM bill_split_shares WHERE bill_id = $1', [shell.id])).rowCount, 0);

  for (const [u, amt] of [[a, 30], [b, 50], [c, 60]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await submit(flockId, d, 70)).body.ceiling, 30);
  r = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: b.token });
  assert.equal(r.body.estimatedShare, 30);

  const bill = await call('GET', `/api/billing/${flockId}`, { token: a.token });
  assert.equal(bill.status, 200, bill.text);
  assert.equal(bill.body.bill.hasPayer, false);
  assert.equal(bill.body.bill.estimate, true, 'a bill nobody ever posted is an estimate');
  assert.deepEqual(bill.body.bill.shares.map((s) => [s.userId, s.amount]), [[b.id, 30]],
    'an old commitment at the old cap is still on the bill');
  assert.equal(bill.body.bill.totalAmount, null);
});

test('a reset leaves a payerless bill that records a real payment', async () => {
  // paid_by NULL is also a real bill whose payer deleted their account, and a
  // settled row on it is the record that somebody paid.
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const flockId = await mkFlock(a, [b, c]);
  for (const [u, amt] of [[a, 40], [b, 50]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await submit(flockId, c, 60)).body.budgetLocked, true);
  const { rows: [bill] } = await pool.query(
    "INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent) VALUES ($1, 90, 'equal', NULL, 0) RETURNING id",
    [flockId]
  );
  await pool.query(
    'INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled) VALUES ($1, $2, 30, false, true), ($1, $3, 30, true, false)',
    [bill.id, b.id, c.id]
  );
  const r = await call('POST', `/api/budget/${flockId}/reset`, { token: a.token });
  assert.equal(r.status, 200, r.text);
  assert.equal((await pool.query('SELECT 1 FROM bill_split_shares WHERE bill_id = $1', [bill.id])).rowCount, 2,
    'a reset deleted a bill that records a payment');
});

test('an earlier answer can reach the room after the answer that settled the budget, with no number', async () => {
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const flockId = await mkFlock(a, [b, c]);
  assert.equal((await submit(flockId, a, 40)).status, 200);

  // Hold the NEXT fan-out roster read. Bea's answer commits and then waits on
  // it, exactly where a busy pool makes a real request wait.
  const ROSTER = /^\s*SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'\s*$/;
  const realQuery = pool.query;
  let armed = true;
  let held = false;
  let release;
  const gate = new Promise((r) => { release = r; });
  pool.query = function held_(text, params) {
    if (armed && typeof text === 'string' && ROSTER.test(text)) {
      armed = false;
      held = true;
      return gate.then(() => realQuery.call(pool, text, params));
    }
    return realQuery.call(pool, text, params);
  };
  emits.length = 0;
  let beaReply;
  try {
    const bea = submit(flockId, b, 50);
    await until(() => held);
    assert.ok(held, 'Bea\'s answer never reached its fan-out');
    // Bea's row is committed, so Cal's is the last answer and settles it.
    const cal = await submit(flockId, c, 60);
    assert.equal(cal.status, 200, cal.text);
    assert.equal(cal.body.budgetLocked, true);
    assert.equal(cal.body.ceiling, 40);
    release();
    beaReply = await bea;
  } finally {
    release();
    pool.query = realQuery;
  }
  assert.equal(beaReply.status, 200, beaReply.text);
  assert.equal(beaReply.body.ceiling, null, 'Bea\'s own reply carries no number either');
  assert.equal(beaReply.body.budgetLocked, false);

  const toAva = emits.filter((e) => e.event === 'budget_updated' && e.room === `user:${a.id}`).map((e) => e.payload);
  assert.equal(toAva.length, 2);
  assert.deepEqual([toAva[0].budgetLocked, toAva[0].ceiling], [true, 40], 'the settle reached Ava first');
  assert.deepEqual([toAva[1].budgetLocked, toAva[1].ceiling], [false, null],
    'and the earlier answer after it: a client that applies it verbatim loses the number');
  const status = await call('GET', `/api/budget/${flockId}`, { token: a.token });
  assert.deepEqual([status.body.budgetLocked, status.body.ceiling], [true, 40], 'while the budget is settled at 40');
});

test('a viewer with a share hidden by a block gets no total, and nobody else loses theirs', async () => {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const mal = await mkUser('Mal');
  const flockId = await mkFlock(ann, [ben, mal]);
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [ben.id, mal.id]);

  emits.length = 0;
  const r = await call('POST', `/api/billing/${flockId}/create`, {
    token: ann.token,
    body: {
      totalAmount: 100,
      splitType: 'custom',
      customShares: [{ userId: ann.id, amount: 30 }, { userId: ben.id, amount: 30 }, { userId: mal.id, amount: 40 }],
    },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.bill.totalWithTip, 100, 'the payer, with nothing hidden, keeps the total');

  // The fan-out runs after the response, one copy per member.
  await until(() => emits.filter((e) => e.event === 'bill_created').length === 3);
  const copy = (u) => emits.find((e) => e.event === 'bill_created' && e.room === `user:${u.id}`).payload.bill;
  assert.deepEqual(copy(ben).shares.map((s) => s.amount), [30, 30]);
  assert.equal(copy(ben).totalWithTip, null, '$100 less the two rows Ben sees is Mal\'s $40');
  assert.equal(copy(ben).totalAmount, null);
  assert.equal(copy(mal).totalWithTip, null, 'both sides of a block, so neither copy says who blocked');
  assert.equal(copy(ann).totalWithTip, 100);

  const asBen = await call('GET', `/api/billing/${flockId}`, { token: ben.token });
  assert.equal(asBen.body.bill.totalWithTip, null);
  assert.equal(asBen.body.bill.totalAmount, null);
  assert.equal(asBen.body.bill.shareCount, 3, 'the count still says a row is hidden, as it did before');
  assert.equal(asBen.body.bill.shares.length, 2);
  const asAnn = await call('GET', `/api/billing/${flockId}`, { token: ann.token });
  assert.equal(asAnn.body.bill.totalWithTip, 100);
});

test('a sharer leaving after the settle moves no reader of the number, exactly as a skipper leaving does not', async () => {
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const d = await mkUser('Dot');
  const e = await mkUser('Eli');
  const flockId = await mkFlock(a, [b, c, d, e]);
  const link = await mkLink(flockId, a);
  const gus = await mkGuest(flockId, 'Gus');

  for (const [u, amt] of [[a, 60], [b, 'skip'], [c, 80], [d, 'skip']]) assert.equal((await submit(flockId, u, amt)).status, 200);
  const g = await call('POST', `/api/guest/${link}/budget`, { body: { guestToken: gus.guest_token, amount: 100 } });
  assert.equal(g.status, 200, g.text);
  const settling = await submit(flockId, e, 90);
  assert.equal(settling.body.budgetLocked, true, 'three members shared and all six answered');
  assert.equal(settling.body.ceiling, 60);

  const readers = async () => {
    const budget = await call('GET', `/api/budget/${flockId}`, { token: a.token });
    const list = await call('GET', '/api/flocks', { token: a.token });
    const detail = await call('GET', `/api/flocks/${flockId}`, { token: a.token });
    const updated = await call('PUT', `/api/flocks/${flockId}`, { token: a.token, body: { name: 'Dinner' } });
    const me = await call('POST', `/api/guest/${link}/me`, { body: { guestToken: gus.guest_token } });
    for (const res of [budget, list, detail, updated, me]) assert.equal(res.status, 200, res.text);
    return {
      budget: [budget.body.ceiling, budget.body.isReady, budget.body.budgetLocked],
      list: Number(list.body.flocks.find((f) => f.id === flockId).budget_ceiling),
      detail: Number(detail.body.flock.budget_ceiling),
      updated: Number(updated.body.flock.budget_ceiling),
      guest: [me.body.budget.ceiling, me.body.budget.isReady],
    };
  };
  const settled = { budget: [60, true, true], list: 60, detail: 60, updated: 60, guest: [60, true] };
  assert.deepEqual(await readers(), settled);

  await leave(flockId, c);   // Cal shared $80
  assert.deepEqual(await readers(), settled, 'a sharer leaving changed what the room reads, which names them');
  await leave(flockId, b);   // Bea skipped
  assert.deepEqual(await readers(), settled);

  // The two readers in billing agree: the estimate is still the number, and
  // the shell it writes is still readable.
  const ghost = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: a.token });
  assert.equal(ghost.status, 200, ghost.text);
  assert.equal(ghost.body.estimatedShare, 60);
  const shell = await call('GET', `/api/billing/${flockId}`, { token: d.token });
  assert.equal(shell.body.bill.shares.find((s) => s.userId === a.id).amount, 60);
});

test('a flock locked over fewer than three shared amounts publishes nothing on any reader', async () => {
  // Counting every member row, present or not, it still has fewer than three.
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const flockId = await mkFlock(a, [b, c]);
  await pool.query(
    "INSERT INTO budget_submissions (flock_id, user_id, amount, skipped) VALUES ($1, $2, 47.13, false), ($1, $3, NULL, true)",
    [flockId, a.id, b.id]
  );
  await pool.query('UPDATE flocks SET budget_locked = true, budget_ceiling = 47.13 WHERE id = $1', [flockId]);

  const budget = await call('GET', `/api/budget/${flockId}`, { token: c.token });
  const list = await call('GET', '/api/flocks', { token: c.token });
  const detail = await call('GET', `/api/flocks/${flockId}`, { token: c.token });
  const updated = await call('PUT', `/api/flocks/${flockId}`, { token: a.token, body: { name: 'Dinner' } });
  const ghost = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: c.token });
  assert.equal(budget.body.ceiling, null);
  assert.equal(budget.body.isReady, false);
  assert.equal(list.body.flocks.find((f) => f.id === flockId).budget_ceiling, null);
  assert.equal(detail.body.flock.budget_ceiling, null);
  assert.equal(updated.body.flock.budget_ceiling, null);
  assert.equal(ghost.status, 400, ghost.text);
  for (const res of [budget, list, detail, updated, ghost]) {
    assert.ok(!res.text.includes('47.13') && !res.text.includes('"45'), `a one-amount number reached the wire: ${res.text.slice(0, 200)}`);
  }
});

// bill_splits.paid_by is ON DELETE SET NULL, so a posted bill whose payer deletes their
// account reads paid_by NULL exactly like a ghost-commit shell.

// Ghost commitments from everyone, then the real bill posted over them by Pat, then Pat's
// account deleted.
async function postedOverShellThenPayerGone() {
  const host = await mkUser('Hana');
  const pat = await mkUser('Pat');
  const bea = await mkUser('Bea');
  const cal = await mkUser('Cal');
  const flockId = await mkFlock(host, [pat, bea, cal]);
  for (const [u, amt] of [[host, 40], [pat, 50], [bea, 60]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await submit(flockId, cal, 70)).body.ceiling, 40);
  for (const u of [host, pat, bea, cal]) {
    const r = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: u.token });
    assert.equal(r.status, 200, r.text);
  }
  const posted = await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: 180 } });
  assert.equal(posted.status, 201, posted.text);
  const bill = await one('SELECT id FROM bill_splits WHERE flock_id = $1', [flockId]);
  const rows = (await pool.query('SELECT user_id, amount, committed, settled FROM bill_split_shares WHERE bill_id = $1', [bill.id])).rows;
  assert.ok(rows.every((s) => s.committed === true), 'every real row carried the commitment across');
  await pool.query('DELETE FROM users WHERE id = $1', [pat.id]);
  const after = await one('SELECT paid_by FROM bill_splits WHERE id = $1', [bill.id]);
  assert.equal(after.paid_by, null, 'the foreign key cleared the payer');
  return { host, bea, cal, flockId, billId: bill.id };
}

test('a reset keeps a posted bill whose payer deleted their account, every row a commitment or not', async () => {
  const { host, flockId, billId } = await postedOverShellThenPayerGone();
  const r = await call('POST', `/api/budget/${flockId}/reset`, { token: host.token });
  assert.equal(r.status, 200, r.text);
  const bill = await one('SELECT total_amount FROM bill_splits WHERE id = $1', [billId]);
  assert.ok(bill, 'the reset deleted a bill somebody rang up');
  assert.equal(Number(bill.total_amount), 180);
  const rows = (await pool.query('SELECT amount FROM bill_split_shares WHERE bill_id = $1', [billId])).rows;
  assert.deepEqual(rows.map((s) => Number(s.amount)), [45, 45, 45]);
});

test('a posted bill whose payer deleted their account keeps its real figures on GET, whatever the budget says', async () => {
  const { host, bea, flockId } = await postedOverShellThenPayerGone();
  const read = async () => {
    const res = await call('GET', `/api/billing/${flockId}`, { token: bea.token });
    assert.equal(res.status, 200, res.text);
    return res.body.bill;
  };
  const expectReal = (bill, when) => {
    assert.equal(bill.hasPayer, false, when);
    assert.equal(bill.totalAmount, 180, `${when}: the total somebody rang up was withheld`);
    assert.equal(bill.totalWithTip, 180, when);
    assert.deepEqual(bill.shares.map((s) => [s.amount, s.outstanding]), [[45, 45], [45, 45], [45, 45]], when);
    assert.equal(bill.estimate, false, `${when}: a posted bill is not an estimate`);
  };
  expectReal(await read(), 'settled');
  assert.equal((await call('POST', `/api/budget/${flockId}/reset`, { token: host.token })).status, 200);
  expectReal(await read(), 'open again after a reset');
});

test('a bill with no budget behind it keeps its figures when its payer deletes their account', async () => {
  const pat = await mkUser('Pat');
  const bea = await mkUser('Bea');
  const cal = await mkUser('Cal');
  const flockId = await mkFlock(bea, [pat, cal], { budget: false, ghost: false });
  const posted = await call('POST', `/api/billing/${flockId}/create`, {
    token: pat.token,
    body: { totalAmount: 100, tipPercent: 20, splitType: 'custom', customShares: [{ userId: pat.id, amount: 40 }, { userId: bea.id, amount: 40 }, { userId: cal.id, amount: 40 }] },
  });
  assert.equal(posted.status, 201, posted.text);
  assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: cal.token })).status, 200);
  await pool.query('DELETE FROM users WHERE id = $1', [pat.id]);
  const res = await call('GET', `/api/billing/${flockId}`, { token: bea.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.bill.totalWithTip, 120);
  assert.deepEqual(res.body.bill.shares.map((s) => [s.name, s.amount, s.settled]), [['Bea', 40, false], ['Cal', 40, true]]);
  assert.equal(res.body.bill.estimate, false);
});

test('a ghost commit cannot land on a posted bill whose payer deleted their account', async () => {
  const { flockId, billId } = await postedOverShellThenPayerGone();
  // Somebody with no row on the bill: they joined after it was posted.
  const dee = await mkUser('Dee');
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [flockId, dee.id]);
  const r = await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: dee.token });
  assert.equal(r.status, 400, r.text);
  assert.equal((await pool.query('SELECT 1 FROM bill_split_shares WHERE bill_id = $1 AND user_id = $2', [billId, dee.id])).rowCount, 0,
    'the budget number was written into a bill somebody rang up');
});

// Applies a migration again, the way a deploy meets rows written before it: its
// schema_migrations row goes and the real runner runs.
async function reapplyMigration(nameRe, what) {
  const file = fs.readdirSync(path.join(__dirname, '..', 'migrations')).find((f) => nameRe.test(f));
  assert.ok(file, `the ${what} migration is missing`);
  await pool.query('DELETE FROM schema_migrations WHERE name = $1', [file]);
  const { migrate } = require('../db/migrate');
  await migrate(pool);
}
const applyHadPayerMigration = () => reapplyMigration(/^\d+_bill_had_payer\.sql$/, 'had_payer');

test('the had_payer backfill marks every bill a payer was stored on, and nothing else, and a second pass moves nothing', async () => {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const cy = await mkUser('Cy');
  const billOf = async (flockId) => (await one('SELECT id FROM bill_splits WHERE flock_id = $1', [flockId])).id;
  const rawBill = async (flockId, { tip = 0, split = 'equal' } = {}) => (await one(
    'INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent) VALUES ($1, 120, $2, NULL, $3) RETURNING id',
    [flockId, split, tip]
  )).id;
  const rawShares = (billId, rows) => Promise.all(rows.map(([u, over = {}]) => pool.query(
    'INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled, paid_amount) VALUES ($1, $2, 40, $3, $4, $5)',
    [billId, u.id, over.committed ?? true, over.settled ?? false, over.paid ?? 0]
  )));

  // Real, and posted through the routes.
  const overShell = (await postedOverShellThenPayerGone()).billId;
  const freshFlock = await mkFlock(ann, [ben, cy], { budget: false, ghost: false });
  const pat = await mkUser('Pat');
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [freshFlock, pat.id]);
  assert.equal((await call('POST', `/api/billing/${freshFlock}/create`, { token: pat.token, body: { totalAmount: 80 } })).status, 201);
  const fresh = await billOf(freshFlock);
  await pool.query('DELETE FROM users WHERE id = $1', [pat.id]);
  const liveFlock = await mkFlock(ann, [ben, cy], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${liveFlock}/create`, { token: ben.token, body: { totalAmount: 60 } })).status, 201);
  const live = await billOf(liveFlock);

  // Payerless rows only POST /create could have written, in the shapes
  // older code left behind.
  const tipped = await rawBill(await mkFlock(ann, [ben, cy]), { tip: 15 });
  await rawShares(tipped, [[ben], [cy]]);
  const custom = await rawBill(await mkFlock(ann, [ben, cy]), { split: 'custom' });
  await rawShares(custom, [[ben], [cy]]);
  const credited = await rawBill(await mkFlock(ann, [ben, cy]));
  await rawShares(credited, [[ben, { paid: 10 }], [cy]]);

  // And what ghost commit writes: a shell, and a shell somebody marked paid
  // before /settle refused a payerless bill. Neither ever had a payer.
  const shell = await rawBill(await mkFlock(ann, [ben, cy]));
  await rawShares(shell, [[ben], [cy]]);
  const settledShell = await rawBill(await mkFlock(ann, [ben, cy]));
  await rawShares(settledShell, [[ben, { settled: true }], [cy]]);

  const ids = { overShell, fresh, live, tipped, custom, credited, shell, settledShell };
  // Back to the state before the column existed, then the deploy.
  await pool.query('UPDATE bill_splits SET had_payer = false WHERE id = ANY($1::int[])', [Object.values(ids)]);
  await applyHadPayerMigration();
  const flags = async () => Object.fromEntries(await Promise.all(Object.entries(ids).map(
    async ([k, id]) => [k, (await one('SELECT had_payer FROM bill_splits WHERE id = $1', [id])).had_payer]
  )));
  assert.deepEqual(await flags(), {
    overShell: true, fresh: true, live: true, tipped: true, custom: true, credited: true,
    shell: false, settledShell: false,
  });

  // The replay migrationBootSafety runs over every file: nothing moves.
  const everyRow = async () => (await pool.query('SELECT id, had_payer, paid_by, updated_at FROM bill_splits ORDER BY id')).rows;
  const before = await everyRow();
  await applyHadPayerMigration();
  assert.deepEqual(await everyRow(), before);
});

// The bill then sends no figure, flag or count to anybody, its own members included, and
// every route that would read one or carry one forward refuses it.

// That handler's own statement, run against a bill somebody posted.
const plantFirstGhostShare = (billId, user, amount) => pool.query(
  `INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled)
   VALUES ($1, $2, $3, true, false)
   ON CONFLICT (bill_id, user_id) DO UPDATE
   SET committed = true`,
  [billId, user.id, amount]
);

// A day inside the window the early ghost commit wrote in.
const LEGACY_DAY = '2026-08-20T20:00:00Z';

// Applies migration 089 the way a deploy meets the rows already written.
const quarantineLegacyBills = () => reapplyMigration(/^\d+_bill_quarantine\.sql$/, 'quarantine');

const readBill = async (flockId, viewer) => {
  const res = await call('GET', `/api/billing/${flockId}`, { token: viewer.token });
  assert.equal(res.status, 200, res.text);
  return res;
};

test('a bill saved again as it stands tells nobody they owe, and a new total tells them the new figure', async () => {
  const [pat, ann, bea] = [await mkUser('Pat'), await mkUser('Ann'), await mkUser('Bea')];
  const flockId = await mkFlock(pat, [ann, bea], { budget: false, ghost: false });
  const save = async (totalAmount) => {
    owed.length = 0;
    const r = await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount } });
    assert.equal(r.status, 201, r.text);
    await new Promise((done) => setTimeout(done, 250));
    return owed.map((p) => `${p.userId === ann.id ? 'Ann' : 'Bea'}: ${p.body}`).sort();
  };
  assert.deepEqual(await save(90), ['Ann: You owe Pat $30.00 for Dinner', 'Bea: You owe Pat $30.00 for Dinner']);
  assert.deepEqual(await save(90), []);
  assert.deepEqual(await save(120), ['Ann: You owe Pat $40.00 for Dinner', 'Bea: You owe Pat $40.00 for Dinner']);
});

// Ann made the plan and answered the budget with 47.13, the only answer in, which the
// early ghost commit copied as it stood.
async function legacyBillWithAnnsAnswer({ eveSettles = false } = {}) {
  const pat = await mkUser('Pat');
  const ann = await mkUser('Ann');
  const bea = await mkUser('Bea');
  const flockId = await mkFlock(ann, [pat, bea]);
  assert.equal((await submit(flockId, ann, 47.13)).status, 200);
  const posted = await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: 90 } });
  assert.equal(posted.status, 201, posted.text);
  const billId = (await one('SELECT id FROM bill_splits WHERE flock_id = $1', [flockId])).id;
  const eve = await mkUser('Eve');
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [flockId, eve.id]);
  await plantFirstGhostShare(billId, eve, 47.13);
  if (eveSettles) {
    await pool.query('UPDATE bill_split_shares SET settled = true, settled_at = NOW() WHERE bill_id = $1 AND user_id = $2', [billId, eve.id]);
  }
  await pool.query('UPDATE bill_splits SET created_at = $2 WHERE id = $1', [billId, LEGACY_DAY]);
  await quarantineLegacyBills();
  return { pat, ann, bea, eve, flockId, billId };
}

const shareRowsOf = async (billId) => (await pool.query(
  'SELECT user_id, amount, paid_amount, committed, settled, settled_at FROM bill_split_shares WHERE bill_id = $1 ORDER BY user_id',
  [billId]
)).rows;

test('a quarantined bill has no settled flag to probe, and no split to probe it with', async () => {
  const { pat, ann, bea, eve, flockId, billId } = await legacyBillWithAnnsAnswer({ eveSettles: true });
  const before = await shareRowsOf(billId);

  // The flag itself: before 089 a row whose figures were hidden still said
  // whether it was settled, to everybody, and the counts said the same.
  for (const viewer of [pat, ann, eve]) {
    const res = await readBill(flockId, viewer);
    const b = res.body.bill;
    const eveRow = b.shares.find((s) => s.userId === eve.id);
    assert.equal(eveRow.settled, null, `${viewer.name} read the settled flag of Eve's row`);
    for (const s of b.shares) {
      assert.deepEqual([s.amount, s.paidAmount, s.outstanding, s.settled, s.committed, s.settledAt],
        [null, null, null, null, null, null], `${viewer.name} read a figure or a flag on ${s.name}'s row`);
    }
    assert.deepEqual([b.settledCount, b.shareCount, b.fullySettled], [null, null, null], `${viewer.name} read the counts`);
    assert.ok(!res.text.includes('47.13'), res.text);
    assert.equal(b.quarantined, true);
  }

  // Every step is a write, and every write is refused before it is made.
  for (const eveShare of [40, 50]) {
    const r = await call('POST', `/api/billing/${flockId}/create`, {
      token: pat.token,
      body: {
        totalAmount: 150,
        splitType: 'custom',
        customShares: [
          { userId: pat.id, amount: 90 - eveShare },
          { userId: ann.id, amount: 30 },
          { userId: bea.id, amount: 30 },
          { userId: eve.id, amount: eveShare },
        ],
      },
    });
    assert.equal(r.status, 409, `a probe at ${eveShare} went through: ${r.text}`);
    assert.equal(r.body.code, 'BILL_QUARANTINED');
    assert.ok(!r.text.includes('47.13') && !/\$/.test(r.body.error), r.text);
  }
  assert.deepEqual(await shareRowsOf(billId), before, 'a refused probe wrote something');
});

test('on a legacy split that banked a payment, neither half of the subtraction is sent', async () => {
  const pat = await mkUser('Pat');
  const ann = await mkUser('Ann');
  const bea = await mkUser('Bea');
  const flockId = await mkFlock(ann, [pat, bea]);
  assert.equal((await submit(flockId, ann, 47.13)).status, 200);
  const billId = (await one(
    `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent, had_payer, created_at, updated_at)
     VALUES ($1, 120, 'equal', $2, 0, true, $3, $3) RETURNING id`,
    [flockId, pat.id, LEGACY_DAY]
  )).id;
  await pool.query(
    `INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled, paid_amount, posted) VALUES
       ($1, $2, 24.29, false, true, 0, true), ($1, $3, 24.29, false, false, 0, true), ($1, $4, 24.29, false, false, 0, true)`,
    [billId, pat.id, ann.id, bea.id]
  );
  await quarantineLegacyBills();

  for (const viewer of [pat, ann, bea]) {
    const res = await readBill(flockId, viewer);
    const b = res.body.bill;
    const seen = b.shares.map((s) => s.amount).filter((a) => typeof a === 'number');
    assert.deepEqual([b.totalAmount, b.totalWithTip, b.tipPercent], [null, null, null], `${viewer.name} got the total`);
    assert.deepEqual(seen, [], `${viewer.name} got the rows to take from it`);
    assert.ok(!res.text.includes('47.13') && !res.text.includes('24.29'), res.text);
  }
});

// Eve's share on the bill below is Ann's only budget answer: a share owner
// reading their own row is reading another person's amount.
test('the member holding a ghost share of somebody else\'s answer does not read it on the bill', async () => {
  const { eve, flockId } = await legacyBillWithAnnsAnswer();
  const own = await readBill(flockId, eve);
  assert.equal(own.body.bill.shares.find((s) => s.userId === eve.id).amount, null, 'Eve read Ann\'s answer as her own share');
  assert.ok(!own.text.includes('47.13'), own.text);
  assert.equal(own.body.bill.quarantined, true);
});

test('nor in a payment link, which carries the caller\'s own share', async () => {
  const { eve, flockId } = await legacyBillWithAnnsAnswer();
  const r = await call('GET', `/api/billing/${flockId}/payment-links`, { token: eve.token });
  assert.ok(!r.text.includes('47.13'), r.text);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'BILL_QUARANTINED');
});

test('nor in their data export, which lists the bill as withheld with no figure or flag, and the payer\'s has no total', async () => {
  const { pat, eve, flockId } = await legacyBillWithAnnsAnswer();
  // The export asks for the account password first.
  const password = 'export-proof-7';
  await pool.query('UPDATE users SET password = $2 WHERE id = ANY($1::int[])',
    [[eve.id, pat.id], await require('bcrypt').hash(password, 4)]);
  const proof = { 'x-export-password': password };
  const exp = await call('GET', '/api/users/export', { token: eve.token, headers: proof });
  assert.equal(exp.status, 200, exp.text.slice(0, 300));
  const mine = exp.body.bill_splits.filter((r) => r.flock_id === flockId);
  assert.equal(mine.length, 1, 'the bill is still listed');
  assert.equal(mine[0].your_share, null, 'Eve\'s export carried Ann\'s answer as her share');
  assert.ok(!exp.text.includes('47.13'), 'the export carried the answer');
  assert.deepEqual(
    [mine[0].withheld, mine[0].your_share, mine[0].committed, mine[0].settled, mine[0].settled_at, mine[0].total_amount],
    [true, null, null, null, null, null]
  );

  // The payer's copy has no total from it either.
  const payerExp = await call('GET', '/api/users/export', { token: pat.token, headers: proof });
  assert.equal(payerExp.status, 200, payerExp.text.slice(0, 300));
  const payerRow = payerExp.body.bill_splits.find((r) => r.flock_id === flockId);
  assert.deepEqual([payerRow.withheld, payerRow.your_share, payerRow.total_amount, payerRow.tip_percent], [true, null, null, null]);
});

test('every write that would carry a quarantined figure forward is refused, names no figure, and moves nothing', async () => {
  const { pat, ann, bea, eve, flockId, billId } = await legacyBillWithAnnsAnswer({ eveSettles: true });
  // The budget settles, so the ghost commit gets as far as the bill.
  for (const [u, amt] of [[pat, 60], [bea, 70], [eve, 80]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await one('SELECT budget_locked FROM flocks WHERE id = $1', [flockId])).budget_locked, true);
  const before = await shareRowsOf(billId);

  const attempts = [
    ['re-post', () => call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: 90 } })],
    ['settle', () => call('POST', `/api/billing/${flockId}/settle`, { token: bea.token })],
    ['unsettle', () => call('POST', `/api/billing/${flockId}/unsettle`, { token: eve.token })],
    ['ghost commit', () => call('POST', `/api/billing/${flockId}/ghost-commit`, { token: ann.token })],
  ];
  for (const [what, go] of attempts) {
    const r = await go();
    assert.equal(r.status, 409, `${what}: ${r.text}`);
    assert.equal(r.body.code, 'BILL_QUARANTINED', what);
    assert.ok(!r.text.includes('47.13') && !/\$/.test(r.body.error), `${what} named a figure: ${r.text}`);
    assert.doesNotMatch(r.body.error, /—/);
  }
  assert.deepEqual(await shareRowsOf(billId), before);
  const bill = await one('SELECT total_amount, paid_by, quarantined FROM bill_splits WHERE id = $1', [billId]);
  assert.deepEqual([Number(bill.total_amount), bill.paid_by, bill.quarantined], [90, pat.id, true]);
});

test('nobody is held to a quarantined bill: a member who owes on it and the payer can leave, and the plan can be deleted', async () => {
  // A bill that can no longer be settled would otherwise keep them for good,
  // and the refusal would be the one place its settled flags still showed.
  const { pat, ann, bea, flockId } = await legacyBillWithAnnsAnswer();
  const bea_ = await call('POST', `/api/flocks/${flockId}/leave`, { token: bea.token });
  assert.equal(bea_.status, 200, `a member who owes on it: ${bea_.text}`);
  const pat_ = await call('POST', `/api/flocks/${flockId}/leave`, { token: pat.token });
  assert.equal(pat_.status, 200, `the payer everybody owes: ${pat_.text}`);
  const del = await call('DELETE', `/api/flocks/${flockId}`, { token: ann.token });
  assert.equal(del.status, 200, `the plan's creator: ${del.text}`);
});

test('a reset takes a quarantined shell whatever its rows hold, so whether it is gone says nothing about them', async () => {
  // A reset keeps a payerless bill with a settled row, as the record of a real payment.
  const replies = [];
  for (const settledRow of [false, true]) {
    const ava = await mkUser('Ava');
    const bea = await mkUser('Bea');
    const cal = await mkUser('Cal');
    const flockId = await mkFlock(ava, [bea, cal]);
    for (const [u, amt] of [[ava, 40], [bea, 50]]) assert.equal((await submit(flockId, u, amt)).status, 200);
    assert.equal((await submit(flockId, cal, 60)).body.budgetLocked, true);
    // The shell the early ghost commit left in the window: nobody ever posted
    // it, every row is a commitment, and with `settledRow` Bea marked hers paid.
    const shellId = (await one(
      `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent, created_at, updated_at)
       VALUES ($1, 120, 'equal', NULL, 0, $2, $2) RETURNING id`,
      [flockId, LEGACY_DAY]
    )).id;
    await pool.query(
      'INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled) VALUES ($1, $2, 40, true, $4), ($1, $3, 40, true, false)',
      [shellId, bea.id, cal.id, settledRow]
    );
    await quarantineLegacyBills();
    const shell = await one('SELECT quarantined, had_payer FROM bill_splits WHERE id = $1', [shellId]);
    assert.deepEqual([shell.quarantined, shell.had_payer], [true, false], 'the shell is quarantined and was never posted');

    const r = await call('POST', `/api/budget/${flockId}/reset`, { token: ava.token });
    assert.equal(r.status, 200, r.text);
    replies.push(r.body);
    assert.equal((await pool.query('SELECT 1 FROM bill_splits WHERE id = $1', [shellId])).rowCount, 0,
      `a reset kept the quarantined shell ${settledRow ? 'over a settled row' : 'of commitments'}`);
    assert.equal((await pool.query('SELECT 1 FROM bill_split_shares WHERE bill_id = $1', [shellId])).rowCount, 0);
    assert.equal((await call('GET', `/api/billing/${flockId}`, { token: ava.token })).status, 404);
  }
  assert.deepEqual(replies[1], replies[0], 'the reset answered differently over a settled row');
});

test('a bill made since the cut-off, or before it in a flock that never had a budget, is an ordinary bill', async () => {
  // Made today in a budget flock.
  const pat = await mkUser('Pat');
  const ann = await mkUser('Ann');
  const today = await mkFlock(ann, [pat]);
  assert.equal((await call('POST', `/api/billing/${today}/create`, { token: pat.token, body: { totalAmount: 60 } })).status, 201);
  // Made on the legacy day in a flock with no budget.
  const plain = await mkFlock(ann, [pat], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${plain}/create`, { token: pat.token, body: { totalAmount: 60 } })).status, 201);
  await pool.query('UPDATE bill_splits SET created_at = $2 WHERE flock_id = $1', [plain, LEGACY_DAY]);
  await quarantineLegacyBills();
  for (const flockId of [today, plain]) {
    const b = (await readBill(flockId, ann)).body.bill;
    assert.notEqual(b.quarantined, true);
    assert.equal(b.totalWithTip, 60);
    assert.deepEqual(b.shares.map((s) => s.amount), [30, 30]);
    assert.deepEqual(b.shares.map((s) => s.settled), [true, false], 'the flags read as they are');
  }
});

test('an estimate shows the number being published now, never a number a shell row stored', async () => {
  // Every row reads the number published now, and no total is sent.
  const a = await mkUser('Ava');
  const b = await mkUser('Bea');
  const c = await mkUser('Cal');
  const d = await mkUser('Dot');
  const flockId = await mkFlock(a, [b, c, d]);
  const shellId = (await one(
    "INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent) VALUES ($1, 180, 'equal', NULL, 0) RETURNING id",
    [flockId]
  )).id;
  await plantFirstGhostShare(shellId, a, 45);

  // Open: no number, so nothing at all.
  let res = await readBill(flockId, b);
  assert.equal(res.body.bill.estimate, true);
  assert.deepEqual([res.body.bill.shares[0].amount, res.body.bill.totalWithTip], [null, null]);

  // Settled at 40: the row reads 40, and no total is sent.
  for (const [u, amt] of [[a, 40], [b, 50], [c, 60]]) assert.equal((await submit(flockId, u, amt)).status, 200);
  assert.equal((await submit(flockId, d, 70)).body.ceiling, 40);
  res = await readBill(flockId, b);
  assert.deepEqual(res.body.bill.shares.map((s) => [s.userId, s.amount, s.outstanding]), [[a.id, 40, 40]]);
  assert.deepEqual([res.body.bill.totalAmount, res.body.bill.totalWithTip], [null, null]);
  assert.ok(!res.text.includes('"amount":45'), res.text);
  // Its own member reads the number published now as well.
  res = await readBill(flockId, a);
  assert.equal(res.body.bill.shares[0].amount, 40);
});

// A payerless bill takes first-bill rules, so a remaining member could post it again
// naming themselves.

// Cal made the plan; Pat paid, Bea paid Pat back, then Pat deleted their account.
async function payerGoneAfterAPayment({ credit = false } = {}) {
  const cal = await mkUser('Cal');
  const pat = await mkUser('Pat');
  const bea = await mkUser('Bea');
  const flockId = await mkFlock(cal, [pat, bea], { budget: false, ghost: false });
  let r = await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: credit ? 60 : 90 } });
  assert.equal(r.status, 201, r.text);
  assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: bea.token })).status, 200);
  if (credit) {
    r = await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: 90 } });
    assert.equal(r.status, 201, r.text);
    const beaRow = r.body.bill.shares.find((s) => s.userId === bea.id);
    assert.deepEqual([beaRow.paidAmount, beaRow.settled], [20, false]);
  }
  await pool.query('DELETE FROM users WHERE id = $1', [pat.id]);
  const billId = (await one('SELECT id FROM bill_splits WHERE flock_id = $1', [flockId])).id;
  return { cal, bea, flockId, billId };
}

test('a bill whose payer deleted their account cannot be handed on once somebody has paid on it', async () => {
  for (const credit of [false, true]) {
    const { cal, bea, flockId, billId } = await payerGoneAfterAPayment({ credit });
    const rows = async () => (await pool.query(
      'SELECT user_id, amount, paid_amount, settled FROM bill_split_shares WHERE bill_id = $1 ORDER BY user_id', [billId]
    )).rows;
    const before = await rows();
    // A remaining member naming themselves, and the plan's creator naming them.
    for (const [who, body] of [[bea, { totalAmount: 90 }], [cal, { totalAmount: 90, paidBy: bea.id }]]) {
      const r = await call('POST', `/api/billing/${flockId}/create`, { token: who.token, body });
      assert.equal(r.status, 409, `${credit ? 'credit' : 'settled'}: ${r.text}`);
      assert.equal(r.body.code, 'PAYMENTS_RECORDED');
      assert.doesNotMatch(r.body.error, /—/);
      // The read says so first, so the app does not offer it.
      const read = await call('GET', `/api/billing/${flockId}`, { token: who.token });
      assert.equal(read.body.bill.lockedByPayments, true);
    }
    const bill = await one('SELECT paid_by, total_amount, had_payer FROM bill_splits WHERE id = $1', [billId]);
    assert.deepEqual([bill.paid_by, Number(bill.total_amount), bill.had_payer], [null, 90, true]);
    assert.deepEqual(await rows(), before, 'a payment already made was wiped or billed again');
  }
});

test('with nothing paid on it, a bill whose payer has gone posts again as a first bill', async () => {
  const cal = await mkUser('Cal');
  const pat = await mkUser('Pat');
  const bea = await mkUser('Bea');
  const flockId = await mkFlock(cal, [pat, bea], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, { token: pat.token, body: { totalAmount: 90 } })).status, 201);
  await pool.query('DELETE FROM users WHERE id = $1', [pat.id]);
  assert.equal((await call('GET', `/api/billing/${flockId}`, { token: bea.token })).body.bill.lockedByPayments, false);
  const r = await call('POST', `/api/billing/${flockId}/create`, { token: bea.token, body: { totalAmount: 60 } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.bill.paidBy.id, bea.id);
  const byUser = Object.fromEntries(r.body.bill.shares.map((s) => [s.userId, [s.amount, s.settled]]));
  assert.deepEqual(byUser, { [cal.id]: [30, false], [bea.id]: [30, true] });
});

test('the quarantine takes every bill from before the cut-off in a flock that could have had a budget, and nothing else, and a second pass moves nothing', async () => {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const billIn = async (flockId, createdAt) => (await one(
    `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent, created_at, updated_at)
     VALUES ($1, 60, 'equal', $2, 0, $3, $3) RETURNING id`,
    [flockId, ann.id, createdAt]
  )).id;
  const budgetFlock = () => mkFlock(ann, [ben]);
  const plainFlock = () => mkFlock(ann, [ben], { budget: false, ghost: false });

  // Before the cut-off, in a budget flock.
  const legacy = await billIn(await budgetFlock(), LEGACY_DAY);
  // One second before it, and at it.
  const lastSecond = await billIn(await budgetFlock(), '2026-08-27T03:59:59Z');
  const atCutoff = await billIn(await budgetFlock(), '2026-08-27T04:00:00Z');
  // Made today.
  const today = await billIn(await budgetFlock(), new Date().toISOString());
  // Before the cut-off, in a flock that never had a budget.
  const noBudget = await billIn(await plainFlock(), LEGACY_DAY);
  // A budget flock whose answers were all deleted since: a reset, an account
  // deletion, or the sweep that ran in 001 until 2026-08-26.
  const sweptFlock = await budgetFlock();
  await pool.query('INSERT INTO budget_submissions (flock_id, user_id, amount, skipped) VALUES ($1, $2, 40, false)', [sweptFlock, ann.id]);
  await pool.query('DELETE FROM budget_submissions WHERE flock_id = $1', [sweptFlock]);
  const swept = await billIn(sweptFlock, LEGACY_DAY);
  // A flock whose flag is NULL, and one whose flag says no but holds an answer.
  const nullFlock = await budgetFlock();
  await pool.query('UPDATE flocks SET budget_enabled = NULL WHERE id = $1', [nullFlock]);
  const nullFlag = await billIn(nullFlock, LEGACY_DAY);
  const oddFlock = await plainFlock();
  await pool.query('INSERT INTO budget_submissions (flock_id, user_id, amount, skipped) VALUES ($1, $2, 40, false)', [oddFlock, ann.id]);
  const answerNoFlag = await billIn(oddFlock, LEGACY_DAY);
  // A bill with no creation time at all.
  const undated = await billIn(await budgetFlock(), LEGACY_DAY);
  await pool.query('UPDATE bill_splits SET created_at = NULL WHERE id = $1', [undated]);

  const ids = { legacy, lastSecond, atCutoff, today, noBudget, swept, nullFlag, answerNoFlag, undated };
  // Back to the state before the column existed, then the deploy.
  await pool.query('UPDATE bill_splits SET quarantined = false WHERE id = ANY($1::int[])', [Object.values(ids)]);
  await quarantineLegacyBills();
  const flags = async () => Object.fromEntries(await Promise.all(Object.entries(ids).map(
    async ([k, id]) => [k, (await one('SELECT quarantined FROM bill_splits WHERE id = $1', [id])).quarantined]
  )));
  assert.deepEqual(await flags(), {
    legacy: true, lastSecond: true, atCutoff: false, today: false, noBudget: false,
    swept: true, nullFlag: true, answerNoFlag: true, undated: true,
  });

  // The replay migrationBootSafety runs over every file: nothing moves.
  const everyRow = async () => (await pool.query('SELECT id, quarantined, created_at FROM bill_splits ORDER BY id')).rows;
  const before = await everyRow();
  await quarantineLegacyBills();
  assert.deepEqual(await everyRow(), before);
});

// A dump taken before 089 names no quarantined column, so its legacy bill lands at the
// default, false.

// Pat posted $90 over Pat, Ann and Bea; Eve's row is the early ghost commit's, Ann's only
// answer as her share.
async function loadDumpFromBefore089(base) {
  const id = (n) => base + n;
  const at = (day) => `'${day}T20:00:00.000Z'`;
  // A time relative to now, written the way the dump writes a timestamptz.
  const soon = (seconds) => `'${new Date(Date.now() + seconds * 1000).toISOString()}'`;
  const members = (flock) => [1, 2, 3, 4].map((u) => `(${id(10 * flock + u)}, ${id(flock)}, ${id(u)}, 'accepted')`).join(',\n  ');
  const client = await pool.connect();
  try {
    for (const sql of [
      'BEGIN;',
      'SET session_replication_role = replica;',
      `INSERT INTO "users" ("id", "email", "password", "name", "email_verified") VALUES
  (${id(1)}, 'pat${base}@restore.test', 'x', 'Pat', true),
  (${id(2)}, 'ann${base}@restore.test', 'x', 'Ann', true),
  (${id(3)}, 'bea${base}@restore.test', 'x', 'Bea', true),
  (${id(4)}, 'eve${base}@restore.test', 'x', 'Eve', true)
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "flocks" ("id", "name", "creator_id", "status", "budget_enabled", "ghost_mode_enabled") VALUES
  (${id(100)}, 'Dinner', ${id(2)}, 'confirmed', true, true),
  (${id(200)}, 'Lunch', ${id(2)}, 'confirmed', false, false),
  (${id(300)}, 'Brunch', ${id(2)}, 'confirmed', true, true)
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "flock_members" ("id", "flock_id", "user_id", "status") VALUES
  ${[100, 200, 300].map(members).join(',\n  ')}
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "budget_submissions" ("id", "flock_id", "user_id", "amount", "skipped") VALUES
  (${id(5000)}, ${id(100)}, ${id(2)}, 47.13, false)
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "bill_splits" ("id", "flock_id", "total_amount", "split_type", "paid_by", "tip_percent", "created_at", "updated_at") VALUES
  (${id(6100)}, ${id(100)}, 90.00, 'equal', ${id(1)}, 0.0, ${at('2026-08-20')}, ${at('2026-08-20')}),
  (${id(6200)}, ${id(200)}, 90.00, 'equal', ${id(1)}, 0.0, ${at('2026-08-20')}, ${at('2026-08-20')}),
  (${id(6300)}, ${id(300)}, 90.00, 'equal', ${id(1)}, 0.0, ${at('2026-09-01')}, ${at('2026-09-01')})
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "bill_split_shares" ("id", "bill_id", "user_id", "amount", "committed", "settled", "settled_at") VALUES
  (${id(7101)}, ${id(6100)}, ${id(1)}, 30.00, false, true, ${at('2026-08-20')}),
  (${id(7102)}, ${id(6100)}, ${id(2)}, 30.00, false, false, NULL),
  (${id(7103)}, ${id(6100)}, ${id(3)}, 30.00, false, false, NULL),
  (${id(7104)}, ${id(6100)}, ${id(4)}, 47.13, true, false, NULL),
  (${id(7201)}, ${id(6200)}, ${id(1)}, 45.00, false, true, ${at('2026-08-20')}),
  (${id(7202)}, ${id(6200)}, ${id(2)}, 45.00, false, false, NULL),
  (${id(7301)}, ${id(6300)}, ${id(1)}, 45.00, false, true, ${at('2026-09-01')}),
  (${id(7302)}, ${id(6300)}, ${id(2)}, 45.00, false, false, NULL)
ON CONFLICT DO NOTHING;`,
      `INSERT INTO "push_outbox" ("id", "user_id", "reason", "title", "body", "data", "attempts", "next_attempt_at", "expires_at", "created_at") VALUES
  (${id(8100)}, ${id(1)}, 'quiet', 'Marked as paid back', 'Eve says they paid you $47.13 for Dinner. Check your payment app.', '{"type": "bill_settled", "flockId": "${id(100)}", "fromUserId": "${id(4)}"}', 0, ${soon(-60)}, ${soon(3600)}, ${soon(-3600)}),
  (${id(8300)}, ${id(1)}, 'quiet', 'Marked as paid back', 'Ann says they paid you $45.00 for Brunch. Check your payment app.', '{"type": "bill_settled", "flockId": "${id(300)}", "fromUserId": "${id(2)}"}', 0, ${soon(-60)}, ${soon(3600)}, ${soon(-3600)})
ON CONFLICT DO NOTHING;`,
      'SET session_replication_role = DEFAULT;',
      'COMMIT;',
    ]) await client.query(sql);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const person = async (n) => {
    const row = await one('SELECT * FROM users WHERE id = $1', [id(n)]);
    return { ...row, token: signUserToken(row) };
  };
  return {
    pat: await person(1), ann: await person(2), bea: await person(3), eve: await person(4),
    flockId: id(100),
    bills: { legacy: id(6100), noBudget: id(6200), afterCutoff: id(6300) },
    queued: { legacy: id(8100), afterCutoff: id(8300) },
  };
}

const quarantineFlags = async (bills) => Object.fromEntries(await Promise.all(Object.entries(bills).map(
  async ([k, billId]) => [k, (await one('SELECT quarantined FROM bill_splits WHERE id = $1', [billId])).quarantined]
)));

test('a bill a dump from before 089 loads without its flag is back in quarantine when the app boots, before anybody reads it', async () => {
  const d = await loadDumpFromBefore089(970000);
  // The state the load leaves: 089 recorded against the empty database, and
  // the bill outside the quarantine.
  assert.equal((await pool.query("SELECT 1 FROM schema_migrations WHERE name LIKE '089\\_%'")).rowCount, 1);
  assert.deepEqual(await quarantineFlags(d.bills), { legacy: false, noBudget: false, afterCutoff: false });

  // The boot: runbook step 6, which is server.js awaiting this before listen().
  const { migrate } = require('../db/migrate');
  await migrate(pool);
  assert.deepEqual(await quarantineFlags(d.bills), { legacy: true, noBudget: false, afterCutoff: false },
    'the boot left the restored bill outside the quarantine, or took in a bill it has no reason to');

  // And nobody reads a figure off it: not the payer, not Bea, and not Eve,
  // whose own share is Ann's answer.
  for (const viewer of [d.pat, d.bea, d.eve]) {
    const res = await readBill(d.flockId, viewer);
    const b = res.body.bill;
    assert.equal(b.quarantined, true, `${viewer.name}: ${res.text}`);
    assert.deepEqual([b.totalAmount, b.totalWithTip, b.settledCount, b.shareCount, b.fullySettled],
      [null, null, null, null, null], `${viewer.name} read a total or a count`);
    for (const s of b.shares) {
      assert.deepEqual([s.amount, s.paidAmount, s.outstanding, s.settled, s.committed],
        [null, null, null, null, null], `${viewer.name} read a figure or a flag on ${s.name}'s row`);
    }
    assert.ok(!res.text.includes('47.13'), `${viewer.name} read Ann's answer: ${res.text}`);
  }
  const link = await call('GET', `/api/billing/${d.flockId}/payment-links`, { token: d.eve.token });
  assert.equal(link.status, 409, link.text);
  assert.ok(!link.text.includes('47.13'), link.text);
});

test('verify-backup fails a restored database with a bill out of quarantine, and passes it once the boot it runs has put the bill back', async () => {
  const verify = require('../scripts/verify-backup');
  const quietly = async (fn) => {
    const log = console.log;
    console.log = () => {};
    try { return await fn(); } finally { console.log = log; }
  };
  const [name, sql] = verify.INVARIANTS.find(([n]) => /is in quarantine/.test(n)) || [];
  assert.ok(sql, 'verify-backup has no quarantine invariant');
  const d = await loadDumpFromBefore089(980000);
  const client = await pool.connect();
  try {
    const out = async () => Number((await client.query(sql)).rows[0].n);
    // Read the way scripts/verify-backup.js reads a restore it has not booted.
    assert.equal(await out(), 1, `${name}: the restored bill is not counted`);
    assert.equal(await quietly(() => verify.checkInvariants(client)), false,
      'a restored database with a bill out of quarantine passed the invariants');
    // Its own step 3: the app's first boot on the restore, then the checks.
    assert.equal(await quietly(() => verify.bootRestored(pool, client)), true);
    assert.equal(await out(), 0);
    assert.equal(await quietly(() => verify.checkInvariants(client)), true);
    assert.deepEqual(await quarantineFlags(d.bills), { legacy: true, noBudget: false, afterCutoff: false });
  } finally {
    client.release();
  }
});

const outboxRows = async (ids) => (await pool.query(
  'SELECT id FROM push_outbox WHERE id = ANY($1::bigint[]) ORDER BY id', [ids]
)).rows.map((r) => Number(r.id));

test('a push queued with a legacy bill\'s figure is never sent once the bill is quarantined, and none is sent fresh', async () => {
  const firebaseService = require('../services/firebaseService');
  const pushHelper = require('../services/pushHelper');
  const { pat, eve, flockId } = await legacyBillWithAnnsAnswer();
  // An ordinary bill beside it, so the same sweep shows it still delivers.
  const cal = await mkUser('Cal');
  const dee = await mkUser('Dee');
  const plainFlock = await mkFlock(cal, [dee]);
  assert.equal((await call('POST', `/api/billing/${plainFlock}/create`, { token: cal.token, body: { totalAmount: 60 } })).status, 201);
  // One device each, with no time zone on record, so nothing waits for morning.
  for (const u of [pat, cal]) {
    await pool.query('INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)', [u.id, `fcm-bbi-${u.id}-${'x'.repeat(40)}`]);
  }
  const queue = async (userId, body, data) => (await one(
    `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at)
     VALUES ($1, 'retry', 'Marked as paid back', $2, $3::jsonb, NOW() - INTERVAL '1 second', NOW() + INTERVAL '1 hour')
     RETURNING id`,
    [userId, body, JSON.stringify(data)]
  )).id;
  const legacyRow = Number(await queue(pat.id, 'Eve says they paid you $47.13 for Dinner. Check your payment app.',
    { type: 'bill_settled', flockId: String(flockId), fromUserId: String(eve.id) }));
  const plainRow = Number(await queue(cal.id, 'Dee says they paid you $30.00 for Dinner. Check your payment app.',
    { type: 'bill_settled', flockId: String(plainFlock), fromUserId: String(dee.id) }));

  const sent = [];
  pushHelper._resetDebounce();
  firebaseService.__setSenderForTests((message) => { sent.push(message); return 'ok'; });
  try {
    await pushHelper.sweepPushOutbox();
    const told = sent.map((m) => m.notification.body);
    assert.ok(!JSON.stringify(sent).includes('47.13'), `the sweep sent the legacy bill's figure: ${JSON.stringify(told)}`);
    assert.deepEqual(told, ['Dee says they paid you $30.00 for Dinner. Check your payment app.'],
      'the ordinary bill\'s push did not go out, so the sweep proves nothing');
    assert.deepEqual(await outboxRows([legacyRow, plainRow]), [], 'the refused row was kept to be tried again');

    // Fresh, both kinds: refused the same way before anything is sent.
    for (const type of ['bill_created', 'bill_settled']) {
      const r = await pushHelper.pushIfOffline(io, pat.id, 'Bill', 'You owe Pat $47.13 for Dinner',
        { type, flockId: String(flockId), fromUserId: String(eve.id) });
      assert.deepEqual([r.skipped, r.reason], [true, 'not-visible'], `${type}: ${JSON.stringify(r)}`);
    }
    // And a bill push that names no plan cannot be checked, so it is not sent.
    const unnamed = await pushHelper.pushIfOffline(io, pat.id, 'Bill', 'You owe Pat $47.13',
      { type: 'bill_settled', fromUserId: String(eve.id) });
    assert.equal(unnamed.skipped, true);
    assert.equal(sent.length, 1);
  } finally {
    firebaseService.__setSenderForTests(null);
    pushHelper._resetDebounce();
  }
});

test('a push a restore brings back for a quarantined bill is deleted by the boot, before the sweep can send it', async () => {
  const d = await loadDumpFromBefore089(990000);
  const queued = Object.values(d.queued);
  assert.deepEqual(await outboxRows(queued), queued.sort((a, b) => a - b), 'the load brought both pushes in');

  const { migrate } = require('../db/migrate');
  await migrate(pool); // the boot: 089's quarantine again, then the purge
  assert.deepEqual(await quarantineFlags(d.bills), { legacy: true, noBudget: false, afterCutoff: false });
  assert.deepEqual(await outboxRows(queued), [d.queued.afterCutoff],
    'the boot left the legacy bill\'s figure waiting to be sent, or took a push it had no reason to');
  const verify = require('../scripts/verify-backup');
  const [, sql] = verify.INVARIANTS.find(([n]) => /queued push/.test(n)) || [];
  assert.ok(sql, 'verify-backup has no invariant for queued pushes');
  assert.equal(Number((await one(sql)).n), 0);
});

const ACCOUNT_PASSWORD = 'delete-proof-9';
// DELETE /api/users/me asks for the account password first.
async function withPassword(user) {
  await pool.query('UPDATE users SET password = $2 WHERE id = $1', [user.id, await require('bcrypt').hash(ACCOUNT_PASSWORD, 4)]);
  return user;
}
const deleteAccount = (user) => call('DELETE', '/api/users/me', { token: user.token, body: { password: ACCOUNT_PASSWORD } });
const planExists = async (flockId) => (await pool.query('SELECT 1 FROM flocks WHERE id = $1', [flockId])).rowCount === 1;

test('a creator who deletes their account while others still owe hands the plan to the payer, and the bill survives', async () => {
  // Carol creates the plan, Alice pays, Bob and Dave settle, Carol and Eve still owe.
  const carol = await withPassword(await mkUser('Carol'));
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const dave = await mkUser('Dave');
  const eve = await mkUser('Eve');
  const flockId = await mkFlock(carol, [alice, bob, dave, eve], { budget: false, ghost: false });
  const posted = await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: 250, tipPercent: 0, splitType: 'equal', paidBy: alice.id },
  });
  assert.equal(posted.status, 201, posted.text);
  for (const u of [bob, dave]) {
    assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: u.token })).status, 200);
  }
  // The plan's own delete door refuses her while money is owed on it.
  assert.equal((await call('DELETE', `/api/flocks/${flockId}`, { token: carol.token })).status, 409);

  emits.length = 0;
  const gone = await deleteAccount(carol);
  assert.equal(gone.status, 200, gone.text);
  assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [carol.id])).rowCount, 0, 'the account is gone');

  const plan = await one('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
  assert.ok(plan, 'the plan and the bill in it were cascaded away');
  assert.equal(plan.creator_id, alice.id, 'the plan went to the person who is owed');
  const read = await call('GET', `/api/billing/${flockId}`, { token: eve.token });
  assert.equal(read.status, 200, read.text);
  assert.deepEqual(
    read.body.bill.shares.map((s) => [s.name, s.settled]).sort(),
    [['Alice', true], ['Bob', true], ['Dave', true], ['Eve', false]],
    'every share but the deleted account\'s own is still on the bill, paid or not'
  );
  assert.equal(read.body.bill.hasPayer, true);
  assert.ok(!emits.some((e) => e.event === 'flock_deleted' && e.payload.flockId === flockId),
    'nobody is told a plan that survived is off');
  // Everybody still in it is told who hosts it now, Alice included, so her
  // open app gains the host controls and nobody's keeps the deleted account.
  const hostNotices = emits.filter((e) => e.event === 'flock_updated' && e.payload.flockId === flockId);
  assert.deepEqual(hostNotices.map((e) => e.room).sort(), [alice, bob, dave, eve].map((u) => `user:${u.id}`).sort());
  for (const e of hostNotices) assert.deepEqual(e.payload, { flockId, creator_id: alice.id, creator_name: 'Alice' });
});

test('a banned payer is passed over for a member who can still sign in, and the debt to them survives', async () => {
  // The money it is owed is on the bill whoever hosts, so the plan goes to the first
  // member who can.
  const carol = await withPassword(await mkUser('Carol'));
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const eve = await mkUser('Eve');
  const flockId = await mkFlock(carol, [alice, bob, eve], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: 120, tipPercent: 0, splitType: 'equal', paidBy: alice.id },
  })).status, 201);
  await pool.query('UPDATE users SET is_banned = true, banned_at = NOW() WHERE id = $1', [alice.id]);

  emits.length = 0;
  const gone = await deleteAccount(carol);
  assert.equal(gone.status, 200, gone.text);

  const plan = await one('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
  assert.ok(plan, 'the plan was cascaded away');
  assert.equal(plan.creator_id, bob.id, 'the longest-standing member who is not banned hosts it');
  const bill = await one('SELECT paid_by FROM bill_splits WHERE flock_id = $1', [flockId]);
  assert.equal(bill.paid_by, alice.id, 'the bill still says who is owed');
  const owed = await one(
    `SELECT COUNT(*)::int AS n FROM bill_split_shares bss JOIN bill_splits bs ON bs.id = bss.bill_id
      WHERE bs.flock_id = $1 AND bss.settled IS NOT TRUE AND bss.user_id <> bs.paid_by`,
    [flockId]
  );
  assert.equal(owed.n, 2, "Bob's and Eve's debts to Alice are both still on it");
});

test('a plan whose members are all banned still goes to the payer rather than being lost', async () => {
  // Banned comes last, not never: a banned host keeps the record of what is
  // owed, and a deleted plan does not.
  const carol = await withPassword(await mkUser('Carol'));
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const flockId = await mkFlock(carol, [bob, alice], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: 90, tipPercent: 0, splitType: 'equal', paidBy: alice.id },
  })).status, 201);
  await pool.query('UPDATE users SET is_banned = true, banned_at = NOW() WHERE id = ANY($1::int[])', [[alice.id, bob.id]]);

  const gone = await deleteAccount(carol);
  assert.equal(gone.status, 200, gone.text);
  const plan = await one('SELECT creator_id FROM flocks WHERE id = $1', [flockId]);
  assert.ok(plan, 'the plan was cascaded away');
  assert.equal(plan.creator_id, alice.id, 'among members who are all banned, the payer is still first');
});

test('a plan where nobody else is owed still goes with its creator, and its members are told', async () => {
  const carol = await withPassword(await mkUser('Carol'));
  const alice = await mkUser('Alice');
  const eve = await mkUser('Eve');
  const opts = { budget: false, ghost: false };

  // Carol paid and Eve owes her: once Carol is gone there is nobody to owe.
  const carolPaid = await mkFlock(carol, [alice, eve], opts);
  assert.equal((await call('POST', `/api/billing/${carolPaid}/create`, {
    token: carol.token, body: { totalAmount: 90, tipPercent: 0, splitType: 'equal', paidBy: carol.id },
  })).status, 201);
  // Alice paid and only Carol still owes her: Carol's share goes with her.
  const onlyCarolOwes = await mkFlock(carol, [alice, eve], opts);
  assert.equal((await call('POST', `/api/billing/${onlyCarolOwes}/create`, {
    token: alice.token, body: { totalAmount: 90, tipPercent: 0, splitType: 'equal', paidBy: alice.id },
  })).status, 201);
  assert.equal((await call('POST', `/api/billing/${onlyCarolOwes}/settle`, { token: eve.token })).status, 200);
  // No bill at all.
  const noBill = await mkFlock(carol, [alice], opts);

  emits.length = 0;
  const gone = await deleteAccount(carol);
  assert.equal(gone.status, 200, gone.text);
  for (const [label, id] of [['carol paid', carolPaid], ['only carol owes', onlyCarolOwes], ['no bill', noBill]]) {
    assert.equal(await planExists(id), false, `${label}: the plan survived with nobody owed on it`);
    assert.ok(emits.some((e) => e.event === 'flock_deleted' && e.payload.flockId === id), `${label}: its members were not told`);
  }
});

// settleIfComplete reads the minimum, then the answers, then the population, one
// statement each.

// Three members and a guest holding the link.
async function planWithGuest() {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const cal = await mkUser('Cal');
  const flockId = await mkFlock(ann, [ben, cal]);
  const link = await mkLink(flockId, ann);
  const gus = await mkGuest(flockId, 'Gus');
  return { ann, ben, cal, flockId, link, gus };
}
const guestSays = (ctx, status) => call('POST', `/api/guest/${ctx.link}/rsvp`, {
  body: { guestToken: ctx.gus.guest_token, name: 'Gus', status },
});
const guestAnswers = (ctx, amount) => call('POST', `/api/guest/${ctx.link}/budget`, {
  body: { guestToken: ctx.gus.guest_token, amount },
});

// The settle's second read: who has answered, over the answers present.
const SETTLE_COUNTS = /COUNT\(\*\) FILTER \(WHERE skipped = false AND bm\.id IS NOT NULL\) AS non_skip_count/;

// Stop the first checked-out connection that sends a statement `match` picks out, just
// before it is sent, until release().
function holdStatement(match) {
  const realConnect = pool.connect;
  let open;
  const gate = new Promise((r) => { open = r; });
  const hold = { held: false, release: () => open() };
  pool.connect = function connectHeld(...args) {
    if (typeof args[0] === 'function') return realConnect.apply(pool, args);
    return realConnect.apply(pool, args).then((client) => {
      const hadOwnQuery = Object.prototype.hasOwnProperty.call(client, 'query');
      const realQuery = client.query;
      client.query = function queryHeld(text, ...rest) {
        const sql = typeof text === 'string' ? text : (text && text.text) || '';
        if (!hold.held && match.test(sql.replace(/\s+/g, ' '))) {
          hold.held = true;
          return gate.then(() => realQuery.call(client, text, ...rest));
        }
        return realQuery.call(client, text, ...rest);
      };
      const realRelease = client.release;
      client.release = function releaseHeld(...a) {
        if (hadOwnQuery) client.query = realQuery; else delete client.query;
        client.release = realRelease;
        return realRelease.apply(client, a);
      };
      return client;
    });
  };
  hold.restore = () => { pool.connect = realConnect; open(); };
  return hold;
}

async function lockWaiters() {
  const { rows } = await pool.query(
    `SELECT pid, query FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`
  );
  return rows;
}

async function waitForWaiter(label, match) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const found = (await lockWaiters()).find((w) => match.test(w.query));
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`${label} never waited on a lock`);
    await sleep(20);
  }
}

// Whether `pending` went straight through or is waiting on a lock `match`
// picks out.
async function finishedOrQueued(pending, match) {
  let done = false;
  pending.then(() => { done = true; }, () => { done = true; });
  const deadline = Date.now() + 10000;
  for (;;) {
    if (done) return 'finished';
    if ((await lockWaiters()).some((w) => match.test(w.query))) return 'queued';
    if (Date.now() > deadline) throw new Error('neither finished nor waited on a lock');
    await sleep(20);
  }
}

// A connection of the test's own inside a transaction, ended exactly once.
async function holder() {
  const client = await pool.connect();
  await client.query('BEGIN');
  let ended = false;
  const end = async (how = 'ROLLBACK') => {
    if (ended) return;
    ended = true;
    await client.query(how).catch(() => {});
    client.release();
  };
  return { client, end };
}

const settledAs = (reply) => [reply.body.budgetLocked, reply.body.submissionCount, reply.body.totalMembers, reply.body.ceiling];

test('a guest coming back in while the last member\'s answer settles is not counted as answering and left out of the number', async () => {
  // Gus answered $10 and said out.
  const ctx = await planWithGuest();
  assert.equal((await guestAnswers(ctx, 10)).status, 200);
  assert.equal((await guestSays(ctx, 'out')).status, 200);
  for (const u of [ctx.ann, ctx.ben]) assert.equal((await submit(ctx.flockId, u, 100)).status, 200);

  const hold = holdStatement(SETTLE_COUNTS);
  let settle;
  let back;
  let how;
  try {
    const settling = submit(ctx.flockId, ctx.cal, 100);
    await until(() => hold.held);
    assert.ok(hold.held, 'Cal\'s answer never reached the settle');
    const returning = guestSays(ctx, 'in');
    how = await finishedOrQueued(returning, /FOR KEY SHARE/);
    hold.release();
    [settle, back] = await Promise.all([settling, returning]);
  } finally {
    hold.restore();
  }
  assert.equal(settle.status, 200, settle.text);
  assert.equal(back.status, 200, back.text);
  assert.deepEqual(settledAs(settle), [true, 3, 3, 100],
    'the settle has to read one roster: here the one before Gus came back, three answers over three people');
  assert.equal(how, 'queued', 'Gus\'s change waited for the settle holding the plan\'s row');
  const f = await one('SELECT budget_locked, budget_ceiling FROM flocks WHERE id = $1', [ctx.flockId]);
  assert.deepEqual([f.budget_locked, Number(f.budget_ceiling)], [true, 100]);
  assert.equal((await one('SELECT status FROM guest_rsvps WHERE id = $1', [ctx.gus.id])).status, 'in',
    'and he is in, after it');
});

test('a guest going out while the last member\'s answer settles is not left out of the count and kept in the number', async () => {
  // Gus is in with $10 and has answered; Cal's $100 is the fourth answer of four.
  const ctx = await planWithGuest();
  assert.equal((await guestAnswers(ctx, 10)).status, 200);
  for (const u of [ctx.ann, ctx.ben]) assert.equal((await submit(ctx.flockId, u, 100)).status, 200);

  const hold = holdStatement(SETTLE_COUNTS);
  let settle;
  let gone;
  try {
    const settling = submit(ctx.flockId, ctx.cal, 100);
    await until(() => hold.held);
    assert.ok(hold.held, 'Cal\'s answer never reached the settle');
    const leaving = guestSays(ctx, 'out');
    // It waits either way: before its write under the fix, or after it, in
    // the settle it runs once an in guest says out.
    await finishedOrQueued(leaving, /FROM flocks WHERE id = \$1 FOR (KEY SHARE|UPDATE)/);
    hold.release();
    [settle, gone] = await Promise.all([settling, leaving]);
  } finally {
    hold.restore();
  }
  assert.equal(settle.status, 200, settle.text);
  assert.equal(gone.status, 200, gone.text);
  assert.deepEqual(settledAs(settle), [true, 4, 4, 10],
    'the settle has to read one roster: here the one with Gus still in, four answers over four people');
  assert.equal((await one('SELECT status FROM guest_rsvps WHERE id = $1', [ctx.gus.id])).status, 'out');
  const f = await one('SELECT budget_locked, budget_ceiling FROM flocks WHERE id = $1', [ctx.flockId]);
  assert.deepEqual([f.budget_locked, Number(f.budget_ceiling)], [true, 10], 'published once, and not again when he left');
});

test('a settle arriving while a guest\'s change holds the plan\'s row waits for it, and counts him', async () => {
  // Cal's answer arrives and has to wait for the change to commit, so the settle reads
  // Gus back in, $10 and all.
  const ctx = await planWithGuest();
  assert.equal((await guestAnswers(ctx, 10)).status, 200);
  assert.equal((await guestSays(ctx, 'out')).status, 200);
  for (const u of [ctx.ann, ctx.ben]) assert.equal((await submit(ctx.flockId, u, 100)).status, 200);

  const hold = await holder();
  let returning;
  let settling;
  let how;
  try {
    await hold.client.query('SELECT id FROM guest_rsvps WHERE id = $1 FOR UPDATE', [ctx.gus.id]);
    returning = guestSays(ctx, 'in');
    await waitForWaiter('Gus\'s change', /guest_rsvps/);
    settling = submit(ctx.flockId, ctx.cal, 100);
    how = await finishedOrQueued(settling, /FROM flocks WHERE id = \$1 FOR UPDATE/);
  } finally {
    await hold.end();
  }
  const [back, settle] = await Promise.all([returning, settling]);
  assert.equal(back.status, 200, back.text);
  assert.equal(settle.status, 200, settle.text);
  assert.equal(how, 'queued', 'the settle waited for the change that held the plan\'s row');
  assert.deepEqual(settledAs(settle), [true, 4, 4, 10], 'and read Gus back in, with his $10 in the number');
});

test('a change is announced against the answer it replaced, read under the lock, not the one read before it', async () => {
  // Another of his requests saying out is part way through (the test's own uncommitted
  // write).
  const ctx = await planWithGuest();
  const hold = await holder();
  let returning;
  try {
    await hold.client.query("UPDATE guest_rsvps SET status = 'out' WHERE id = $1", [ctx.gus.id]);
    emits.length = 0;
    returning = guestSays(ctx, 'in');
    await waitForWaiter('Gus\'s change', /guest_rsvps/);
    await hold.end('COMMIT');
  } finally {
    await hold.end();
  }
  const back = await returning;
  assert.equal(back.status, 200, back.text);
  assert.equal((await one('SELECT status FROM guest_rsvps WHERE id = $1', [ctx.gus.id])).status, 'in');
  const told = emits.filter((e) => e.event === 'guest_rsvp' && e.room === `user:${ctx.ann.id}`);
  assert.equal(told.length, 1, 'the members were never told Gus is back in');
  assert.equal(told[0].payload.status, 'in');
});

// The caller's row for one flock off the real GET /api/flocks.
async function listRow(user, flockId) {
  const r = await call('GET', '/api/flocks', { token: user.token });
  assert.equal(r.status, 200, r.text);
  return r.body.flocks.find((f) => f.id === flockId);
}
const asks = (row) => ({ budget: row.i_budget_open, owe: row.i_owe });

test('the home list flags your own unanswered budget and your own unpaid share, and moves when you act', async () => {
  const ava = await mkUser('Ava');
  const ben = await mkUser('Ben');
  const cam = await mkUser('Cam');
  const flockId = await mkFlock(ava, [ben, cam], { status: 'confirmed' });

  assert.deepEqual(asks(await listRow(ben, flockId)), { budget: true, owe: false });
  assert.equal((await submit(flockId, ben, 40)).status, 200);
  assert.deepEqual(asks(await listRow(ben, flockId)), { budget: false, owe: false }, 'an answer clears it');
  assert.equal((await submit(flockId, cam, 'skip')).status, 200);
  assert.equal((await listRow(cam, flockId)).i_budget_open, false, 'a skip is an answer too');
  assert.equal((await listRow(ava, flockId)).i_budget_open, true, 'somebody else answering is not your answer');

  const posted = await call('POST', `/api/billing/${flockId}/create`, { token: ava.token, body: { totalAmount: 90 } });
  assert.equal(posted.status, 201, posted.text);
  assert.equal((await listRow(ben, flockId)).i_owe, true);
  assert.equal((await listRow(ava, flockId)).i_owe, false, 'the payer owes nobody');

  assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: ben.token })).status, 200);
  assert.equal((await listRow(ben, flockId)).i_owe, false, 'settling clears it');
  assert.equal((await listRow(cam, flockId)).i_owe, true, 'and only for the person who settled');
  assert.equal((await call('POST', `/api/billing/${flockId}/unsettle`, { token: ben.token })).status, 200);
  assert.equal((await listRow(ben, flockId)).i_owe, true, 'taking a payment back puts it back');

  // Two booleans about the caller, and no figure of anybody's anywhere near.
  const row = await listRow(ben, flockId);
  assert.equal(typeof row.i_budget_open, 'boolean');
  assert.equal(typeof row.i_owe, 'boolean');
  const text = JSON.stringify(row);
  assert.ok(!text.includes('"40') && !text.includes('"30'), `an amount rode on the list row: ${text.slice(0, 300)}`);
});

test('a settled budget, a closed plan, a payerless shell and a quarantined bill ask nothing', async () => {
  const ava = await mkUser('Ava');
  const ben = await mkUser('Ben');
  const cam = await mkUser('Cam');

  // Settled: the creator locked it, so an answer would be refused.
  const locked = await mkFlock(ava, [ben, cam]);
  await pool.query('UPDATE flocks SET budget_locked = true WHERE id = $1', [locked]);
  assert.equal((await listRow(ben, locked)).i_budget_open, false);

  // Over: POST /submit answers 409 FLOCK_CLOSED on a completed or cancelled plan.
  for (const status of ['completed', 'cancelled']) {
    const closed = await mkFlock(ava, [ben], { status });
    assert.equal((await listRow(ben, closed)).i_budget_open, false, status);
  }

  // No budget on the plan at all.
  const noBudget = await mkFlock(ava, [ben], { budget: false });
  assert.equal((await listRow(ben, noBudget)).i_budget_open, false);

  // A payerless shell: nobody paid, so there is nobody to owe.
  const shell = await mkFlock(ava, [ben]);
  const shellBill = await one(
    'INSERT INTO bill_splits (flock_id, total_amount, paid_by) VALUES ($1, 60, NULL) RETURNING id', [shell]
  );
  await pool.query('INSERT INTO bill_split_shares (bill_id, user_id, amount) VALUES ($1, $2, 30)', [shellBill.id, ben.id]);
  assert.equal((await listRow(ben, shell)).i_owe, false);

  // Quarantined: its settled flags are withheld from everybody, and this is one.
  const q = await mkFlock(ava, [ben]);
  const qBill = await one(
    'INSERT INTO bill_splits (flock_id, total_amount, paid_by, quarantined) VALUES ($1, 60, $2, true) RETURNING id',
    [q, ava.id]
  );
  await pool.query('INSERT INTO bill_split_shares (bill_id, user_id, amount) VALUES ($1, $2, 30)', [qBill.id, ben.id]);
  assert.equal((await listRow(ben, q)).i_owe, false);
  const settle = await call('POST', `/api/billing/${q}/settle`, { token: ben.token });
  assert.equal(settle.status, 409, 'and the route agrees there is nothing to settle');
});

test('an invite card carries neither flag', async () => {
  const ava = await mkUser('Ava');
  const dee = await mkUser('Dee');
  const flockId = await mkFlock(ava, []);
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'invited')", [flockId, dee.id]);
  const card = await listRow(dee, flockId);
  assert.equal(card.invitePreview, true);
  assert.equal(card.i_budget_open, undefined);
  assert.equal(card.i_owe, undefined);
});

// Push switched on by replacing the provider (services/pushHelper.js holds
// firebaseService as a module object), never by reaching one.
async function withPushCapture(fn) {
  const firebaseService = require('../services/firebaseService');
  const realEnabled = firebaseService.isEnabled;
  const realSend = firebaseService.sendPushToUser;
  const sends = [];
  firebaseService.isEnabled = () => true;
  firebaseService.sendPushToUser = async (userId, title, body, data) => {
    sends.push({ userId: Number(userId), title, body, data });
    return { sent: 1, failed: 0 };
  };
  try {
    return await fn(sends);
  } finally {
    firebaseService.isEnabled = realEnabled;
    firebaseService.sendPushToUser = realSend;
  }
}
const remind = (flockId, user) => call('POST', `/api/billing/${flockId}/remind`, { token: user.token });
const remindersTo = (flockId) => emits
  .filter((e) => e.event === 'bill_reminder' && e.payload.flockId === flockId)
  .map((e) => e.room)
  .sort();

test('the payer reminds everyone who still owes, with no amount, and nobody else can', async () => {
  await withPushCapture(async (sends) => {
    const ava = await mkUser('Ava');
    const ben = await mkUser('Ben');
    const cam = await mkUser('Cam');
    const dee = await mkUser('Dee');
    const stranger = await mkUser('Stranger');
    const flockId = await mkFlock(ava, [ben, cam, dee]);
    assert.equal((await call('POST', `/api/billing/${flockId}/create`, { token: ava.token, body: { totalAmount: 120 } })).status, 201);
    assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: ben.token })).status, 200);

    assert.equal((await remind(flockId, cam)).status, 403, 'somebody who owes cannot send a reminder in the payer\'s name');
    assert.equal((await remind(flockId, stranger)).status, 403);
    assert.deepEqual(remindersTo(flockId), []);

    const r = await remind(flockId, ava);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { reminded: 2 }, 'Cam and Dee; Ben has paid and Ava is the payer');
    assert.deepEqual(remindersTo(flockId), [`user:${cam.id}`, `user:${dee.id}`].sort());
    const toast = emits.find((e) => e.event === 'bill_reminder' && e.payload.flockId === flockId).payload;
    assert.deepEqual(toast, { flockId, flockName: 'Dinner', fromName: 'Ava' });

    const pushed = [];
    await until(() => {
      pushed.splice(0, pushed.length, ...sends.filter((s) => s.data.type === 'bill_reminder' && s.data.flockId === String(flockId)));
      return pushed.length >= 2;
    });
    assert.deepEqual(pushed.map((s) => s.userId).sort((a, b) => a - b), [cam.id, dee.id].sort((a, b) => a - b));
    for (const p of pushed) {
      assert.equal(p.title, 'Bill reminder');
      assert.equal(p.body, 'Ava is waiting on your share for Dinner');
      assert.equal(p.data.flockId, String(flockId));
      assert.equal(p.data.fromUserId, String(ava.id), 'the payer is named, so the block gate applies');
      assert.ok(!/\$|\d+\.\d\d/.test(p.title + p.body), `an amount reached a lock screen: ${p.body}`);
    }
  });
});

test('one reminder per plan an hour, and one refused or failed does not use the hour', async () => {
  await withPushCapture(async (sends) => {
    const ava = await mkUser('Ava');
    const ben = await mkUser('Ben');
    const flockId = await mkFlock(ava, [ben]);
    assert.equal((await call('POST', `/api/billing/${flockId}/create`, { token: ava.token, body: { totalAmount: 50 } })).status, 201);

    // Refused by the payer check: the window is untouched.
    assert.equal((await remind(flockId, ben)).status, 403);
    const key = `bill_remind:${flockId}`;
    const claimed = async () => (await pool.query('SELECT 1 FROM push_debounce WHERE debounce_key = $1', [key])).rowCount;
    assert.equal(await claimed(), 0);

    const realQuery = pool.query;
    let failed = 0;
    pool.query = function query(q, ...rest) {
      if (!/blocker_id AS id FROM user_blocks/.test(q?.text || q)) return realQuery.call(this, q, ...rest);
      failed += 1;
      return Promise.reject(new Error('the database did not answer'));
    };
    const broken = await remind(flockId, ava).finally(() => { pool.query = realQuery; });
    assert.ok(failed > 0, 'the read that fails is one this route makes');
    assert.equal(broken.status, 500, broken.text);
    assert.equal(await claimed(), 0);

    assert.equal((await remind(flockId, ava)).status, 200);
    const again = await remind(flockId, ava);
    assert.equal(again.status, 429, again.text);
    assert.match(again.body.error, /last hour/);
    const mine = () => sends.filter((s) => s.data.type === 'bill_reminder' && s.data.flockId === String(flockId));
    await until(() => mine().length > 0);
    await sleep(50);
    assert.equal(mine().length, 1, 'the second tap sent nothing');

    // An hour on, it can go again. Waited for, because the push goes out
    // after the answer and must land inside this test's capture.
    await pool.query("UPDATE push_debounce SET sent_at = NOW() - INTERVAL '61 minutes' WHERE debounce_key = $1", [key]);
    assert.equal((await remind(flockId, ava)).status, 200);
    await until(() => mine().length >= 2);
    assert.equal(mine().length, 2);
  });
});

test('a blocked pair gets neither the toast nor the push, and the count does not give the block away', async () => {
  await withPushCapture(async (sends) => {
    const ava = await mkUser('Ava');
    const ben = await mkUser('Ben');
    const cam = await mkUser('Cam');
    const flockId = await mkFlock(ava, [ben, cam]);
    assert.equal((await call('POST', `/api/billing/${flockId}/create`, { token: ava.token, body: { totalAmount: 90 } })).status, 201);
    await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [cam.id, ava.id]);

    const r = await remind(flockId, ava);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.reminded, 2, 'the same number the tally shows, block or not');
    assert.deepEqual(remindersTo(flockId), [`user:${ben.id}`]);
    const mine = () => sends.filter((s) => s.data.type === 'bill_reminder' && s.data.flockId === String(flockId));
    await until(() => mine().some((s) => s.userId === ben.id));
    await sleep(100);
    assert.deepEqual(mine().map((s) => s.userId), [ben.id]);
  });
});

test('a reminder to one person says who, and stays a count when the bill hides their share', async () => {
  await withPushCapture(async (sends) => {
    const ava = await mkUser('Ava');
    const ben = await mkUser('Ben');
    const open = await mkFlock(ava, [ben]);
    assert.equal((await call('POST', `/api/billing/${open}/create`, { token: ava.token, body: { totalAmount: 50 } })).status, 201);
    const r = await remind(open, ava);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { reminded: 1, remindedId: ben.id });
    // The bill's own push names the same plan, so these look at reminders alone.
    const reminders = (flockId) => sends.filter((s) => s.data.type === 'bill_reminder' && s.data.flockId === String(flockId));
    await until(() => reminders(open).some((s) => s.userId === ben.id));

    const cam = await mkUser('Cam');
    const walled = await mkFlock(ava, [cam]);
    assert.equal((await call('POST', `/api/billing/${walled}/create`, { token: ava.token, body: { totalAmount: 50 } })).status, 201);
    await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [cam.id, ava.id]);
    const b = await remind(walled, ava);
    assert.equal(b.status, 200, b.text);
    assert.deepEqual(b.body, { reminded: 1 }, 'the payer bill hides this share, so the answer names nobody');
    await sleep(100);
    assert.deepEqual(remindersTo(walled), []);
    assert.deepEqual(reminders(walled), []);

    // Two hidden shares and one settled: the answer must not say which of them still owes.
    const dee = await mkUser('Dee');
    const eli = await mkUser('Eli');
    const two = await mkFlock(ava, [dee, eli]);
    assert.equal((await call('POST', `/api/billing/${two}/create`, { token: ava.token, body: { totalAmount: 90 } })).status, 201);
    await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2), ($3, $2)', [dee.id, ava.id, eli.id]);
    assert.equal((await call('POST', `/api/billing/${two}/settle`, { token: dee.token })).status, 200);
    const t = await remind(two, ava);
    assert.equal(t.status, 200, t.text);
    assert.deepEqual(t.body, { reminded: 1 });
    await sleep(100);
    assert.deepEqual(reminders(two), []);

    // Banned after the bill was posted: the bill stops counting that share, and so does the reminder.
    const fay = await mkUser('Fay');
    const gus = await mkUser('Gus');
    const ban = await mkFlock(ava, [fay, gus]);
    assert.equal((await call('POST', `/api/billing/${ban}/create`, { token: ava.token, body: { totalAmount: 90 } })).status, 201);
    await pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [fay.id]);
    const shown = await call('GET', `/api/billing/${ban}`, { token: ava.token });
    assert.equal(shown.status, 200, shown.text);
    assert.equal(shown.body.bill.shareCount - shown.body.bill.settledCount, 1, 'the bill shows one share still open');
    const n = await remind(ban, ava);
    assert.equal(n.status, 200, n.text);
    assert.deepEqual(n.body, { reminded: 1, remindedId: gus.id });
    await until(() => reminders(ban).some((s) => s.userId === gus.id));
    assert.deepEqual(reminders(ban).filter((s) => s.userId === fay.id), []);

    const hal = await mkUser('Hal');
    const gone = await mkFlock(ava, [hal]);
    assert.equal((await call('POST', `/api/billing/${gone}/create`, { token: ava.token, body: { totalAmount: 40 } })).status, 201);
    await pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [hal.id]);
    const none = await remind(gone, ava);
    assert.equal(none.status, 409, none.text);
    assert.equal(none.body.reason, 'settled');
  });
});

test('a shell, a quarantined bill, a settled bill and no bill at all are refused, and use no hour', async () => {
  const ava = await mkUser('Ava');
  const ben = await mkUser('Ben');

  const none = await mkFlock(ava, [ben]);
  assert.equal((await remind(none, ava)).status, 404);

  const shell = await mkFlock(ava, [ben]);
  const shellBill = await one('INSERT INTO bill_splits (flock_id, total_amount, paid_by) VALUES ($1, 60, NULL) RETURNING id', [shell]);
  await pool.query('INSERT INTO bill_split_shares (bill_id, user_id, amount) VALUES ($1, $2, 30)', [shellBill.id, ben.id]);
  const s = await remind(shell, ava);
  assert.equal(s.status, 409, s.text);
  assert.equal(s.body.reason, 'no_payer');

  const q = await mkFlock(ava, [ben]);
  const qBill = await one('INSERT INTO bill_splits (flock_id, total_amount, paid_by, quarantined) VALUES ($1, 60, $2, true) RETURNING id', [q, ava.id]);
  await pool.query('INSERT INTO bill_split_shares (bill_id, user_id, amount) VALUES ($1, $2, 30)', [qBill.id, ben.id]);
  const qr = await remind(q, ava);
  assert.equal(qr.status, 409, qr.text);
  assert.equal(qr.body.code, 'BILL_QUARANTINED');

  const paid = await mkFlock(ava, [ben]);
  assert.equal((await call('POST', `/api/billing/${paid}/create`, { token: ava.token, body: { totalAmount: 40 } })).status, 201);
  assert.equal((await call('POST', `/api/billing/${paid}/settle`, { token: ben.token })).status, 200);
  const pr = await remind(paid, ava);
  assert.equal(pr.status, 409, pr.text);
  assert.equal(pr.body.reason, 'settled');

  // An open share kept by somebody who left: the bill still shows it, so the answer is not "everyone has paid".
  const cy = await mkUser('Cy');
  const left = await mkFlock(ava, [cy]);
  assert.equal((await call('POST', `/api/billing/${left}/create`, { token: ava.token, body: { totalAmount: 40 } })).status, 201);
  await pool.query('DELETE FROM flock_members WHERE flock_id = $1 AND user_id = $2', [left, cy.id]);
  const shown = await call('GET', `/api/billing/${left}`, { token: ava.token });
  assert.equal(shown.status, 200, shown.text);
  assert.equal(shown.body.bill.shareCount - shown.body.bill.settledCount, 1, 'the bill shows one share still open');
  const lr = await remind(left, ava);
  assert.equal(lr.status, 409, lr.text);
  assert.equal(lr.body.reason, 'debtors_left');
  assert.equal(lr.body.error, 'Whoever still owes you has left this plan, so there is nobody to remind.');

  const claimed = await pool.query(
    'SELECT debounce_key FROM push_debounce WHERE debounce_key = ANY($1::text[])',
    [[none, shell, q, paid, left].map((id) => `bill_remind:${id}`)]
  );
  assert.equal(claimed.rowCount, 0, 'a refused reminder took the hour');
});

// A bill_reminder held for quiet hours or queued for a retry keeps its words, and the
// person it asks can pay before it goes out.

test('a reminder that waited is not sent to somebody who paid meanwhile, nor about a bill quarantined since', async () => {
  const firebaseService = require('../services/firebaseService');
  const pushHelper = require('../services/pushHelper');
  const ava = await mkUser('Ava');
  const ben = await mkUser('Ben');
  const cam = await mkUser('Cam');
  const flockId = await mkFlock(ava, [ben, cam]);
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, { token: ava.token, body: { totalAmount: 90 } })).status, 201);
  const data = { type: 'bill_reminder', flockId: String(flockId), fromUserId: String(ava.id) };

  assert.equal(await pushHelper.canNotify(ben.id, data), true, 'an unpaid share on an ordinary bill');
  assert.equal(await pushHelper.canNotify(ava.id, data), false, 'the payer owes nobody');
  assert.equal(await pushHelper.canNotify(ben.id, { type: 'bill_reminder', fromUserId: String(ava.id) }), false,
    'a payload naming no plan cannot be asked');

  // One device each, with no time zone on record, so nothing waits for morning.
  const tokenOf = (u) => `fcm-bbr-${u.id}-${'x'.repeat(40)}`;
  for (const u of [ben, cam]) {
    await pool.query('INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)', [u.id, tokenOf(u)]);
  }
  const queue = async (userId) => Number((await one(
    `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at)
     VALUES ($1, 'retry', 'Bill reminder', 'Ava is waiting on your share for Dinner', $2::jsonb,
             NOW() - INTERVAL '1 second', NOW() + INTERVAL '1 hour')
     RETURNING id`,
    [userId, JSON.stringify(data)]
  )).id);
  const benRow = await queue(ben.id);
  const camRow = await queue(cam.id);
  // Ben pays Ava while his reminder waits; Cam has not.
  assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: ben.token })).status, 200);

  const sent = [];
  pushHelper._resetDebounce();
  firebaseService.__setSenderForTests((message) => { sent.push(message); return 'ok'; });
  try {
    await pushHelper.sweepPushOutbox();
  } finally {
    firebaseService.__setSenderForTests(null);
    pushHelper._resetDebounce();
  }
  const reached = sent
    .filter((m) => m.data && m.data.type === 'bill_reminder' && m.data.flockId === String(flockId))
    .map((m) => m.token);
  assert.deepEqual(reached, [tokenOf(cam)], 'the reminder reached somebody who had paid, or nobody at all');
  assert.deepEqual(await outboxRows([benRow, camRow]), [], 'the refused row was kept to be tried again');

  // Quarantined after the tap: its settled flags are withheld from everybody,
  // and a reminder is a statement about exactly those.
  assert.equal(await pushHelper.canNotify(cam.id, data), true);
  await pool.query('UPDATE bill_splits SET quarantined = true WHERE flock_id = $1', [flockId]);
  assert.equal(await pushHelper.canNotify(cam.id, data), false);
});

// The budget's "Submit your budget for Dinner" waits the same way, and the person it asks
// can answer, or the budget settle, before it goes out.
test('a budget reminder that waited is not sent to somebody who answered meanwhile, nor once the budget is settled or the plan over', async () => {
  const firebaseService = require('../services/firebaseService');
  const pushHelper = require('../services/pushHelper');
  const ava = await mkUser('Ava');
  const ben = await mkUser('Ben');
  const cam = await mkUser('Cam');
  const flockId = await mkFlock(ava, [ben, cam]);
  const data = { type: 'budget_reminder', flockId: String(flockId) };

  assert.equal(await pushHelper.canNotify(ben.id, data), true, 'an open budget Ben has not answered');
  assert.equal(await pushHelper.canNotify(ben.id, { type: 'budget_reminder' }), false, 'a payload naming no plan cannot be asked');

  // One device each, with no time zone on record, so nothing waits for morning.
  const tokenOf = (u) => `fcm-bbr-${u.id}-${'x'.repeat(40)}`;
  for (const u of [ben, cam]) {
    await pool.query('INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)', [u.id, tokenOf(u)]);
  }
  const queue = async (userId) => Number((await one(
    `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at)
     VALUES ($1, 'quiet', 'Budget reminder', 'Submit your budget for Dinner', $2::jsonb,
             NOW() - INTERVAL '1 second', NOW() + INTERVAL '1 hour')
     RETURNING id`,
    [userId, JSON.stringify(data)]
  )).id);
  const benRow = await queue(ben.id);
  const camRow = await queue(cam.id);
  // Ben answers while his reminder waits; Cam has not.
  assert.equal((await submit(flockId, ben, 40)).status, 200);

  const sent = [];
  pushHelper._resetDebounce();
  firebaseService.__setSenderForTests((message) => { sent.push(message); return 'ok'; });
  try {
    await pushHelper.sweepPushOutbox();
  } finally {
    firebaseService.__setSenderForTests(null);
    pushHelper._resetDebounce();
  }
  const reached = sent
    .filter((m) => m.data && m.data.type === 'budget_reminder' && m.data.flockId === String(flockId))
    .map((m) => m.token);
  assert.deepEqual(reached, [tokenOf(cam)], 'the reminder reached somebody who had answered, or nobody at all');
  assert.deepEqual(await outboxRows([benRow, camRow]), []);

  assert.equal(await pushHelper.canNotify(cam.id, data), true);
  await pool.query('UPDATE flocks SET budget_locked = true WHERE id = $1', [flockId]);
  assert.equal(await pushHelper.canNotify(cam.id, data), false, 'the budget is settled');
  await pool.query('UPDATE flocks SET budget_locked = false WHERE id = $1', [flockId]);
  for (const status of ['completed', 'cancelled']) {
    await pool.query('UPDATE flocks SET status = $2 WHERE id = $1', [flockId, status]);
    assert.equal(await pushHelper.canNotify(cam.id, data), false, `the plan is ${status}`);
  }
  await pool.query("UPDATE flocks SET status = 'planning', budget_enabled = false WHERE id = $1", [flockId]);
  assert.equal(await pushHelper.canNotify(cam.id, data), false, 'the budget was turned off');
});

const ban = (user) => pool.query('UPDATE users SET is_banned = true, banned_at = NOW() WHERE id = $1', [user.id]);
const shareHolders = async (flockId) => (await pool.query(
  `SELECT bss.user_id, bss.amount::text AS amount FROM bill_split_shares bss
     JOIN bill_splits bs ON bs.id = bss.bill_id
    WHERE bs.flock_id = $1 ORDER BY bss.user_id`,
  [flockId]
)).rows;

test('a bill posted after a member is banned splits across the people who can still settle, and closes like any other', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, carol, dave], { budget: false, ghost: false });
  await ban(dave);

  const r = await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: 120, tipPercent: 0, splitType: 'equal', paidBy: alice.id },
  });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(
    (await shareHolders(flockId)).map((s) => [s.user_id, s.amount]),
    [[alice.id, '40.00'], [bob.id, '40.00'], [carol.id, '40.00']].sort((a, b) => a[0] - b[0]),
    'three ways at $40, not four at $30 with one share nobody can ever settle'
  );

  const seen = await call('GET', `/api/billing/${flockId}`, { token: bob.token });
  assert.equal(seen.status, 200, seen.text);
  assert.equal(seen.body.bill.totalWithTip, 120, 'no hidden share, so the total is shown');
  assert.equal(seen.body.bill.shareCount, 3);

  for (const u of [bob, carol]) {
    assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: u.token })).status, 200);
  }
  const done = await call('GET', `/api/billing/${flockId}`, { token: carol.token });
  assert.equal(done.body.bill.fullySettled, true, 'the bill reads settled once everybody who can pay has');
  const del = await call('DELETE', `/api/flocks/${flockId}`, { token: alice.token });
  assert.equal(del.status, 200, `nothing is owed, so the host can delete the plan: ${del.text}`);
});

test('the count the Create Split preview divides by is the roster /create splits across', async () => {
  // The preview read member_count, the headcount, which still counts a banned member:
  // "~$33.00 each" on the sheet, and $44.00 each on the bill it posted.
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, carol, dave], { budget: false, ghost: false });
  await ban(dave);
  // A member you have blocked is still billed, so a block must not move it.
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [bob.id, carol.id]);

  for (const viewer of [alice, bob, carol]) {
    const list = await call('GET', '/api/flocks', { token: viewer.token });
    assert.equal(list.status, 200, list.text);
    const card = list.body.flocks.find((f) => f.id === flockId);
    assert.equal(card.billable_count, 3, `${viewer.name}: the list's divisor leaves the banned member out`);
    assert.equal(Number(card.member_count), 4, `${viewer.name}: the headcount is left as it was`);

    const detail = await call('GET', `/api/flocks/${flockId}`, { token: viewer.token });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.body.flock.billable_count, 3, `${viewer.name}: the plan read's divisor leaves the banned member out`);
    assert.equal(detail.body.flock.member_count, 4);
  }

  // The preview's own arithmetic (screens/ChatDetail.js: the total with tip
  // over billableCount), against the bill the server posts one tap later.
  const [total, tip] = [120, 10];
  const preview = ((total * (1 + tip / 100)) / 3).toFixed(2);
  const r = await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: total, tipPercent: tip, splitType: 'equal', paidBy: alice.id },
  });
  assert.equal(r.status, 201, r.text);
  const amounts = (await shareHolders(flockId)).map((s) => s.amount);
  assert.deepEqual(amounts, [preview, preview, preview], `the sheet said ~$${preview} each`);
});

test('a banned account cannot be named as payer or given a custom share', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, dave], { budget: false, ghost: false });
  await ban(dave);

  const payer = await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token, body: { totalAmount: 90, tipPercent: 0, splitType: 'equal', paidBy: dave.id },
  });
  assert.equal(payer.status, 400, payer.text);
  assert.equal(payer.body.error, 'Payer must be a member of the flock');

  const custom = await call('POST', `/api/billing/${flockId}/create`, {
    token: alice.token,
    body: {
      totalAmount: 90, tipPercent: 0, splitType: 'custom', paidBy: alice.id,
      customShares: [{ userId: alice.id, amount: 30 }, { userId: bob.id, amount: 30 }, { userId: dave.id, amount: 30 }],
    },
  });
  assert.equal(custom.status, 400, custom.text);
  assert.equal(custom.body.error, 'All custom shares must be for members of this flock');
  assert.equal(await one('SELECT COUNT(*)::int AS n FROM bill_splits WHERE flock_id = $1', [flockId]).then((x) => x.n), 0);
});

test('on a bill posted before the ban, the banned share frees the payer and the settled count, and stays on record', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, carol, dave], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, {
    token: bob.token, body: { totalAmount: 120, tipPercent: 0, splitType: 'equal', paidBy: bob.id },
  })).status, 201);
  await ban(dave);
  for (const u of [alice, carol]) {
    assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: u.token })).status, 200);
  }

  const seen = await call('GET', `/api/billing/${flockId}`, { token: bob.token });
  assert.equal(seen.body.bill.fullySettled, true, 'everybody who can still settle has');
  assert.equal(seen.body.bill.shareCount, 3);
  assert.deepEqual(seen.body.bill.shares.map((s) => s.userId).sort((a, b) => a - b),
    [alice.id, bob.id, carol.id].sort((a, b) => a - b));
  assert.equal(seen.body.bill.totalAmount, 120);
  assert.equal(seen.body.bill.totalWithTip, 120);
  const byAlice = await call('GET', `/api/billing/${flockId}`, { token: alice.token });
  assert.equal(byAlice.body.bill.totalWithTip, 120, 'every member, not only the payer');

  // A block with the banned account is still a block: the viewer who has one
  // gets no total, since the total less the rows they see is that share.
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [dave.id, carol.id]);
  const byCarol = await call('GET', `/api/billing/${flockId}`, { token: carol.token });
  assert.equal(byCarol.status, 200, byCarol.text);
  assert.equal(byCarol.body.bill.totalAmount, null);
  assert.equal(byCarol.body.bill.totalWithTip, null);
  assert.equal((await call('GET', `/api/billing/${flockId}`, { token: bob.token })).body.bill.totalWithTip, 120,
    "somebody else's block does not take the payer's total");

  // Bob is owed only by an account that can never pay, so he can go.
  const left = await call('POST', `/api/flocks/${flockId}/leave`, { token: bob.token });
  assert.equal(left.status, 200, left.text);
  // Dave's debt to Bob is still written down, and the host cannot delete the
  // plan out from under it, as with any other unsettled share.
  const daveRow = await one(
    `SELECT bss.settled FROM bill_split_shares bss JOIN bill_splits bs ON bs.id = bss.bill_id
      WHERE bs.flock_id = $1 AND bss.user_id = $2`,
    [flockId, dave.id]
  );
  assert.equal(daveRow.settled, false);
  assert.equal((await call('DELETE', `/api/flocks/${flockId}`, { token: alice.token })).status, 409);
});

test('the settle that clears the last share anybody can settle closes the bill on the wire too', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, carol, dave], { budget: false, ghost: false });
  assert.equal((await call('POST', `/api/billing/${flockId}/create`, {
    token: bob.token, body: { totalAmount: 120, tipPercent: 0, splitType: 'equal', paidBy: bob.id },
  })).status, 201);
  await ban(dave);
  assert.equal((await call('POST', `/api/billing/${flockId}/settle`, { token: alice.token })).status, 200);

  emits.length = 0;
  const last = await call('POST', `/api/billing/${flockId}/settle`, { token: carol.token });
  assert.equal(last.status, 200, last.text);
  const want = { shareCount: 3, settledCount: 3, fullySettled: true };
  assert.deepEqual(
    { shareCount: last.body.shareCount, settledCount: last.body.settledCount, fullySettled: last.body.fullySettled },
    want, 'the response counts what GET counts'
  );
  const tally = emits.find((e) => e.event === 'bill_tally' && e.room === `user:${bob.id}`);
  assert.ok(tally, 'the tally reaches the payer');
  assert.deepEqual(
    { shareCount: tally.payload.shareCount, settledCount: tally.payload.settledCount, fullySettled: tally.payload.fullySettled },
    want
  );
  assert.ok(emits.some((e) => e.event === 'bill_fully_settled' && e.room === `user:${bob.id}`),
    'the room is told the bill is closed');
  const again = await call('POST', `/api/billing/${flockId}/settle`, { token: carol.token });
  assert.equal(again.body.bill_tally.fullySettled, true, 'a retry carries the same tally');

  const back = await call('POST', `/api/billing/${flockId}/unsettle`, { token: carol.token });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual(
    { shareCount: back.body.shareCount, settledCount: back.body.settledCount, fullySettled: back.body.fullySettled },
    { shareCount: 3, settledCount: 2, fullySettled: false }
  );
  const seen = await call('GET', `/api/billing/${flockId}`, { token: bob.token });
  assert.equal(seen.body.bill.settledCount, back.body.settledCount);
  assert.equal(seen.body.bill.shareCount, back.body.shareCount);
});

test('the budget does not wait on a banned member who never answered, and still waits on one who did', async () => {
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const carol = await mkUser('Carol');
  const dave = await mkUser('Dave');
  const locked = async (flockId) => (await one('SELECT budget_locked FROM flocks WHERE id = $1', [flockId])).budget_locked;

  const quiet = await mkFlock(alice, [bob, carol, dave]);
  await ban(dave);
  for (const [u, amount] of [[alice, 50], [bob, 60], [carol, 70]]) {
    assert.equal((await submit(quiet, u, amount)).status < 300, true);
  }
  assert.equal(await locked(quiet), true, 'everybody who can answer has, so the budget settles');

  // One who answered before the ban is still an answer in the number, so the
  // population keeps them and the last real member is still waited on.
  await pool.query('UPDATE users SET is_banned = false, banned_at = NULL WHERE id = $1', [dave.id]);
  const erin = await mkUser('Erin');
  const answered = await mkFlock(alice, [bob, carol, dave, erin]);
  assert.equal((await submit(answered, dave, 55)).status < 300, true);
  await ban(dave);
  for (const [u, amount] of [[alice, 50], [bob, 60], [carol, 70]]) {
    assert.equal((await submit(answered, u, amount)).status < 300, true);
  }
  assert.equal(await locked(answered), false, 'Erin has not answered yet');
  assert.equal((await submit(answered, erin, 65)).status < 300, true);
  assert.equal(await locked(answered), true);
});

test('the night-of count leaves a banned member out of both sides', async () => {
  const { reconfirmState } = require('../utils/reconfirm');
  const alice = await mkUser('Alice');
  const bob = await mkUser('Bob');
  const dave = await mkUser('Dave');
  const flockId = await mkFlock(alice, [bob, dave]);
  await pool.query(
    `UPDATE flocks SET event_time = (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 hours',
                       reconfirm_opened_at = NOW() - INTERVAL '1 minute'
      WHERE id = $1`,
    [flockId]
  );
  await pool.query(
    'UPDATE flock_members SET reconfirmed_at = NOW() WHERE flock_id = $1 AND user_id = ANY($2::int[])',
    [flockId, [alice.id, dave.id]]
  );
  await ban(dave);
  const state = await reconfirmState((q, p) => pool.query(q, p), flockId);
  assert.equal(state.open, true);
  assert.deepEqual([state.count, state.total], [1, 2], 'Alice of Alice and Bob, not 2 of 3');
});

test('a completed budget plan nobody answered refuses every budget answer and still takes its bill', async () => {
  const ann = await mkUser('Ann');
  const ben = await mkUser('Ben');
  const cy = await mkUser('Cy');
  const flockId = await mkFlock(ann, [ben, cy], { status: 'completed' });

  // Everything the budget form and the estimate card could send is refused.
  for (const [label, r] of [
    ['an amount', await submit(flockId, ben, 40)],
    ['a skip', await submit(flockId, ben, 'skip')],
    ['a ghost commit', await call('POST', `/api/billing/${flockId}/ghost-commit`, { token: ben.token })],
  ]) {
    assert.equal(r.status, 409, `${label}: ${r.text}`);
    assert.equal(r.body.code, 'FLOCK_CLOSED', label);
  }
  assert.equal((await pool.query('SELECT 1 FROM budget_submissions WHERE flock_id = $1', [flockId])).rowCount, 0);
  const plan = await one('SELECT budget_locked FROM flocks WHERE id = $1', [flockId]);
  assert.equal(plan.budget_locked, false, 'finishing a plan does not close its budget');

  // Ben never answered and the budget never closed, and the bill posts.
  emits.length = 0;
  const r = await call('POST', `/api/billing/${flockId}/create`, { token: ben.token, body: { totalAmount: 90 } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.bill.paidBy.id, ben.id);
  assert.deepEqual(r.body.bill.shares.map((s) => s.amount), [30, 30, 30]);
  // The fan-out runs after the response. Let it finish before the suite
  // closes the pool under it.
  await until(() => emits.filter((e) => e.event === 'bill_created').length === 3);
  assert.equal(emits.filter((e) => e.event === 'bill_created').length, 3);
});
