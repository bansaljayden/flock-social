/** The keyboard dock does not resize the WebView. */
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

const bar = read('components/chat/ChatInputBar.js');
const sheetsCss = read('components/chat/sheets/sheets.css');
const hook = read('hooks/useKeyboardComposer.js');

test('the input bar reports the tap and renders no sheet of its own', () => {
  // The bar takes onPlus and calls it. It must not import or render a sheet,
  // because anything it renders sits inside the element the keyboard lifts.
  expect(bar).toMatch(/onPlus/);
  expect(bar).not.toMatch(/from '\.\/sheets\//);
  expect(bar).not.toMatch(/ComposerPlusSheet|FlockProfileSheet|PinStrip|PinnedMessageBar/);
});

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

test('the open is animated, respects reduced motion, and clears the home indicator', () => {
  expect(sheetsCss).toMatch(/animation: cs-rise 200ms/);
  expect(sheetsCss).toMatch(/animation: cs-fade 150ms/);
  expect(sheetsCss).toMatch(/padding: 8px 0 calc\(12px \+ var\(--safe-bottom\)\);/);
  const reduced = sheetsCss.slice(sheetsCss.indexOf('@media (prefers-reduced-motion: reduce)'));
  expect(reduced).toMatch(/\.cs-backdrop,/);
  expect(reduced).toMatch(/animation: none;/);
});

test('opening a sheet takes the keyboard down first', () => {
  const profile = read('components/chat/sheets/FlockProfileSheet.js');
  expect(profile).toMatch(/function useKeyboardDismiss\(open\)/);
  // Only a text control is blurred: blurring a button would steal focus for
  // nothing and break the focus restore on close.
  expect(profile).toMatch(/tag === 'input' \|\| tag === 'textarea'/);
  expect(profile).toMatch(/useKeyboardDismiss\(!!open\)/);
});
