/** A scroll that should glide asks for it explicitly. */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '');

test('App.js declares no scroll-behavior: smooth rule', () => {
  expect(code(read('App.js'))).not.toMatch(/scroll-behavior:\s*smooth/);
});
