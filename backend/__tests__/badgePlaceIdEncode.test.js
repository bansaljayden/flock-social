// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const badgeSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'badge.js'), 'utf8');

test('badge.js encodes placeId into the outbound Places Details URL', () => {
  assert.ok(
    badgeSrc.includes('https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}'),
    'badge.js no longer encodes placeId in the Places Details URL'
  );
});

test('no raw ${placeId}/${place_id} interpolation survives in a badge.js Places URL', () => {
  const urlSegments = badgeSrc.match(/v1\/places\/\$\{[^}]*\}/g) || [];
  assert.ok(urlSegments.length > 0, 'expected at least one Places path template in badge.js');
  for (const seg of urlSegments) {
    if (/place_?id/i.test(seg)) {
      assert.ok(
        seg.includes('encodeURIComponent'),
        `raw place id interpolated into a Places URL path: ${seg}`
      );
    }
  }
});

test('every route that builds a Places Details URL from a variable encodes it', () => {
  // The round-1 fix was applied file by file and missed one. This sweeps the
  // whole routes directory so the next call site cannot be missed the same way.
  const dir = path.join(__dirname, '..', 'routes');
  const offenders = [];
  const codeOnly = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const src = codeOnly(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const seg of src.match(/v1\/places\/\$\{[^}]*\}/g) || []) {
      if (!seg.includes('encodeURIComponent')) offenders.push(`${file}: ${seg}`);
    }
  }
  assert.deepStrictEqual(offenders, [], 'unencoded interpolation into a Places Details URL');
});
