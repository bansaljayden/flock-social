// What the budget pill and the bill sheet said that was not so, from the
// budget-and-bill trace of 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('a bill with no payer says so and offers no way to pay nobody', () => {
  const chat = read('screens/ChatDetail.js');
  // The shell says nobody has paid, and its one figure is labelled an
  // estimate in the heading it sits in (the explainer line under it went
  // with the app's fine print, 2026-11-28).
  expect(chat).toMatch(/\? 'Nobody has paid yet'/);
  expect(chat).toMatch(/`Estimated share: \$\$\{shellFigure\.toFixed\(2\)\} each`/);
  expect((chat.match(/billSplit\.hasPayer !== false && billSplit\.shares\?\.find/g) || []).length).toBe(2);
  expect(chat).not.toMatch(/Paid by \{billSplit\.paidBy\?\.name \|\| 'Unknown'\}/);
});

test('settled-ness is read live, not from a snapshot that stops moving', () => {
  const chat = read('screens/ChatDetail.js');
  // WAS the three server fields behind a `??` fallback, in three places. `??`
  // only falls back on null or undefined and the route always sends all three,
  // so after the first GET they were frozen: every settle path afterwards
  // rewrites `shares` and none of them touch those counts. The header bar read
  // "1/3 settled" beside its own green icon, which used the raw `shares` test
  // and was right, while the "Everyone's settled up" toast arrived.
  expect(chat).toMatch(/const billTally = \(bill\) => \{/);
  // The visible array is one input; the server's tally is the other. Round 2
  // of the adversarial audit (2026-09-05): the settled figure used to be the
  // visible array's own count against the server's all-row denominator, so a
  // hidden settled row was undercounted from the first render, and nothing
  // ever moved the counts for a viewer who had blocked the actor. Now the
  // server sends bill_tally to everyone after any settlement, the two
  // responses carry it, and the header takes the larger of the two sources.
  expect(chat).toMatch(/const visibleSettled = shares\.filter\(\(sh\) => sh\.settled\)\.length;/);
  expect(chat).toMatch(/Math\.max\(visibleSettled, Number\(bill\?\.settledCount\) \|\| 0\)/);
  // Both settle paths flip the caller's row on the tap and, once the server
  // answers, put the same flip back on with its tally, through the one row
  // writer (setMyShare), which spreads the tally over the bill. The flip goes
  // on again because a bill re-read can land mid-request
  // (billRowAfterReread.test.js).
  expect(chat).toMatch(/setMyShare\(paid, tallyOf\(settled\)\);/);
  expect(chat).toMatch(/setMyShare\(unpaid, tallyOf\(unsettled\)\);/);
  expect(chat).toMatch(/const setMyShare = \(patch, tally = \{\}\) => setBillSplit\(prev => \{[\s\S]{0,120}\.\.\.tally,/);
  expect(chat).toMatch(/settled: false, settledAt: null, outstanding: owedOn\(s\)/);
  const app = read('App.js');
  expect(app).toMatch(/onBillTally\(\(data\) => \{/);
  expect(app).toMatch(/settled: false, settledAt: null, outstanding: owedOn\(s\)/);
  expect(chat).toMatch(/const billBar = billTally\(billSplit\);/);
  // THREE readers, down from four on 2026-09-05. The pinned bill bar became a
  // 24pt header pill plus one BillCard in the stream, so the bar's own three
  // (its green ground, its icon and its sentence) collapsed into the pill's
  // two, and the panel's "All settled up" is the third.
  //
  // The count is not the point and never was: what this pins is that EVERY
  // reader takes the value live from billTally rather than from a snapshot
  // that stops moving. The number is here so the assertion cannot quietly pass
  // on zero readers the day somebody deletes the last one.
  expect((chat.match(/billBar\.all/g) || []).length).toBe(3);
  expect(chat).not.toMatch(/billSplit\.shares\?\.every\(s => s\.settled\)/);
  expect(chat).not.toMatch(/billSplit\.fullySettled \?\? billSplit\.shares\?\.every/);
  // And a withheld total is dropped rather than printed as $undefined.
  expect(chat).toMatch(/typeof billSplit\.totalWithTip === 'number' \?/);
});

test('the bill form opens over a payerless shell, which is the state it is for', () => {
  const chat = read('screens/ChatDetail.js');
  // A ghost commit creates a real bill_splits row with paid_by NULL. Gating the
  // form on `!billSplit` therefore shut it permanently at the first commit, and
  // ghost mode defaults on for any budget flock, so whoever actually paid had
  // nowhere in the app to post the bill the sheet was asking them for.
  // A quarantined bill (migration 089) is the one payerless bill it does not
  // open over: the server refuses to post over it.
  expect(chat).toMatch(/const billSplitIsShell = !!billSplit && billSplit\.hasPayer === false && !billSplitQuarantined;/);
  expect(chat).toMatch(/\{showCreateBill && \(!billSplit \|\| billSplitIsShell\) && \(/);
  // `!moneyError &&` leads it now: null also means "the read failed", and that
  // form rewrites a live bill through ON CONFLICT DO UPDATE, so it must not be
  // offered about a bill nobody has actually looked at.
  expect(chat).toMatch(/\{!moneyError && !hasBudget && !showCreateBill && \(!billSplit \|\| billSplitIsShell\) && \(/);
  // And the estimate steps aside while the real total is being typed.
  expect(chat).toMatch(/\{billSplit && !\(showCreateBill && billSplitIsShell\) && \(/);
});

test('the header pill has words for a closed budget', () => {
  expect(read('screens/ChatDetail.js')).toMatch(/Budget closed · no group number to show/);
});

test('a ghost commit re-reads the bill, the 409 speaks, and the two toasts say what happened', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/await ghostCommit\(selectedFlockId\);\s*[\s\S]{0,300}?const d = await getBillSplit\(selectedFlockId\); setBillSplit\(d\.bill\);/);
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

// ---------------------------------------------------------------------------
// The rest of the money trace, 2026-09-04. Backend source contracts read from
// here for the same reason attendanceAndReliabilityTruth reads them: the defect
// and the screen that shows it are one story.
// ---------------------------------------------------------------------------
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
  // Since migration 061 (commit ce06574) the credit rides on its own column
  // and the flag is a consequence of it: what a person paid against the old
  // share comes across as paid_amount in cents, they are settled only if it
  // covers the new share, and what they still owe is the share less the
  // credit. The three names this test pinned before that (existingAmounts,
  // owesMore, wasSettled) were the version that cleared the flag AND the
  // money together, which is how Ben paid $130 for a $100 share.
  expect(billing).toMatch(/const existingPaidCents = new Map\(\);/);
  expect(billing).toMatch(/if \(paidCents > 0\) existingPaidCents\.set\(row\.user_id, paidCents\);/);
  expect(billing).toMatch(/const coveredByCredit = carriedCents > 0 && carriedCents >= newCents;/);
  // A $0 share owes nothing, so it is square from the start too (2026-10-03);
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
