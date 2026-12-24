// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('every Places Details URL built from a variable encodes it', () => {
  const offenders = [];
  let found = 0;
  for (const dir of ['routes', 'services']) {
    const root = path.join(__dirname, '..', dir);
    for (const file of fs.readdirSync(root).filter((f) => f.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(root, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const seg of src.match(/v1\/places\/\$\{[^}]*\}/g) || []) {
        found += 1;
        if (!seg.includes('encodeURIComponent')) offenders.push(`${dir}/${file}: ${seg}`);
      }
    }
  }
  assert.ok(found >= 4, `found ${found} Places Details URLs; the sweep is not reading the code`);
  assert.deepStrictEqual(offenders, [], 'unencoded interpolation into a Places Details URL');
});
