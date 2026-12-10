/**
 * Small things a plan chat left behind.
 *
 *   1. A photo over the size limit is refused with a sentence. The input kept
 *      the file, so picking the same photo again fired no change event and
 *      nothing happened at all. Both pickers clear the input on the refusal.
 *   2. A bill that was created clears its form, so the next bill does not
 *      open on the last one's total and payer.
 *   3. Leave answers 409 when the server has settled it (the plan finished,
 *      or a bill still binds the person). The confirm dialog closes on that
 *      answer instead of staying up to be refused again.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern=planChatLeftovers
 */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const CHAT = read('screens', 'ChatDetail.js');

test('both photo pickers clear the input when they refuse a photo for its size', () => {
  const refusals = APP.match(/if \(file\.size > PICKED_PHOTO_MAX_BYTES\) \{[^\n]*\}/g) || [];
  expect(refusals).toHaveLength(2);
  refusals.forEach((line) => {
    expect(line).toBe("if (file.size > PICKED_PHOTO_MAX_BYTES) { e.target.value = ''; showToast(PICKED_PHOTO_TOO_BIG, 'error'); return; }");
  });
});

test('a created bill empties its form', () => {
  expect(CHAT).toMatch(/setBillSplit\(data\.bill\);\s*setShowCreateBill\(false\);\s*(\/\/[^\n]*\s*)*setBillTotal\(''\);\s*setBillPaidBy\(null\);\s*setBillTip\(18\);\s*showToast\('Bill split created'\);/);
});

test('the leave dialog closes on a settled refusal', () => {
  expect(CHAT).toMatch(/showToast\(err\.message \|\| 'Failed to leave flock', 'error'\);\s*(\/\/[^\n]*\s*)*if \(err\?\.status === 409\) setShowLeaveConfirm\(false\);/);
});
