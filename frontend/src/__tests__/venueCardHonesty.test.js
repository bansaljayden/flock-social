// App.js stays FIRST because the slices below walk forward from a marker, and a file
// ahead of it would cut them short.
const fs = require('fs');
const path = require('path');

// Google's "free" level is 0 (routes/venueSearch.js priceLevelToNum), and a JSX guard
// written `price_level && <span>` hands React that 0, which it prints.
test('no price guard anywhere hands React a 0 to print', () => {
  const SRC = path.join(__dirname, '..');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.jsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(SRC);
  expect(files.length).toBeGreaterThan(50);
  const offenders = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/\b(price_level|priceLevel)\s*&&\s*[<(]/.test(line)) offenders.push(`${path.relative(SRC, file)}:${i + 1}`);
    });
  }
  expect(offenders).toEqual([]);
  const explore = fs.readFileSync(path.join(SRC, 'screens', 'ExploreScreen.js'), 'utf8');
  expect(explore).toMatch(/\{venue\.price_level > 0 && <span/);
  const create = fs.readFileSync(path.join(SRC, 'screens', 'CreateScreen.js'), 'utf8');
  expect(create).toMatch(/\{v\.price_level > 0 && <span/);
});
