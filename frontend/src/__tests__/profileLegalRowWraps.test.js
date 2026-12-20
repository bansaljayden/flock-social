// The You tab's Legal row holds three buttons.
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8');

test('the Legal row wraps instead of overflowing a narrow screen', () => {
  const at = src.indexOf('>Legal</h4>');
  expect(at).toBeGreaterThan(-1);
  const row = src.slice(at, at + 400);
  expect(row).toMatch(/<div style=\{\{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-start' \}\}>/);
  // All three legal links are still in it.
  const block = src.slice(at, at + 6000);
  for (const label of ['Terms of service', 'Privacy policy', 'Community guidelines']) {
    expect(block).toContain(label);
  }
});
