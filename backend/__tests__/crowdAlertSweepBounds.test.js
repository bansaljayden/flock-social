'use strict';
// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'services', 'crowdAlerts.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

// The flock scan, isolated so a match cannot be satisfied by some other query
// in the file.
const SCAN = (() => {
  const m = /SELECT f\.id, f\.name[\s\S]*?LIMIT \$2\s*`/.exec(SRC);
  assert.ok(m, 'the flock scan is gone or has been reshaped past recognition. '
    + 'It is the statement that decides which flocks get a pre-event push at all.');
  return m[0];
})();


test('the pre-event window is measured in UTC, not in the database session zone', () => {
  // The zone NAME is read in either case, and that is not laxity.
  assert.match(SCAN, /f\.event_time > \(NOW\(\) AT TIME ZONE '[Uu][Tt][Cc]'\)/,
    'both sides of the comparison have to be naive UTC, because event_time is a '
    + 'naive column holding a UTC wall clock');
  assert.match(SCAN, /f\.event_time < \(NOW\(\) AT TIME ZONE '[Uu][Tt][Cc]'\) \+ INTERVAL '3 hours'/);
  assert.ok(!/event_time [<>] NOW\(\)/.test(SCAN),
    'a bare NOW() against event_time silently borrows the Postgres session TimeZone');
});

test('the sweep and the completion sweep read the same column the same way', () => {
  // Two different jobs, one column, one storage convention.
  const sweep = fs.readFileSync(path.join(__dirname, '..', 'services', 'flockSweep.js'), 'utf8');
  assert.match(sweep, /NOW\(\) AT TIME ZONE '[Uu][Tt][Cc]'/,
    'services/flockSweep.js compares the same column and must resolve it the same way');
});


test('the scan is ordered by event time and limited, so one sweep cannot run into the next', () => {
  assert.match(SCAN, /ORDER BY f\.event_time/,
    'the soonest events are the ones a pre-event push is still useful for');
  assert.match(SCAN, /LIMIT \$2/, 'an unbounded scan makes the sweep as long as a busy Friday is');
  assert.match(SRC, /const MAX_FLOCKS_PER_SWEEP = \d+/);
});

test('the limit counts outstanding work only, or the soonest flocks starve', () => {
  // A flock sits inside its own three-hour window for twelve consecutive sweeps after it
  // is served.
  assert.match(SCAN, /NOT EXISTS\s*\(\s*SELECT 1 FROM crowd_alert_sends s/,
    'the scan must exclude flocks that already hold a claim');
  assert.match(SCAN, /s\.alert_type = \$1/,
    'the exclusion is per alert type, not per flock, so a future second type is unaffected');
});


const CHECK_BODY = (() => {
  const m = /async function checkCrowdAlerts\(\) \{([\s\S]*?)\n\}/.exec(SRC);
  assert.ok(m, 'checkCrowdAlerts is gone from services/crowdAlerts.js');
  return m[1];
})();

test('the push outbox and push maintenance sweeps ride this timer', () => {
  assert.match(CHECK_BODY, /sweepPushOutbox\(\)/,
    'the outbox holds every quiet-hours deferral and every failed-delivery retry '
    + 'in the product. It has no timer of its own in the boot path.');
  assert.match(CHECK_BODY, /sweepPushMaintenance\(\)/);
  assert.match(SERVER, /crowdAlertsInterval = setInterval\(checkCrowdAlerts, 15 \* 60 \* 1000\)/,
    'and this is the only thing that calls them on a schedule');
});

test('nothing returns ahead of the passengers except the gate that makes them pointless', () => {
  // The one early return is `if (!isPushConfigured()) return;`, and it is correct: with
  // no Firebase there is nothing in the outbox to release and nothing to maintain.
  const beforeOutbox = CHECK_BODY.slice(0, CHECK_BODY.indexOf('sweepPushOutbox'));
  const returns = beforeOutbox.match(/^[ \t]*if \(.*?\) return;/gm) || [];
  assert.deepStrictEqual(
    returns.map((r) => r.trim()),
    ['if (!isPushConfigured()) return;'],
    'a new early return here takes sweepPushOutbox and sweepPushMaintenance with it. '
    + 'Give them their own timer in server.js first.'
  );
});


test('the per-flock body is wrapped, so a single failure does not end the sweep', () => {
  const m = /async function processFlockAlert\(flock\) \{\s*try \{/.exec(SRC);
  assert.ok(m, 'processFlockAlert must open with try, because the caller awaits it inside a '
    + 'for loop wrapped in ONE try for the whole sweep: a rejection there cancels the '
    + 'alerts for every flock still behind it in the list');
  assert.match(SRC, /catch \(err\) \{\s*console\.error\(`\[CrowdAlerts\] Error processing flock/);
});
