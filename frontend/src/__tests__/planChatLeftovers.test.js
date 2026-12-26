/** A photo over the size limit is refused with a sentence. */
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
  expect(CHAT).toMatch(/setBillSplit\(data\.bill\);\s*setShowCreateBill\(false\);\s*(\/\/[^\n]*\s*)*setBillTotal\(''\);\s*setBillPaidBy\(null\);\s*setBillTip\(18\);\s*\}\s*showToast\(billChanging \? 'Bill changed' : 'Bill split created'\);/);
});

test('the leave dialog closes on a settled refusal', () => {
  expect(CHAT).toMatch(/showToast\(userMessage\(err, "Couldn't leave this flock\. Try again\."\), 'error'\);\s*(\/\/[^\n]*\s*)*if \(err\?\.status === 409\) setShowLeaveConfirm\(false\);/);
});
