// What the budget pill and the bill sheet said that was not so, from the
// budget-and-bill trace of 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');

const React = require('react');
const { render, screen } = require('@testing-library/react');
const ChatDetail = require('../screens/ChatDetail').default;
const { chatDefaults } = require('./helpers/screenProps.cjs');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a bill with no payer says so and offers no way to pay nobody', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/\? 'Nobody has paid yet'/);
  expect(chat).toMatch(/`Estimated share: \$\$\{shellFigure\.toFixed\(2\)\} each`/);
  expect((chat.match(/billSplit\.hasPayer !== false && billSplit\.shares\?\.find/g) || []).length).toBe(2);
  expect(chat).not.toMatch(/Paid by \{billSplit\.paidBy\?\.name \|\| 'Unknown'\}/);
});

// The money listeners of App.js, run against a socket that only keeps what it is handed.
function moneyListeners(bill) {
  const app = read('App.js').replace(/\r\n/g, '\n');
  const from = app.indexOf('    const unsubBudget = onBudgetUpdated((data) => {');
  const to = app.indexOf('\n  }, [selectedFlockId, showToast, loadMoneyState]);', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const body = app.slice(from, to);
  const heard = {};
  const state = { bill };
  const scope = {
    selectedFlockId: 5,
    meRef: { current: { id: 9 } },
    setFlocks: () => {},
    setBillSplit: (next) => { state.bill = next(state.bill); },
    owedOn: jest.requireActual('../lib/billShares').owedOn,
  };
  for (const name of new Set(body.match(/\bon[A-Z]\w+(?=\(\(data\) => \{)/g))) {
    scope[name] = (fn) => { heard[name] = fn; return () => {}; };
  }
  new Function(...Object.keys(scope), body)(...Object.values(scope));
  return { heard, state };
}

test('settled-ness is read live, not from a snapshot that stops moving', () => {
  const { heard, state } = moneyListeners({ shareCount: 3, settledCount: 0, fullySettled: false, shares: [] });
  heard.onBillTally({ flockId: 5, shareCount: 3, settledCount: 2, fullySettled: false });
  expect(state.bill).toMatchObject({ shareCount: 3, settledCount: 2, fullySettled: false });
  heard.onBillTally({ flockId: 6, shareCount: 3, settledCount: 3, fullySettled: true });
  expect(state.bill.settledCount).toBe(2);
});

test('a payment taken back is owed again', () => {
  const paid = { userId: 3, amount: 40, paidAmount: 0, settled: true, settledAt: 'then', outstanding: 0 };
  const { heard, state } = moneyListeners({ shares: [paid] });
  heard.onShareUnsettled({ flockId: 5, userId: 3 });
  expect(state.bill.shares[0]).toMatchObject({ settled: false, settledAt: null, outstanding: 40 });
});

test('the estimate steps aside while the real total is being typed', () => {
  const flock = { id: 1, name: 'Friday', creatorId: 1, status: 'confirmed', members: [], messages: [], memberCount: 3 };
  const billSplit = { id: 7, flockId: 1, hasPayer: false, paidBy: { id: null, name: null }, totalAmount: 120, totalWithTip: 120, shares: [{ userId: 9, name: 'Jay', amount: 40, outstanding: 40 }] };
  const sheet = (over) => React.createElement(ChatDetail, { ...chatDefaults(), getSelectedFlock: () => flock, showChatPool: true, billSplit, ...over });
  const { rerender } = render(sheet());
  expect(screen.getByText('Estimated share: $40.00 each')).toBeTruthy();
  rerender(sheet({ showCreateBill: true }));
  expect(screen.getByText('Who paid?')).toBeTruthy();
  expect(screen.queryByText(/Estimated share: /)).toBeNull();
});

test('a ghost commit re-reads the bill, the 409 speaks, and the two toasts say what happened', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/await ghostCommit\(selectedFlockId\);\s*[\s\S]{0,300}?const d = await getBillSplit\(selectedFlockId\); if \(chatStillOn\(selectedFlockId\)\) setBillSplit\(d\.bill\);/);
  // The server's sentence when it wrote one for people, the plain fallback
  // otherwise (services/api.js userMessage).
  expect(chat).toMatch(/showToast\(userMessage\(err, 'Could not load payment links\./);
  expect(chat).toMatch(/'Nobody left to remind'/);
  expect(chat).toMatch(/Skipped\. You will not count toward the group number\./);
});

test('the reconnect catch-up re-reads the money state of the open chat', () => {
  const app = read('App.js');
  expect(app).toMatch(/const loadMoneyState = useCallback\(\(flockId\) => \{/);
  // Votes and the roster ride along since 2026-09-04: both are socket-only
  // with no replay, so a pocketed phone came back to a stale tally.
  expect(app).toMatch(/read = \(anchor\) => \{ loadFlockMessages\(flockId, \{ keepOlder: true, anchor \}\); loadMoneyState\(flockId\); loadFlockVotes\(flockId\); refreshFlockRoster\(flockId\); \};/);
});

// Backend source contracts read from here for the same reason
// attendanceAndReliabilityTruth reads them: the defect and the screen that shows it are
// one story.
const backend = (f) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', f), 'utf8');

test('a first ghost commit reaches every other sheet, not just the committer', () => {
  const app = read('App.js');
  // The commit CREATES a bill_split_shares row, so mapping over the rows this
  // client already holds cannot introduce it.
  expect(app).toMatch(/const known = \(prev\.shares \|\| \[\]\)\.some\(s => String\(s\.userId\) === String\(data\.userId\)\);/);
  expect(app).toMatch(/if \(!known\) \{\s*loadMoneyState\(selectedFlockId\);/);
});

test('two people committing in the same second both get an answer', () => {
  const billing = backend('billing.js');
  // bill_splits carries UNIQUE(flock_id) and this path takes no flock row lock,
  // and the "Lock in your share?" card appears for everyone at once.
  expect(billing).toMatch(/ON CONFLICT \(flock_id\) DO UPDATE SET flock_id = EXCLUDED\.flock_id\s*\n\s*RETURNING id, paid_by/);
  expect(billing).toMatch(/if \(newBill\.rows\[0\]\.paid_by !== null && newBill\.rows\[0\]\.paid_by !== undefined\) \{/);
});

test('a closed budget cannot be reminded about', () => {
  const budget = backend('budget.js');
  // status rides along since a finished plan is refused too (FLOCK_CLOSED).
  expect(budget).toMatch(/SELECT creator_id, name, budget_enabled, budget_locked, status FROM flocks WHERE id = \$1/);
  expect(budget).toMatch(/The budget is closed, so there is nothing left to remind anyone about/);
  expect(budget).toMatch(/This plan is finished, so there is nothing to remind anyone about/);
});
