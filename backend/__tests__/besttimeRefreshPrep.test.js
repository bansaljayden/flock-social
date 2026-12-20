// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'scripts', 'ml', name), 'utf8');
const ARCHIVE = read('archiveWeeklyWindow.js');
const WEEKLY = read('collectWeekly.js');
const REALTIME = read('collectRealtime.js');

test('the archive refuses an existing table and verifies its own row count', () => {
  assert.match(ARCHIVE, /information_schema\.tables WHERE table_schema = 'public' AND table_name = \$1/);
  assert.match(ARCHIVE, /already exists and this script will not touch it/);
  assert.match(ARCHIVE, /COUNT MISMATCH/);
  // The suffix that names the table is validated before it is interpolated.
  assert.match(ARCHIVE, /\^\[a-z0-9_\]\{1,16\}\$/);
});

test('the archive is copy-only: no destructive verb anywhere in it', () => {
  const code = ARCHIVE.replace(/^\s*\/\/.*$/gm, '');
  for (const verb of ['DELETE', 'UPDATE', 'DROP', 'TRUNCATE']) {
    assert.ok(!code.includes(verb), `${verb} has no business in an archive script`);
  }
  assert.match(ARCHIVE, /CREATE TABLE .* AS SELECT \* FROM ml_training_data WHERE collection_mode = 'weekly'/);
});

test('collectWeekly has the refresh mode and refuses the contradictory pairing', () => {
  assert.match(WEEKLY, /const onlyFound = process\.argv\.includes\('--only-found'\);/);
  assert.match(WEEKLY, /--only-found and --skip-collected select opposite sets/);
  assert.match(WEEKLY, /if \(onlyFound\) \{\s*query \+= ' AND besttime_venue_id IS NOT NULL';/);
});

test('collectRealtime refuses to outspend its credit ceiling', () => {
  // On a metered plan there is no rate limit, only a bill: one venue is one live credit.
  assert.match(REALTIME, /--max-credits=/);
  assert.match(REALTIME, /maxCredits = maxCreditsArg \? parseInt\(maxCreditsArg\.split\('='\)\[1\], 10\) : 2500;/);
  assert.match(REALTIME, /REFUSED: this run would spend/);
});

test('collectWeekly says the bill out loud before the first call', () => {
  assert.match(WEEKLY, /estCredits = venues\.reduce/);
  // 2026-08-28 review finding: the weekly side printed its estimate but could
  // not refuse one. The ceiling is the guard; the printout is a receipt.
  assert.match(WEEKLY, /--max-credits=/);
  assert.match(WEEKLY, /if \(estCredits > maxCredits\)/,
    'collectWeekly must refuse an over-ceiling run, not just announce the bill');
  assert.match(WEEKLY, /v\.besttime_venue_id \? 1 : 2/, 'by-id is 1 credit, by-name is 2');
  assert.match(WEEKLY, /Estimated credits this run/);
});

test('collectRealtime is PA-scoped by default and global only on purpose', () => {
  assert.match(REALTIME, /\['philly', 'lehigh'\]/);
  assert.match(REALTIME, /--all-cities/);
  assert.match(REALTIME, /city = ANY\(\$1\)/);
  // The default is the SCOPED set: the null (global) branch requires the
  // explicit flag, so a bare cron invocation can never sweep 34 cities.
  assert.match(REALTIME, /const cityScope = allCities\s*\?\s*null/);
});
