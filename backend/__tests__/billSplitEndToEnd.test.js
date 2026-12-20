// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'bill-split-e2e-secret';

const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).replace(/\s+/g, ' ').slice(0, 160)}`));
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      log.push({ sql: sql.trim(), params: null });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const pushMod = require('../services/pushHelper');
let pushCalls = [];
pushMod.pushIfOffline = async (_io, userId, title, body, data) => {
  pushCalls.push({ userId, title, body, data });
};
pushMod.pushAlways = async () => {};
// The settle route skips every query behind the payer notification when push is
// not configured, so the delivery cases need it on.
let pushConfigured = true;
pushMod.isPushConfigured = () => pushConfigured;

const billingRouter = require('../routes/billing');

// Socket fan-out is recorded, never asserted on for its own sake here; the
// delivery rules have their own suite (billingDelivery.test.js).
let emits = [];
const io = {
  to: (room) => ({ emit: (event, payload) => { emits.push({ room, event, payload }); } }),
};

const app = express();
app.use(express.json());
app.set('io', io);
app.use('/api/billing', billingRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  emits = [];
  pushCalls = [];
  pushConfigured = true;
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
});

async function call(method, path_, body) {
  const res = await fetch(base + path_, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

// Everything after the response is awaited by the route but not by fetch, so a
// tick is needed before asserting on pushes and emits.
const drain = () => new Promise((r) => setImmediate(r));

const isMember = () => ({ rows: [{ id: 9 }] });
const noMember = () => ({ rows: [] });
const noBlocks = [/FROM user_blocks/, () => ({ rows: [] })];


function scriptPayerlessBill() {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/FROM bill_splits bs\s+JOIN flocks f/, () => ({ rows: [{ id: 7, paid_by: null, flock_id: 42, flock_name: 'Dinner' }] })],
    [/SELECT amount, .*FROM bill_split_shares/, () => ({ rows: [{ amount: '25.00' }] })],
    noBlocks,
  ];
}

test('the pay button on a bill whose payer deleted their account explains itself', async () => {
  scriptPayerlessBill();
  const res = await call('GET', '/api/billing/42/payment-links');

  assert.strictEqual(res.status, 409, `a missing counterparty is a conflict, not a missing bill: ${res.text}`);
  assert.strictEqual(res.body.reason, 'no_payer', 'the client needs to tell this apart from a real failure');
  assert.ok(!/payer not found/i.test(res.text), 'that message reads like the server lost something');
  assert.match(res.body.error, /no one to pay/i);
  assert.match(res.body.error, /add the bill again/i, 'a dead end with no way out is still a dead end');
});

test('the venmo link route answers the payerless bill the same way', async () => {
  // Two routes disclose the payer's handles and they must not disagree about
  // whether there IS a payer.
  scriptPayerlessBill();
  const res = await call('GET', '/api/billing/42/venmo-link');

  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.reason, 'no_payer');
  assert.ok(!/payer not found/i.test(res.text));
});

test('neither payment route reaches the users table when there is no payer', async () => {
  // The refusal has to come BEFORE the lookup, or a future schema where paid_by survives
  // its user row quietly starts answering with somebody else's handles.
  scriptPayerlessBill();
  await call('GET', '/api/billing/42/payment-links');
  assert.ok(!log.some((q) => /FROM users/.test(q.sql)), 'the payer lookup ran on a bill with no payer');
});

test('GET /:flockId says outright that nobody is recorded as having paid', async () => {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
      rows: [{
        id: 7, flock_id: 42, total_amount: '75.00', tip_percent: '0.0',
        split_type: 'equal', paid_by: null, payer_name: null, created_at: 'now',
      }],
    })],
    [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({
      rows: [{ user_id: 1, name: 'Ava', amount: '25.00', committed: true, settled: false, settled_at: null }],
    })],
    // The reveal check the payerless branch runs (routes/budget.js settledNumberShown):
    // settled, over a crowd of three, so the numbers stay on the wire.
    [/AS shown\s+FROM flocks f WHERE f\.id = \$1/, () => ({ rows: [{ shown: true }] })],
    noBlocks,
  ];

  const res = await call('GET', '/api/billing/42');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.bill.hasPayer, false, 'the one field the sheet has to branch on');
  assert.strictEqual(res.body.bill.paidBy.id, null);
});

test('a finished bill reports hasPayer true from both the GET and the create', async () => {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
      rows: [{
        id: 7, flock_id: 42, total_amount: '75.00', tip_percent: '0.0',
        split_type: 'equal', paid_by: 2, payer_name: 'Ben', created_at: 'now',
      }],
    })],
    [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({ rows: [] })],
    noBlocks,
  ];

  const res = await call('GET', '/api/billing/42');
  assert.strictEqual(res.body.bill.hasPayer, true);
  // And no reveal re-check was run: a real bill's total is what somebody spent,
  // not a budget submission, and the ceiling rules have no claim on it.
  assert.ok(!log.some((q) => /budget_submissions/.test(q.sql)), 'a real bill was gated on the budget threshold');
});

test('a ghost estimate is readable exactly when the budget number is', async () => {
  // A payerless bill's numbers ARE the banded budget ceiling: ghost-commit writes the
  // ceiling into every share and ceiling * memberCount into the total.
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
      rows: [{
        id: 7, flock_id: 42, total_amount: '90.00', tip_percent: '0.0',
        split_type: 'equal', paid_by: null, payer_name: null, created_at: 'now',
      }],
    })],
    [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({
      rows: [{ user_id: 1, name: 'Ava', amount: '30.00', committed: true, settled: false, settled_at: null }],
    })],
    [/AS shown\s+FROM flocks f WHERE f\.id = \$1/, () => ({ rows: [{ shown: false }] })],
    noBlocks,
  ];

  const res = await call('GET', '/api/billing/42');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.bill.totalAmount, null, 'the estimate is derived from the withheld ceiling');
  assert.strictEqual(res.body.bill.totalWithTip, null);
  assert.strictEqual(res.body.bill.shares[0].amount, null, 'a share on a shell IS the ceiling, verbatim');
  assert.ok(!res.text.includes('30'), `the ceiling reached the wire anyway: ${res.text}`);
  // The row itself is still described, so the client can say what state it is
  // in rather than pretending there is no bill.
  assert.strictEqual(res.body.bill.shares[0].committed, true);
  assert.strictEqual(res.body.bill.estimate, true);
});

test('a posted bill whose payer deleted their account keeps its figures and is not an estimate', async () => {
  // paid_by is ON DELETE SET NULL, so this bill reads payerless like a shell.
  handlers = [
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
      rows: [{
        id: 7, flock_id: 42, total_amount: '90.00', tip_percent: '0.0',
        split_type: 'equal', paid_by: null, had_payer: true, payer_name: null, created_at: 'now',
      }],
    })],
    [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({
      rows: [{ user_id: 1, name: 'Ava', amount: '30.00', paid_amount: '0', committed: true, settled: false, settled_at: null }],
    })],
    noBlocks,
  ];

  const res = await call('GET', '/api/billing/42');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.bill.hasPayer, false, 'there is still nobody to pay');
  assert.strictEqual(res.body.bill.estimate, false);
  assert.strictEqual(res.body.bill.totalWithTip, 90);
  assert.strictEqual(res.body.bill.shares[0].amount, 30);
  assert.strictEqual(res.body.bill.shares[0].outstanding, 30);
  assert.ok(!log.some((q) => /AS shown/.test(q.sql)), 'a real bill was gated on the budget number');
});

test('the reveal billing asks is the one budget.js asks, from budget.js', async () => {
  // The rule is one function now, owned by budget.js, and billing asks it rather than
  // spelling out a count of its own that can drift from it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'billing.js'), 'utf8');
  assert.match(src, /const \{[^}]*settledCrowdHolds[^}]*shownCeiling[^}]*\} = require\('\.\/budget'\)/);
  assert.match(src, /await settledCrowdHolds\(\(q, p\) => client\.query\(q, p\), flockId\)/,
    'the ghost commit asks the settled crowd on its own transaction');
  assert.match(src, /await shownCeiling\(\(q, p\) => pool\.query\(q, p\), flockId\)/,
    'the shell read asks budget.js for the number it may show');
  assert.ok(!/FROM budget_submissions/.test(src), 'billing counts budget answers itself');
  assert.ok(!/MEMBER_SUBMISSIONS/.test(src), 'billing gates a settled number on present members');
});


test('a share cannot be settled while the bill has no payer', async () => {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT id FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7 }] })],
    // The EXISTS in the WHERE clause is what refuses it; a real Postgres
    // returns no rows, which is what this models.
    [/UPDATE bill_split_shares SET settled = true/, () => ({ rows: [] })],
    [/SELECT bss\.settled, bs\.paid_by/, () => ({ rows: [{ settled: false, paid_by: null }] })],
  ];

  const res = await call('POST', '/api/billing/42/settle');
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.reason, 'no_payer');
  assert.match(res.body.error, /nothing to settle/i);
});

test('the settle UPDATE refuses a payerless bill in SQL, not only in the branch above it', async () => {
  // Written into the statement rather than checked first, because a
  // check-then-write here races the payer's own POST /create.
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'billing.js'), 'utf8');
  const stmt = src.slice(src.indexOf('UPDATE bill_split_shares SET settled = true'));
  const clause = stmt.slice(0, stmt.indexOf('RETURNING'));
  assert.match(clause, /settled IS NOT TRUE/, 'a repeat settle must not rewrite settled_at or re-notify');
  assert.match(clause, /paid_by IS NOT NULL/, 'settling means paid the payer back; there has to be a payer');
});

test('a settled flag on a payerless shell is not carried onto the real bill', async () => {
  const inserted = [];
  handlers = [
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT u\.id, u\.name FROM flock_members fm/, () => ({ rows: [{ id: 1, name: 'Ava' }, { id: 2, name: 'Ben' }] })],
    [/SELECT name, creator_id FROM flocks/, () => ({ rows: [{ name: 'Dinner', creator_id: 1 }] })],
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    // The shell: a bill row exists and nobody has claimed it.
    [/SELECT id, paid_by\b.*FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7, paid_by: null }] })],
    [/SELECT user_id, .*FROM bill_split_shares/, () => ({
      rows: [
        { user_id: 2, committed: true, settled: true, settled_at: 'earlier' }, // Ben settled the estimate
        { user_id: 1, committed: true, settled: false, settled_at: null },
      ],
    })],
    [/INSERT INTO bill_splits/, () => ({ rows: [{ id: 7 }] })],
    [/DELETE FROM bill_split_shares/, () => ({ rows: [] })],
    [/INSERT INTO bill_split_shares/, (p) => { inserted.push({ userId: p[1], settled: p[4], committed: p[3] }); return { rows: [] }; }],
    [/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status/, () => ({ rows: [{ user_id: 1 }, { user_id: 2 }] })],
    noBlocks,
  ];

  const res = await call('POST', '/api/billing/42/create', { totalAmount: 100, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  await drain();

  const ben = inserted.find((r) => Number(r.userId) === 2);
  assert.strictEqual(ben.settled, false, 'a debt settled against an estimate is not a debt that was paid');
  // The pre-commitment itself IS carried: that is what a ghost commit is for.
  assert.strictEqual(ben.committed, true, 'the ghost pre-commitment is a real thing the member did');
  // And the payer is told about the debt, which the stale flag was suppressing.
  assert.ok(pushCalls.some((p) => Number(p.userId) === 2 && /You owe/.test(p.body)), 'Ben was never billed');
});


function scriptSettle({ updated }) {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT id FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7 }] })],
    [/UPDATE bill_split_shares SET settled = true/, () => ({ rows: updated ? [{ id: 1, amount: '12.50' }] : [] })],
    [/SELECT bss\.settled, bs\.paid_by/, () => ({ rows: [{ settled: true, paid_by: 2 }] })],
    [/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status/, () => ({ rows: [{ user_id: 1 }, { user_id: 2 }] })],
    // The tally over every row, after the write; both rows settled here, so
    // the old "0 unsettled" answer is the same bill.
    [/COUNT\(\*\) FILTER \(WHERE settled IS TRUE\)/, () => ({ rows: [{ share_count: 2, settled_count: 2 }] })],
    [/SELECT bs\.paid_by, f\.name AS flock_name/, () => ({ rows: [{ paid_by: 2, flock_name: 'Dinner' }] })],
    noBlocks,
  ];
}

test('settling a share that is already settled is a no-op, not a second notification', async () => {
  // "Mark as Paid (cash or other)" is one tap deep on the bill sheet with no confirmation
  // in front of it.
  scriptSettle({ updated: false });
  const res = await call('POST', '/api/billing/42/settle');
  await drain();

  assert.strictEqual(res.status, 200, 'the caller asked for a state that is already true');
  assert.strictEqual(res.body.settled, true);
  assert.strictEqual(res.body.alreadySettled, true);
  assert.strictEqual(pushCalls.length, 0, 'the payer was told again about a debt cleared once');
});

test('the first settle does notify the payer, and says who claims what', async () => {
  scriptSettle({ updated: true });
  const res = await call('POST', '/api/billing/42/settle');
  await drain();

  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.alreadySettled, undefined);
  const paid = pushCalls.filter((p) => p.data.type === 'bill_settled');
  assert.strictEqual(paid.length, 1);
  assert.strictEqual(paid[0].userId, 2, 'one push, to the person who fronted the money');
});

test('the settle really takes the flock lock, in order, inside the transaction', async () => {
  scriptSettle({ updated: true });
  const res = await call('POST', '/api/billing/42/settle');
  assert.strictEqual(res.status, 200, res.text);

  const first = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = first(/^BEGIN/);
  const lock = first(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const update = first(/UPDATE bill_split_shares SET settled = true/);
  const commit = first(/^COMMIT/);
  assert.ok(lock >= 0, 'the lock handler was scripted but the statement was never issued');
  assert.deepStrictEqual(log[lock].params, [42], 'it must lock THIS flock');
  assert.ok(begin >= 0 && begin < lock, 'the lock has to be taken inside the transaction');
  assert.ok(lock < update, 'the UPDATE ran before the lock');
  assert.ok(update < commit, 'the UPDATE has to commit under the lock');
});

test('a settle asked for on a bill the caller has no share of is still a 404', async () => {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT id FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7 }] })],
    [/UPDATE bill_split_shares SET settled = true/, () => ({ rows: [] })],
    [/SELECT bss\.settled, bs\.paid_by/, () => ({ rows: [] })],
  ];
  const res = await call('POST', '/api/billing/42/settle');
  assert.strictEqual(res.status, 404, res.text);
  assert.match(res.body.error, /no share found/i);
});


function scriptUnsettle({ paidBy = 2, updated = true, existing = { settled: true } } = {}) {
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT id, paid_by\b.*FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7, paid_by: paidBy }] })],
    [/UPDATE bill_split_shares SET settled = false/, () => ({ rows: updated ? [{ id: 1, amount: '12.50' }] : [] })],
    [/SELECT settled, .*FROM bill_split_shares/, () => ({ rows: existing ? [existing] : [] })],
    [/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status/, () => ({ rows: [{ user_id: 1 }, { user_id: 2 }] })],
    [/COUNT\(\*\) FILTER \(WHERE settled IS TRUE\)/, () => ({ rows: [{ share_count: 2, settled_count: 1 }] })],
    noBlocks,
  ];
}

test('a debtor can take back a settlement they reported by mistake', async () => {
  scriptUnsettle();
  const res = await call('POST', '/api/billing/42/unsettle');
  await drain();

  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.settled, false);
  const upd = log.find((q) => /UPDATE bill_split_shares SET settled = false/.test(q.sql));
  assert.match(upd.sql, /settled_at = NULL/, 'a debt that is owed again has no settlement time');
  assert.match(upd.sql, /user_id = \$2/, 'you may only take back your OWN report');
  assert.ok(emits.some((e) => e.event === 'share_unsettled'), 'an open bill sheet has to correct itself');
});

test('the person who paid cannot mark their own share unpaid', async () => {
  // The payer's share is settled as an artifact of having paid the venue, not as a debt
  // they cleared.
  scriptUnsettle({ paidBy: 1 });
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.reason, 'payer');
  assert.ok(!log.some((q) => /UPDATE bill_split_shares SET settled = false/.test(q.sql)), 'it wrote anyway');
});

test('unsettling a share that was never settled is not an error', async () => {
  scriptUnsettle({ updated: false, existing: { settled: false } });
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.alreadyUnsettled, true);
});

test('unsettling without a share on the bill is a 404', async () => {
  scriptUnsettle({ updated: false, existing: null });
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 404, res.text);
});

test('unsettle needs membership, like every other route that touches this bill', async () => {
  // The lock is taken before membership is read now (an earlier pass), so a refusal still issues it.
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, noMember],
  ];
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 403, res.text);
});

test('taking a settlement back holds the flock lock /create holds, and really issues it', async () => {
  // scriptUnsettle answered the FOR UPDATE statement all along, which proved nothing,
  // because the fake does not notice a handler that is never reached.
  scriptUnsettle();
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 200, res.text);

  const first = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = first(/^BEGIN/);
  const lock = first(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const update = first(/UPDATE bill_split_shares SET settled = false/);
  const commit = first(/^COMMIT/);
  assert.ok(lock >= 0, 'the lock handler was scripted but the statement was never issued');
  assert.deepStrictEqual(log[lock].params, [42], 'it must lock THIS flock');
  assert.ok(begin >= 0 && begin < lock, 'the lock has to be taken inside a transaction');
  assert.ok(lock < update, 'the UPDATE ran before the lock');
  assert.ok(update < commit, 'the UPDATE has to commit under the lock');
});

test('a share that carried credit already covers cannot be marked unpaid', async () => {
  scriptUnsettle({ updated: false, existing: { settled: true, amount: '20.00', paid_amount: '50.00' } });
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.reason, 'credit');
  assert.ok(!emits.some((e) => e.event === 'share_unsettled'));

  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'billing.js'), 'utf8');
  const stmt = src.slice(src.indexOf('UPDATE bill_split_shares SET settled = false'));
  const clause = stmt.slice(0, stmt.indexOf('RETURNING'));
  assert.match(clause, /paid_amount < amount/, 'the unsettle UPDATE must refuse a share the carried credit covers');
  // And the fallback read asks for the two columns it decides that from.
  const sel = log.find((q) => /SELECT settled, .*FROM bill_split_shares/.test(q.sql));
  assert.match(sel.sql, /SELECT settled, amount, paid_amount FROM bill_split_shares/);
});

// Everything here works in integer cents, which is the only representation in which
// "these shares equal that total" has an exact answer.

function scriptCreate(members, { existingBill = null, existingShares = [] } = {}) {
  handlers = [
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT u\.id, u\.name FROM flock_members fm/, () => ({ rows: members })],
    [/SELECT name, creator_id FROM flocks/, () => ({ rows: [{ name: 'Dinner', creator_id: 1 }] })],
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id, paid_by\b.*FROM bill_splits WHERE flock_id/, () => ({ rows: existingBill ? [existingBill] : [] })],
    // Only read when a bill is already on the table. Loose on the column list
    // on purpose: money.test.js is where the SELECT itself is pinned.
    [/SELECT user_id, .*FROM bill_split_shares/, () => ({ rows: existingShares })],
    [/INSERT INTO bill_splits/, () => ({ rows: [{ id: 7 }] })],
    // A payer change clears the former payer's artifact flag before the
    // DELETEs read the row; see the credit loop in routes/billing.js.
    [/UPDATE bill_split_shares SET settled_at = NULL, settled = false/, () => ({ rows: [], rowCount: 1 })],
    [/DELETE FROM bill_split_shares/, () => ({ rows: [] })],
    [/UPDATE bill_split_shares SET amount/, () => ({ rows: [], rowCount: 1 })],
    [/INSERT INTO bill_split_shares/, () => ({ rows: [] })],
    [/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status/, () => ({ rows: members.map((m) => ({ user_id: m.id })) })],
    noBlocks,
  ];
}

const THREE = [{ id: 1, name: 'Ava' }, { id: 2, name: 'Ben' }, { id: 3, name: 'Cy' }];

test('an equal split that does not divide evenly still sums to the total, to the cent', async () => {
  scriptCreate(THREE);
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 100, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);

  const shares = res.body.bill.shares;
  const cents = shares.reduce((sum, s) => sum + Math.round(s.amount * 100), 0);
  assert.strictEqual(cents, 10000, `three ways on $100 came to ${cents} cents`);
  // The leftover is deterministic and bounded: lowest user id carries it, and
  // no share is more than a cent above the even split.
  assert.deepStrictEqual(shares.map((s) => s.amount), [33.34, 33.33, 33.33]);
});

test('the same holds once a tip is folded in', async () => {
  scriptCreate(THREE);
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 87.65, tipPercent: 18 });
  assert.strictEqual(res.status, 201, res.text);

  const total = res.body.bill.totalWithTip;
  const cents = res.body.bill.shares.reduce((sum, s) => sum + Math.round(s.amount * 100), 0);
  assert.strictEqual(cents, Math.round(total * 100), `shares came to ${cents} against a total of ${total}`);
});

test('a one-member bill gives that member the whole total and nothing is stranded', async () => {
  scriptCreate([{ id: 1, name: 'Ava' }]);
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 41.67, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [41.67]);
  // And they are the payer, so the sheet does not tell them they owe themselves.
  assert.strictEqual(res.body.bill.shares[0].settled, true);
});

test('custom shares that do not add up are refused rather than absorbed by the payer', async () => {
  scriptCreate(THREE);
  const res = await call('POST', '/api/billing/42/create', {
    totalAmount: 100,
    tipPercent: 0,
    splitType: 'custom',
    customShares: [{ userId: 1, amount: 30 }, { userId: 2, amount: 30 }, { userId: 3, amount: 30 }],
  });
  assert.strictEqual(res.status, 400, res.text);
  assert.match(res.body.error, /add up to \$100\.00/);
});

test('a member who has left the flock is not on the new split at all', async () => {
  // The roster is read at create time from accepted members only, so a rewrite after
  // somebody leaves divides between the people still there.
  scriptCreate([{ id: 1, name: 'Ava' }, { id: 2, name: 'Ben' }]);
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 60, tipPercent: 0 });
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.userId), [1, 2]);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [30, 30]);
});

test('what a member who left already paid comes off the total, so the sheet still sums', async () => {
  // The four friends from the note at the DELETE in routes/billing.js, walked as they
  // lived it.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate([{ id: 1, name: 'Ava' }, { id: 3, name: 'Carol' }, { id: 4, name: 'Dave' }], {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '25.00' },
      { user_id: 2, committed: false, settled: true, settled_at: new Date(), amount: '25.00' }, // Bob: paid, gone
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '25.00' },
      { user_id: 4, committed: false, settled: false, settled_at: null, amount: '25.00' },
    ],
  });

  const res = await call('POST', '/api/billing/42/create', { totalAmount: 120, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);

  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.userId), [1, 3, 4]);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [31.67, 31.67, 31.66],
    'the three who are left were divided the whole $120 as though Bob had paid nothing');

  // The SUM is the assertion, over every row the bill still has: the three
  // rewritten shares plus Bob's retained $25.
  const cents = res.body.bill.shares.reduce((sum, s) => sum + Math.round(s.amount * 100), 0) + 2500;
  assert.strictEqual(cents, 12000, `the bill's rows come to ${cents} cents against a $120 total`);
});

// The payer's own row is settled because they paid the venue, not because they paid
// anybody back.
test('a payer who leaves themselves off a re-posted split is not counted as having paid into it', async () => {
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1, had_payer: true, quarantined: false },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' },
      { user_id: 2, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
    ],
  });

  const res = await call('POST', '/api/billing/42/create', {
    totalAmount: 90, tipPercent: 0, splitType: 'custom',
    customShares: [{ userId: 2, amount: 45 }, { userId: 3, amount: 45 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => [s.userId, s.amount]), [[2, 45], [3, 45]]);

  // Her row loses its artifact flag before the DELETE that keeps settled rows,
  // so it goes with the rewrite instead of surviving beside the new split.
  const clear = log.findIndex((q) => /UPDATE bill_split_shares SET settled_at = NULL, settled = false, paid_amount = 0/.test(q.sql));
  const keepSettled = log.findIndex((q) => /DELETE FROM bill_split_shares WHERE bill_id = \$1 AND user_id <> ALL/.test(q.sql));
  assert.ok(clear >= 0, 'the payer\'s own row kept its settled flag');
  assert.deepStrictEqual(log[clear].params, [7, 1]);
  assert.ok(clear < keepSettled, 'the flag was cleared after the DELETE that reads it');
});

// A $0 share (the designated driver) owes nothing.
test('a $0 custom share is square from the start, and nobody is told they owe $0.00', async () => {
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE);
  const res = await call('POST', '/api/billing/42/create', {
    totalAmount: 100, tipPercent: 0, splitType: 'custom',
    customShares: [{ userId: 1, amount: 60 }, { userId: 2, amount: 40 }, { userId: 3, amount: 0 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  const cy = res.body.bill.shares.find((s) => s.userId === 3);
  assert.strictEqual(cy.settled, true);
  assert.strictEqual(cy.outstanding, 0);
  const insert = log.find((q) => /INSERT INTO bill_split_shares/.test(q.sql) && q.params[1] === 3);
  assert.strictEqual(insert.params[4], true, 'the $0 row was stored as owing');
  await drain();
  assert.deepStrictEqual(pushCalls.map((p) => p.userId), [2], 'only the person who owes money is told they do');
});

test('a settled $0 share is not a payment: the payer can still change, and it is not kept as paid', async () => {
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1, had_payer: true, quarantined: false },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '60.00', paid_amount: '0.00' },
      { user_id: 2, committed: false, settled: false, settled_at: null, amount: '40.00', paid_amount: '0.00' },
      { user_id: 3, committed: false, settled: true, settled_at: new Date(), amount: '0.00', paid_amount: '0.00' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', {
    totalAmount: 100, tipPercent: 0, splitType: 'custom', paidBy: 2,
    customShares: [{ userId: 1, amount: 50 }, { userId: 2, amount: 50 }],
  });
  assert.notStrictEqual(res.body && res.body.code, 'PAYMENTS_RECORDED', res.text);
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.userId).sort(), [1, 2]);
  const keep = log.find((q) => /DELETE FROM bill_split_shares\s+WHERE bill_id = \$1 AND user_id <> ALL/.test(q.sql));
  assert.match(keep.sql, /\(settled = false OR amount = 0\) AND paid_amount = 0/);
});

test('a quarantined bill is never rewritten, and its shares are not even read', async () => {
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate([{ id: 1, name: 'Ava' }, { id: 3, name: 'Carol' }], {
    existingBill: { id: 7, paid_by: 1, quarantined: true },
    existingShares: [
      { user_id: 2, committed: true, settled: true, settled_at: new Date(), amount: '47.13' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 120, tipPercent: 0 });
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.code, 'BILL_QUARANTINED');
  assert.ok(!/\$|47\.13/.test(res.body.error), res.text);
  assert.ok(!log.some((q) => /FROM bill_split_shares/.test(q.sql)), 'the shares were read');
  assert.ok(!log.some((q) => /INSERT INTO|DELETE FROM|UPDATE bill_split/.test(q.sql)), 'a refused edit wrote something');
  assert.ok(log.some((q) => /^ROLLBACK/.test(q.sql)));
});

test('the push after an upward edit names what is still owed, not the new share', async () => {
  // "You owe Ava $100.00" to somebody who had paid $30 is the sentence that
  // had Ben paying $130 for a $100 share.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' },
      { user_id: 2, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
    ],
  });

  const res = await call('POST', '/api/billing/42/create', { totalAmount: 300, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  await drain();

  const toBen = pushCalls.find((p) => Number(p.userId) === 2 && p.data.type === 'bill_created');
  assert.ok(toBen, 'Ben owes $70 more and was not told the bill moved');
  assert.match(toBen.body, /\$70\.00/, `the push asks for the wrong figure: ${toBen.body}`);
  assert.ok(!/\$100\.00/.test(toBen.body), `the push asks for the whole share: ${toBen.body}`);
  const toCy = pushCalls.find((p) => Number(p.userId) === 3 && p.data.type === 'bill_created');
  assert.match(toCy.body, /\$100\.00/, 'Cy paid nothing and owes the whole share');
});

test('GET /:flockId shows the credit and what is still owed on every share', async () => {
  // The sheet after a refresh has to say the same thing the 201 body said,
  // or the $30 credit exists only until the app is reopened.
  handlers = [
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
      rows: [{
        id: 7, flock_id: 42, total_amount: '300.00', tip_percent: '0.0',
        split_type: 'equal', paid_by: 1, payer_name: 'Ava', created_at: 'now',
      }],
    })],
    [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({
      rows: [
        { user_id: 1, name: 'Ava', amount: '100.00', paid_amount: '0.00', committed: false, settled: true, settled_at: 'now' },
        { user_id: 2, name: 'Ben', amount: '100.00', paid_amount: '30.00', committed: false, settled: false, settled_at: null },
        { user_id: 3, name: 'Cy', amount: '20.00', paid_amount: '50.00', committed: false, settled: true, settled_at: 'then' },
      ],
    })],
    noBlocks,
  ];

  const res = await call('GET', '/api/billing/42');
  assert.strictEqual(res.status, 200, res.text);
  const by = Object.fromEntries(res.body.bill.shares.map((s) => [s.userId, s]));
  assert.strictEqual(by[2].paidAmount, 30);
  assert.strictEqual(by[2].outstanding, 70);
  assert.strictEqual(by[3].paidAmount, 50, 'the overpayment is the record of what Cy is owed back');
  assert.strictEqual(by[3].outstanding, 0);
  assert.strictEqual(by[1].outstanding, 0);
  assert.strictEqual(res.body.bill.fullySettled, false);
});

test('GET /:flockId sends a quarantined bill as who is on it and nothing more, to every member alike', async () => {
  // Names and the payer are not figures.
  const shares = [
    { user_id: 1, name: 'Ava', amount: '30.00', paid_amount: '0.00', committed: false, settled: true, settled_at: 'now' },
    { user_id: 2, name: 'Ben', amount: '30.00', paid_amount: '0.00', committed: false, settled: false, settled_at: null },
    { user_id: 3, name: 'Cy', amount: '47.13', paid_amount: '0.00', committed: true, settled: true, settled_at: 'then' },
  ];
  for (const viewer of [1, 2, 3]) {
    CURRENT_USER = { id: viewer, name: ['Ava', 'Ben', 'Cy'][viewer - 1], role: 'user' };
    handlers = [
      [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
      [/SELECT bs\.\*, u\.name AS payer_name/, () => ({
        rows: [{
          id: 7, flock_id: 42, total_amount: '107.13', tip_percent: '15.0', split_type: 'custom',
          paid_by: 1, had_payer: true, quarantined: true, payer_name: 'Ava', created_at: '2026-08-20',
        }],
      })],
      [/SELECT bss\.\*, u\.name, \(u\.is_banned IS TRUE\) AS holder_banned FROM bill_split_shares/, () => ({ rows: shares })],
      noBlocks,
    ];
    const res = await call('GET', '/api/billing/42');
    assert.strictEqual(res.status, 200, res.text);
    const b = res.body.bill;
    assert.strictEqual(b.quarantined, true);
    assert.deepStrictEqual(
      [b.totalAmount, b.totalWithTip, b.tipPercent, b.splitType, b.fullySettled, b.settledCount, b.shareCount],
      [null, null, null, null, null, null, null]
    );
    assert.deepStrictEqual(b.shares.map((s) => s.name), ['Ava', 'Ben', 'Cy']);
    for (const s of b.shares) {
      assert.deepStrictEqual([s.amount, s.paidAmount, s.outstanding, s.committed, s.settled, s.settledAt],
        [null, null, null, null, null, null], `viewer ${viewer} read ${s.name}'s row`);
    }
    assert.deepStrictEqual(b.paidBy, { id: 1, name: 'Ava' });
    assert.ok(!/47\.13|107\.13|"settled":true/.test(res.text), res.text);
    assert.ok(!log.some((q) => /AS shown/.test(q.sql)), 'the budget was asked about a quarantined bill');
  }
});

test('the 201 body and the bill_created payload carry the three tallies GET carries', async () => {
  // Fails without the fix: all three fields are undefined on both the body and the
  // payload.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE);
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 90, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  assert.strictEqual(res.body.bill.shareCount, 3);
  assert.strictEqual(res.body.bill.settledCount, 1, 'the payer is settled as an artifact of having paid the venue');
  assert.strictEqual(res.body.bill.fullySettled, false);
  await drain();

  const toBen = emits.find((e) => e.event === 'bill_created' && e.room === 'user:2');
  assert.ok(toBen, 'Ben was not sent the bill');
  assert.strictEqual(toBen.payload.bill.shareCount, 3);
  assert.strictEqual(toBen.payload.bill.settledCount, 1);
  assert.strictEqual(toBen.payload.bill.fullySettled, false);
});

test('the tallies range over the rows kept for people who paid and left', async () => {
  // His row stays, settled, and is not in the roster the sheet lists, so a count over
  // `shares` alone would say 3 rows with 1 settled while GET says 4 with 2.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate([{ id: 1, name: 'Ava' }, { id: 3, name: 'Carol' }, { id: 4, name: 'Dave' }], {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '25.00' },
      { user_id: 2, committed: false, settled: true, settled_at: new Date(), amount: '25.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '25.00' },
      { user_id: 4, committed: false, settled: false, settled_at: null, amount: '25.00' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 120, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  assert.strictEqual(res.body.bill.shares.length, 3, 'Bob is not on the roster the sheet lists');
  assert.strictEqual(res.body.bill.shareCount, 4, 'but his retained row is a row on the bill');
  assert.strictEqual(res.body.bill.settledCount, 2, 'Ava as payer, Bob by his payment');
  assert.strictEqual(res.body.bill.fullySettled, false);
});

test('fullySettled on the 201 body is true only when every row is covered', async () => {
  // Three people paid $30 each, then the payer corrects the bill DOWN to $60.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' },
      { user_id: 2, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '30.00' },
      { user_id: 3, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '30.00' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 60, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  assert.ok(res.body.bill.shares.every((s) => s.settled), res.text);
  assert.strictEqual(res.body.bill.shareCount, 3);
  assert.strictEqual(res.body.bill.settledCount, 3);
  assert.strictEqual(res.body.bill.fullySettled, true);
});


test('no string in the bill route claims Flock handled, held or verified money', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'billing.js'), 'utf8');
  // Comments are stripped FIRST, so the reasoning that describes these bugs is
  // free to quote the words the strings themselves may not use.
  const code = src.replace(/^\s*\/\/.*$/gm, '');
  const strings = (code.match(/'[^'\n]*'|`[^`]*`|"[^"\n]*"/g) || []).join('\n');
  const banned = [
    /payment (received|processed|confirmed|complete)/i,
    /we (received|processed|collected|hold|holds|verified) your/i,
    /transaction (complete|successful)/i,
    /\bguarantee(d|s)?\b/i,
    /\brefund(ed|s)?\b/i,
    /you got paid back/i,
    /flock (has )?(paid|charged|collected)/i,
  ];
  for (const re of banned) {
    assert.ok(!re.test(strings), `a bill string implies Flock handled the money: ${re}`);
  }
});

test('the paid-back notification reports a claim and names who made it', async () => {
  scriptSettle({ updated: true });
  await call('POST', '/api/billing/42/settle');
  await drain();

  const paid = pushCalls.find((p) => p.data.type === 'bill_settled');
  assert.match(paid.body, /says they paid you/i, 'the server knows a claim was made, not that money moved');
  assert.match(paid.body, /check your payment app/i, 'the payer is the only one who can confirm it');
  assert.ok(/\$12\.50/.test(paid.body), 'and the figure they have to check against is in it');
});

test('a settle on a quarantined bill is refused before anything says whether the share was settled, and nobody is told', async () => {
  scriptSettle({ updated: false });
  handlers = handlers.map(([re, fn]) => (String(re) === String(/SELECT bss\.settled, bs\.paid_by/)
    ? [re, () => ({ rows: [{ settled: true, paid_by: 2, quarantined: true }] })]
    : [re, fn]));
  const res = await call('POST', '/api/billing/42/settle');
  await drain();
  assert.strictEqual(res.status, 409, res.text);
  assert.strictEqual(res.body.code, 'BILL_QUARANTINED');
  assert.ok(!('alreadySettled' in res.body), res.text);
  assert.strictEqual(pushCalls.filter((p) => p.data.type === 'bill_settled').length, 0);
  const update = log.find((q) => /UPDATE bill_split_shares SET settled = true/.test(q.sql));
  assert.match(update.sql, /quarantined IS NOT TRUE/, 'the UPDATE itself refuses a quarantined bill');
});

test('the settle-up refusals point at the way out instead of stopping dead', async () => {
  // Every 4xx a person can meet while trying to pay somebody names what to do next.
  scriptPayerlessBill();
  const links = await call('GET', '/api/billing/42/payment-links');
  assert.match(links.body.error, /add the bill again with who paid/i);

  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT id FROM bill_splits WHERE flock_id/, () => ({ rows: [{ id: 7 }] })],
    [/UPDATE bill_split_shares SET settled = true/, () => ({ rows: [] })],
    [/SELECT bss\.settled, bs\.paid_by/, () => ({ rows: [{ settled: false, paid_by: null }] })],
  ];
  const settleRes = await call('POST', '/api/billing/42/settle');
  assert.match(settleRes.body.error, /add the bill again with who paid/i);
});


test('a non-member reads nothing and settles nothing', async () => {
  for (const [method, route] of [
    ['GET', '/api/billing/42'],
    ['POST', '/api/billing/42/settle'],
    ['POST', '/api/billing/42/unsettle'],
    ['GET', '/api/billing/42/payment-links'],
    ['GET', '/api/billing/42/venmo-link'],
    ['POST', '/api/billing/42/create'],
    ['POST', '/api/billing/42/ghost-commit'],
  ]) {
    handlers = [
      [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, noMember],
      // The refusal is a ROLLBACK and then the 403, and the lock is what has to be
      // answered for the refusal to be reached.
      [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    ];
    const res = await call(method, route, method === 'POST' && route.endsWith('create') ? { totalAmount: 10 } : undefined);
    assert.strictEqual(res.status, 403, `${method} ${route} answered ${res.status}: ${res.text}`);
    assert.ok(!log.some((q) => /^(INSERT|UPDATE|DELETE)/.test(q.sql)), `${method} ${route} wrote something for a non-member`);
  }
});

test('nobody can settle or unsettle on behalf of anybody else', async () => {
  // Neither route reads a target user from the request.
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'billing.js'), 'utf8');
  for (const marker of ["router.post('/:flockId/settle'", "router.post('/:flockId/unsettle'"]) {
    const start = src.indexOf(marker);
    assert.ok(start > 0, `${marker} is gone`);
    const body = src.slice(start, src.indexOf('\n);', start));
    assert.ok(!/req\.body\.userId|body\('userId'\)|req\.params\.userId/.test(body),
      `${marker} reads a target user from the request`);
    assert.ok(/const userId = req\.user\.id/.test(body), `${marker} must settle the caller's own share`);
  }
});

test('the settle and unsettle routes are ignored when the caller sends a body', async () => {
  // Sending {"userId": 2} must not reach a column. Same script as the ordinary
  // settle, so anything the body changed would show up in the parameters.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptSettle({ updated: true });
  await call('POST', '/api/billing/42/settle', { userId: 2, settled: true, amount: 0 });
  const upd = log.find((q) => /UPDATE bill_split_shares SET settled = true/.test(q.sql));
  assert.deepStrictEqual(upd.params, [7, 1], 'the bill id and the CALLER, nothing off the body');
});



test('a payer change reads the former payer as unsettled and keeps the money they carried', async () => {
  // Now Ben takes the bill back.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '10.00' },
      { user_id: 2, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 90, tipPercent: 0, paidBy: 2 });
  assert.strictEqual(res.status, 201, res.text);
  const ava = res.body.bill.shares.find((s) => s.userId === 1);
  assert.strictEqual(ava.settled, false, 'the former payer owes the new one');
  assert.strictEqual(ava.paidAmount, 10, 'what she paid before she was payer rides across');
  assert.strictEqual(ava.outstanding, 20);
  // The DB write agrees: paid_amount is the seventh INSERT parameter.
  const row = log.find((q) => /INSERT INTO bill_split_shares/.test(q.sql) && q.params[1] === 1);
  assert.strictEqual(Number(row.params[6]), 10);
  // And the flag was cleared on her row before the DELETEs looked at it.
  const clear = log.findIndex((q) => /SET settled_at = NULL, settled = false/.test(q.sql));
  const del = log.findIndex((q) => /DELETE FROM bill_split_shares/.test(q.sql));
  assert.ok(clear >= 0, 'the artifact flag must be cleared on the former payer\'s row');
  assert.deepStrictEqual(log[clear].params, [7, 1]);
  assert.ok(clear < del, 'the clear has to land before the DELETE that reads the flag');
});

test('a former payer left off a custom split does not survive on the artifact flag', async () => {
  // Fails without the fix: shareCount 3 (retained) or, before the counting, no clear at
  // all.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' },
      { user_id: 2, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '30.00', paid_amount: '0.00' },
    ],
  });
  const res = await call('POST', '/api/billing/42/create', {
    totalAmount: 90, tipPercent: 0, paidBy: 2, splitType: 'custom',
    customShares: [{ userId: 2, amount: 45 }, { userId: 3, amount: 45 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.userId).sort(), [2, 3]);
  assert.strictEqual(res.body.bill.shareCount, 2, 'the former payer\'s worthless row is not a row on the bill');
  assert.strictEqual(res.body.bill.settledCount, 1, 'Ben as payer, nobody else');
  assert.ok(log.some((q) => /SET settled_at = NULL, settled = false/.test(q.sql) && q.params[1] === 1));
  assert.ok(!log.some((q) => /UPDATE bill_split_shares SET amount/.test(q.sql)), 'nothing to restate: she carried no credit');
});

test('a payer who stays the payer is not touched by the clear', async () => {
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptCreate(THREE, {
    existingBill: { id: 7, paid_by: 1 },
    existingShares: [{ user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00', paid_amount: '0.00' }],
  });
  const res = await call('POST', '/api/billing/42/create', { totalAmount: 90, tipPercent: 0 });
  assert.strictEqual(res.status, 201, res.text);
  assert.ok(!log.some((q) => /SET settled_at = NULL, settled = false/.test(q.sql)));
});

test('unsettle reads membership and the payer under the lock, on the writing connection', async () => {
  // Fails without the fix: the membership SELECT is logged before the lock.
  scriptUnsettle();
  const res = await call('POST', '/api/billing/42/unsettle');
  assert.strictEqual(res.status, 200, res.text);
  const first = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = first(/^BEGIN/);
  const lock = first(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const member = first(/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/);
  const bill = first(/SELECT id, paid_by\b.*FROM bill_splits/);
  const update = first(/UPDATE bill_split_shares SET settled = false/);
  assert.ok(begin >= 0 && begin < lock, 'the lock is taken inside the transaction');
  assert.ok(lock < member, 'membership is read after the lock');
  assert.ok(lock < bill, 'the payer is read after the lock');
  assert.ok(bill < update);
});

test('the settle and unsettle responses carry the tally, and bill_tally reaches every member', async () => {
  scriptSettle({ updated: true });
  const settle = await call('POST', '/api/billing/42/settle');
  await drain();
  assert.strictEqual(settle.status, 200, settle.text);
  assert.deepStrictEqual(
    { shareCount: settle.body.shareCount, settledCount: settle.body.settledCount, fullySettled: settle.body.fullySettled },
    { shareCount: 2, settledCount: 2, fullySettled: true }
  );
  const tallies = emits.filter((e) => e.event === 'bill_tally');
  assert.deepStrictEqual(tallies.map((e) => e.room).sort(), ['user:1', 'user:2']);
  for (const t of tallies) {
    assert.deepStrictEqual(t.payload, { flockId: 42, shareCount: 2, settledCount: 2, fullySettled: true });
    assert.ok(!('userId' in t.payload) && !('userName' in t.payload), 'the tally names nobody, which is why it is unfiltered');
  }

  emits = [];
  scriptUnsettle();
  const unsettle = await call('POST', '/api/billing/42/unsettle');
  await drain();
  assert.strictEqual(unsettle.status, 200, unsettle.text);
  assert.strictEqual(unsettle.body.settled, false);
  assert.deepStrictEqual(
    { shareCount: unsettle.body.shareCount, settledCount: unsettle.body.settledCount, fullySettled: unsettle.body.fullySettled },
    { shareCount: 2, settledCount: 1, fullySettled: false }
  );
  assert.strictEqual(emits.filter((e) => e.event === 'bill_tally').length, 2);
});

test('ghost-commit reads membership, mode, threshold and count after the lock', async () => {
  // Every one of those reads ran on the pool before BEGIN.
  CURRENT_USER = { id: 2, name: 'Ben', role: 'user' };
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, isMember],
    [/SELECT budget_ceiling, budget_locked, status, ghost_mode_enabled FROM flocks/,
      () => ({ rows: [{ budget_ceiling: 30, budget_locked: true, status: 'confirmed', ghost_mode_enabled: true }] })],
    [/COUNT\(\*\)::int AS n FROM/, () => ({ rows: [{ n: 3 }] })],
    [/SELECT COUNT\(\*\) AS count FROM flock_members/, () => ({ rows: [{ count: '3' }] })],
    [/SELECT id, paid_by\b.*FROM bill_splits/, () => ({ rows: [] })],
    [/INSERT INTO bill_splits/, () => ({ rows: [{ id: 7, paid_by: null }] })],
    [/INSERT INTO bill_split_shares/, () => ({ rows: [] })],
    [/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status/, () => ({ rows: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }] })],
    noBlocks,
  ];
  const res = await call('POST', '/api/billing/42/ghost-commit');
  assert.strictEqual(res.status, 200, res.text);
  const first = (re) => log.findIndex((q) => re.test(q.sql));
  const begin = first(/^BEGIN/);
  const lock = first(/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/);
  const reads = [
    first(/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/),
    first(/SELECT budget_ceiling, budget_locked/),
    first(/COUNT\(\*\)::int AS n FROM/),
    first(/SELECT COUNT\(\*\) AS count FROM flock_members/),
  ];
  const insert = first(/INSERT INTO bill_split_shares/);
  const commit = first(/^COMMIT/);
  assert.ok(begin >= 0 && begin < lock);
  for (const r of reads) assert.ok(r > lock && r < insert, `a read ran outside the lock: ${JSON.stringify(reads)} lock=${lock}`);
  assert.ok(insert < commit);
});

test('a ghost-commit refused after the lock rolls the transaction back', async () => {
  CURRENT_USER = { id: 2, name: 'Ben', role: 'user' };
  handlers = [
    [/SELECT id FROM flocks WHERE id = \$1 FOR UPDATE/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, noMember],
  ];
  const res = await call('POST', '/api/billing/42/ghost-commit');
  assert.strictEqual(res.status, 403, res.text);
  assert.ok(log.some((q) => /^ROLLBACK/.test(q.sql)), 'a refusal inside the transaction must roll it back');
  assert.ok(!log.some((q) => /^COMMIT/.test(q.sql)));
});
