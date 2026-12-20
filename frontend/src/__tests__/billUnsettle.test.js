/** POST /api/billing/:flockId/unsettle has always existed. */

const fs = require('fs');
const path = require('path');

const CHAT = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8');
const API = fs.readFileSync(path.join(__dirname, '..', 'services', 'api.js'), 'utf8');

// The bill-split panel, bounded so a moved anchor fails loudly rather than
// handing back the rest of a 1,700 line screen and passing on anything.
function panelSource() {
  /* The BUTTON's full label, not the bare phrase. */
  const from = CHAT.indexOf('Mark as Paid (cash or other)');
  const to = CHAT.indexOf('All settled up', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const src = CHAT.slice(from, to);
  expect(src.length).toBeGreaterThan(300);
  expect(src.length).toBeLessThan(5000);
  return src;
}

describe('the request', () => {
  it('exists and points at the unsettle route', () => {
    expect(API).toContain('export async function unsettleShare');
    const fn = API.slice(API.indexOf('export async function unsettleShare'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body).toContain('/unsettle');
    expect(body).toContain("method: 'POST'");
  });

  it('is imported by the screen that owns the bill split', () => {
    // An exported wrapper with no caller is the state this change existed to
    // end, and it is the state the settle route's twin sat in.
    expect(CHAT).toMatch(/import \{[^}]*\bunsettleShare\b[^}]*\} from '\.\.\/services\/api'/s);
  });
});

/* The panel still draws the button and decides when to draw it, which is what the first
   three tests below are about. */
function handlerSource(name) {
  const from = CHAT.indexOf(`const ${name} = async () => {`);
  expect(from).toBeGreaterThan(-1);
  const to = CHAT.indexOf('\n    };', from);
  expect(to).toBeGreaterThan(from);
  const src = CHAT.slice(from, to);
  expect(src.length).toBeGreaterThan(120);
  expect(src.length).toBeLessThan(2000);
  return src;
}

describe('the control', () => {
  const panel = panelSource();

  it('offers a way back once your share is settled', () => {
    expect(panel).toContain('That was a mistake, I have not paid');
    // The words and the write, still joined: the button calls the one handler.
    expect(panel).toContain('undoMySettle');
    expect(handlerSource('undoMySettle')).toContain('unsettleShare(selectedFlockId)');
  });

  it('appears only for a share that is actually settled', () => {
    // The mirror image of the Mark as Paid condition just above it. Offering
    // "I have not paid" against an unpaid share is nonsense.
    expect(panel).toMatch(/String\(s\.userId\) === String\(authUser\?\.id\) && s\.settled/);
  });

  it('is hidden from the person who paid the bill, not shown and refused', () => {
    // The server answers 409 reason:'payer' because there is nothing of theirs to unmark.
    expect(panel).toMatch(/billSplit\.paidBy\?\.id/);
  });

  it('only ever changes the caller\'s own row in local state', () => {
    // The server keys its UPDATE on the caller's user_id, so the optimistic edit has to
    // agree or the panel would show somebody else's share flipping.
    const handler = handlerSource('undoMySettle');
    expect(handler).toContain('const unpaid = (s) => ({ settled: false, settledAt: null, outstanding: owedOn(s) });');
    expect(handler).toContain('setMyShare(unpaid);');
    const writer = CHAT.slice(CHAT.indexOf('const setMyShare = (patch, tally = {}) =>'), CHAT.indexOf('const myShareNow = () =>'));
    expect(writer.length).toBeGreaterThan(100);
    expect(writer.length).toBeLessThan(900);
    expect(writer).toMatch(/String\(s\.userId\) === String\(authUser\?\.id\) \? \{ \.\.\.s, \.\.\.\(typeof patch === 'function' \? patch\(s\) : patch\) \} : s/);
  });

  it('flips the row on the tap, before the server answers', () => {
    const handler = handlerSource('undoMySettle');
    expect(handler.indexOf('setMyShare(unpaid);')).toBeLessThan(handler.indexOf('await unsettleShare'));
    expect(handler.indexOf('setMyShare(unpaid, tallyOf(unsettled));')).toBeGreaterThan(handler.indexOf('await unsettleShare'));
  });

  it('clears settledAt alongside settled, the way the server does', () => {
    // routes/billing.js sets settled_at = NULL in the same statement. Leaving a
    // timestamp on an unsettled share is a row that says two things at once.
    const handler = handlerSource('undoMySettle');
    expect(handler).toContain('settledAt: null');
  });

  it('reports a refusal instead of claiming the change happened', () => {
    const handler = handlerSource('undoMySettle');
    // A refusal puts the row back as it was before the tap and says so: the
    // server's sentence when it wrote one for people, plain copy otherwise.
    expect(handler).toMatch(/catch \(err\) \{\s*setMyShare\(before\);\s*showToast\(userMessage\(err, 'Could not mark your share unpaid\. Try again\.'\), 'error'\);\s*\}/);
    expect(handler).toContain('const before = myShareNow();');
    // The success toast must come after the await, never before it.
    expect(handler.indexOf('await unsettleShare')).toBeLessThan(handler.indexOf('showToast(\'Your share'));
  });

  it('takes one tap at a time, so a double tap is one request and one toast', () => {
    const handler = handlerSource('undoMySettle');
    expect(handler).toMatch(/const hold = takeHold\(billPendingRef, setBillPending, 'undo'\);\s*if \(!hold\) return;/);
    expect(handler).toMatch(/finally \{\s*dropHold\(billPendingRef, setBillPending, hold\);\s*\}/);
  });
});
