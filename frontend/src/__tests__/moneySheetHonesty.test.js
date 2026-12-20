// What the budget pill and the bill sheet said that was not so, from the
// budget-and-bill trace of 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a bill with no payer says so and offers no way to pay nobody', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/\? 'Nobody has paid yet'/);
  expect(chat).toMatch(/`Estimated share: \$\$\{shellFigure\.toFixed\(2\)\} each`/);
  expect((chat.match(/billSplit\.hasPayer !== false && billSplit\.shares\?\.find/g) || []).length).toBe(2);
  expect(chat).not.toMatch(/Paid by \{billSplit\.paidBy\?\.name \|\| 'Unknown'\}/);
});

test('settled-ness is read live, not from a snapshot that stops moving', () => {
  const chat = read('screens/ChatDetail.js');
  // WAS the three server fields behind a `??` fallback, in three places.
  expect(chat).toMatch(/const billTally = \(bill\) => \{/);
  // The visible array is one input; the server's tally is the other.
  expect(chat).toMatch(/const visibleSettled = shares\.filter\(\(sh\) => sh\.settled\)\.length;/);
  expect(chat).toMatch(/Math\.max\(visibleSettled, Number\(bill\?\.settledCount\) \|\| 0\)/);
  // The flip goes on again because a bill re-read can land mid-request
  // (billRowAfterReread.test.js).
  expect(chat).toMatch(/setMyShare\(paid, tallyOf\(settled\)\);/);
  expect(chat).toMatch(/setMyShare\(unpaid, tallyOf\(unsettled\)\);/);
  expect(chat).toMatch(/const setMyShare = \(patch, tally = \{\}\) => setBillSplit\(prev => \{[\s\S]{0,180}\.\.\.tally,/);
  expect(chat).toMatch(/settled: false, settledAt: null, outstanding: owedOn\(s\)/);
  const app = read('App.js');
  expect(app).toMatch(/onBillTally\(\(data\) => \{/);
  expect(app).toMatch(/settled: false, settledAt: null, outstanding: owedOn\(s\)/);
  expect(chat).toMatch(/const billBar = billTally\(billSplit\);/);
  // The number is here so the assertion cannot quietly pass on zero readers the day
  // somebody deletes the last one.
  expect((chat.match(/billBar\.all/g) || []).length).toBe(3);
  expect(chat).not.toMatch(/billSplit\.shares\?\.every\(s => s\.settled\)/);
  expect(chat).not.toMatch(/billSplit\.fullySettled \?\? billSplit\.shares\?\.every/);
  // And a withheld total is dropped rather than printed as $undefined.
  expect(chat).toMatch(/typeof billSplit\.totalWithTip === 'number' \?/);
});

test('the bill form opens over a payerless shell, which is the state it is for', () => {
  const chat = read('screens/ChatDetail.js');
  // A ghost commit creates a real bill_splits row with paid_by NULL.
  expect(chat).toMatch(/const billSplitIsShell = !!billSplit && billSplit\.hasPayer === false && !billSplitQuarantined;/);
  expect(chat).toMatch(/\{showCreateBill && \(!billSplit \|\| billSplitIsShell\) && \(/);
  expect(chat).toMatch(/\{!moneyError && !hasBudget && !showCreateBill && \(!billSplit \|\| billSplitIsShell\) && \(/);
  // And the estimate steps aside while the real total is being typed.
  expect(chat).toMatch(/\{billSplit && !\(showCreateBill && billSplitIsShell\) && \(/);
});

test('the header pill has words for a closed budget', () => {
  expect(read('screens/ChatDetail.js')).toMatch(/Budget closed · no group number to show/);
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

test('a settled share does not survive being asked for more money', () => {
  const billing = backend('billing.js');
  expect(billing).toMatch(/const existingPaidCents = new Map\(\);/);
  expect(billing).toMatch(/if \(paidCents > 0\) existingPaidCents\.set\(row\.user_id, paidCents\);/);
  expect(billing).toMatch(/const coveredByCredit = carriedCents > 0 && carriedCents >= newCents;/);
  // A $0 share owes nothing, so it is square from the start too;
  // only a share the credit does not cover, with money on it, is left owing.
  expect(billing).toMatch(/const owesNothing = !isPayer && !coveredByCredit && newCents === 0;/);
  expect(billing).toMatch(/share\.settled = isPayer \|\| coveredByCredit \|\| owesNothing;/);
  expect(billing).toMatch(/share\.paidAmount = carriedCents \/ 100;/);
  expect(billing).toMatch(/share\.outstanding = share\.settled \? 0 : \(newCents - carriedCents\) \/ 100;/);
  // And the sheet reads the two figures rather than the whole share.
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/const shareFigure = \(s, withheldWords = HIDDEN_FIGURE\) => \{/);
  expect(chat).toMatch(/Settle Up\{settleUpFigure\(billSplit, authUser\?\.id\)\}/);
});

test('a closed budget cannot be reminded about', () => {
  const budget = backend('budget.js');
  // status rides along since a finished plan is refused too (FLOCK_CLOSED).
  expect(budget).toMatch(/SELECT creator_id, name, budget_enabled, budget_locked, status FROM flocks WHERE id = \$1/);
  expect(budget).toMatch(/The budget is closed, so there is nothing left to remind anyone about/);
  expect(budget).toMatch(/This plan is finished, so there is nothing to remind anyone about/);
});
