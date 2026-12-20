// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const aiSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'ai.js'), 'utf8');
const cacheSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'placeDetailsCache.js'), 'utf8');

test('ai.js reads Place Details through the shared cache, which encodes the id', () => {
  assert.ok(aiSrc.includes('await fetchPlaceDetails(placeId)'),
    'the Birdie crowd tool no longer reads the shared Place Details cache');
  assert.ok(!/places\.googleapis\.com\/v1\/places\/\$\{/.test(aiSrc),
    'ai.js builds its own Place Details URL again, outside the shared cache and its encoding');
  assert.ok(
    cacheSrc.includes('https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}'),
    'services/placeDetailsCache.js no longer encodes placeId in the Places Details URL'
  );
});

test('no raw ${placeId}/${place_id} interpolation survives in a Places URL Birdie reaches', () => {
  // This catches a regression where someone drops the encodeURIComponent back out.
  const urlSegments = [aiSrc, cacheSrc].flatMap((src) => src.match(/v1\/places\/\$\{[^}]*\}/g) || []);
  assert.ok(urlSegments.length > 0, 'expected at least one Places path template across ai.js and the details cache');
  for (const seg of urlSegments) {
    if (/place_?id/i.test(seg)) {
      assert.ok(
        seg.includes('encodeURIComponent'),
        `raw place id interpolated into a Places URL path: ${seg}`
      );
    }
  }
});
