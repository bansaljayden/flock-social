// The bottom tab bar fits a window narrower than a phone.
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8');

test('below 360 px the side padding drops to 8 px, and only there', () => {
  expect(css).toMatch(/@media \(max-width: 359px\) \{\s*\.main-nav-tab \{\s*padding-left: 8px !important;\s*padding-right: 8px !important;\s*\}\s*\}/);
  expect((css.match(/\.main-nav-tab/g) || []).length).toBe(1);
});
