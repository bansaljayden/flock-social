// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// A mask is covered by where it IS, not by which directory it started in.
const MASK_DIRS = [
  path.join(__dirname, '..', 'routes'),
  path.join(__dirname, '..', 'services'),
];

// The three trained columns, in the spelling Google's mask uses.
const MODEL_INPUTS = ['rating', 'userRatingCount', 'priceLevel'];

// A mask is "venue-shaped" if it asks Google for a venue's name.
const VENUE_SHAPED = 'displayName';

// Resolve the mask text at one `X-Goog-FieldMask` header site.
function resolveMask(src, rawValue) {
  const literal = rawValue.match(/^['"`]([^'"`]*)['"`]/);
  if (literal) return literal[1];

  // `PLACE_FIELDS` or `PLACE_FIELDS.replaceAll('places.', '')` — the base
  // identifier is what carries the field names either way.
  const ident = rawValue.match(/^([A-Za-z_$][\w$]*)/);
  if (!ident) return null;

  // Slice from the declaration to its terminating semicolon and take every quoted
  // fragment inside.
  const decl = new RegExp(`const\\s+${ident[1]}\\s*=([\\s\\S]*?);\\n`);
  const body = src.match(decl);
  if (!body) return null;
  return (body[1].match(/['"`]([^'"`]*)['"`]/g) || [])
    .map((q) => q.slice(1, -1))
    .join(',');
}

function collectMasks() {
  const found = [];
  const files = MASK_DIRS.flatMap((dir) => fs.readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => ({ file: `${path.basename(dir)}/${f}`, full: path.join(dir, f) })));
  for (const { file, full } of files) {
    // LF-normalized at the read so every pattern below can anchor on a plain
    // `\n`. See resolveMask for what the CRLF working tree did to this file.
    const src = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    const re = /['"]X-Goog-FieldMask['"]\s*:\s*(.+)$/gm;
    let m;
    while ((m = re.exec(src)) !== null) {
      const mask = resolveMask(src, m[1].trim());
      const line = src.slice(0, m.index).split('\n').length;
      found.push({ file, line, mask });
    }
  }
  return found;
}

test('every Places field mask in routes/ and services/ resolves — an unresolved one is an untested one', () => {
  const masks = collectMasks();

  assert.ok(masks.length >= 9,
    `expected at least 9 Places field masks under routes/ and services/, found ${masks.length}`);

  for (const { file, line, mask } of masks) {
    assert.ok(mask, `${file}:${line} — could not resolve the mask; extend resolveMask()`);
    assert.ok(mask.includes('places.id') || mask.includes('id'),
      `${file}:${line} — resolved to something that is not a field mask: ${mask}`);
  }
});

test('every venue-shaped mask still asks for the three model inputs', () => {
  const venueShaped = collectMasks().filter((m) => m.mask && m.mask.includes(VENUE_SHAPED));

  assert.ok(venueShaped.length >= 9,
    `expected at least 9 venue-shaped masks, found ${venueShaped.length}`);

  // The shared one is named explicitly.
  assert.ok(venueShaped.some((m) => m.file === 'services/placeDetailsCache.js'),
    'the shared Place Details mask must still be swept — it feeds both the detail card and the crowd card');

  for (const { file, line, mask } of venueShaped) {
    for (const field of MODEL_INPUTS) {
      // `places.rating` in a searchText/searchNearby mask, bare `rating` in a Place
      // Details one.
      const present = new RegExp(`(^|,)(places\\.)?${field}(,|$)`).test(mask);
      assert.ok(present,
        `${file}:${line} dropped '${field}' from its Places field mask.\n` +
        `  It is a TRAINED MODEL COLUMN, not a display field. buildFeatureMap\n` +
        `  falls back to the corpus median rather than erroring, so this change\n` +
        `  produces confidently wrong crowd numbers with nothing in the logs.\n` +
        `  If the field really is going away, retrain without the column (or read\n` +
        `  it from ml_venues) and update this test in the SAME commit.\n` +
        `  Mask was: ${mask}`);
    }
  }
});
