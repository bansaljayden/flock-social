/** The keyboard dock does not resize the WebView. */
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const sheetsCss = read('components/chat/sheets/sheets.css');
const hook = read('hooks/useKeyboardComposer.js');

test('the keyboard dock lifts only the list and the bar, never a shared ancestor', () => {
  // If this ever lifts a screen root instead, every fixed-position sheet, menu
  // and toast inside it starts positioning against that root.
  const calls = hook.match(/applyLift\([^)]*\)/g) || [];
  expect(calls.length).toBeGreaterThan(0);
  calls.forEach((c) => {
    expect(c).toMatch(/applyLift\((barRef|listRef)\.current,/);
  });
});

test('the sheet is anchored to the viewport and sits above the chat', () => {
  expect(sheetsCss).toMatch(/\.cs-backdrop \{[\s\S]{0,200}position: fixed;[\s\S]{0,200}inset: 0;/);
  // Bottom aligned, so it rises from the edge the thumb is nearest.
  expect(sheetsCss).toMatch(/align-items: flex-end;/);
  // Dark enough that anything still settling underneath is not visible while
  // it opens, which is the other half of opening clean.
  expect(sheetsCss).toMatch(/background: rgba\(0, 0, 0, 0\.7\);/);
});
