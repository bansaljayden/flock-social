'use strict';
// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'venueDashboard.js'),
  'utf8'
);
const FEED_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'services', 'incomingFlocks.js'),
  'utf8'
);

test('no event_time is compared against a bare NOW() in venueDashboard.js or the incoming feed', () => {
  const bare = /event_time[^;]{0,40}?(?:[<>]=?|BETWEEN)\s*NOW\(\)(?!\s*AT TIME ZONE)/i;
  for (const [name, src] of [['routes/venueDashboard.js', SRC], ['services/incomingFlocks.js', FEED_SRC]]) {
    assert.ok(
      !bare.test(src),
      `${name}: a bare NOW() against the naive event_time column borrows the Postgres `
      + "session TimeZone; compare against (NOW() AT TIME ZONE 'UTC') instead"
    );
  }
});

test('every event_time window in the file is anchored to UTC', () => {
  // The zone NAME is read in either case, and that is not laxity.
  const ANCHORED = /f\.event_time\s*(?:[<>]=?|BETWEEN)\s*\(NOW\(\) AT TIME ZONE '[Uu][Tt][Cc]'\)/g;
  const inDashboard = SRC.match(ANCHORED) || [];
  assert.ok(
    inDashboard.length >= 2,
    'expected the two range bounds of the unattributed count, plus the review '
    + `BETWEEN, all anchored to UTC in venueDashboard.js; found ${inDashboard.length}`
  );
  const inFeed = FEED_SRC.match(ANCHORED) || [];
  assert.strictEqual(
    inFeed.length, 2,
    `expected the incoming feed's two range bounds anchored to UTC in services/incomingFlocks.js; found ${inFeed.length}`
  );
});
