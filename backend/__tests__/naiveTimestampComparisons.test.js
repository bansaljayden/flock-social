// flocks.event_time and created_at are TIMESTAMP WITHOUT TIME ZONE holding a UTC wall
// clock (migrations/000_bootstrap.sql).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('no route compares event_time against a bare NOW()', () => {
  const offenders = [];
  for (const f of ['routes/safety.js', 'routes/checkin.js', 'routes/feedback.js', 'routes/flocks.js', 'routes/users.js', 'services/flockSweep.js', 'services/crowdAlerts.js']) {
    const lines = read(f).split('\n');
    lines.forEach((line, i) => {
      if (!/event_time/.test(line) || !/\bNOW\(\)/.test(line)) return;
      // The two right forms: naive UTC on both sides, or event_time lifted to timestamptz
      // before it meets NOW() (the invite-expiry line, whose target column is
      // timestamptz).
      if (/NOW\(\) AT TIME ZONE 'UTC'/.test(line)) return;
      if (/event_time AT TIME ZONE 'UTC'/.test(line)) return;
      offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepStrictEqual(offenders, []);
});

test('the six windows found on 2026-09-04 read as naive UTC', () => {
  assert.match(read('routes/safety.js'), /f\.event_time BETWEEN \(NOW\(\) AT TIME ZONE 'UTC'\) - \(\$2::int \* INTERVAL '1 hour'\)/);
  assert.match(read('routes/checkin.js'), /\(NOW\(\) AT TIME ZONE 'UTC'\) BETWEEN event_time - INTERVAL '3 hours'/);
  assert.match(read('routes/feedback.js'), /f\.event_time BETWEEN \(NOW\(\) AT TIME ZONE 'UTC'\) - INTERVAL '12 hours'/);
  // The reliability tally reads a plan's moment as never earlier than its row
  // (GREATEST, which skips a NULL event_time the way the COALESCE did).
  assert.match(read('routes/flocks.js'), /GREATEST\(f\.event_time, f\.created_at\) <= \(NOW\(\) AT TIME ZONE 'UTC'\) AS started/);
  assert.match(read('routes/flocks.js'), /GREATEST\(f3\.event_time, f3\.created_at\) <= \(NOW\(\) AT TIME ZONE 'UTC'\)/);
  assert.match(read('routes/users.js'), /> \(NOW\(\) AT TIME ZONE 'UTC'\) - make_interval\(hours => \$2::int\)\) AS upcoming/);
  // the invite expiry lands in a timestamptz column, so event_time is lifted
  // to timestamptz there rather than NOW() being dropped to naive
  assert.match(read('routes/flocks.js'), /COALESCE\(f\.event_time AT TIME ZONE 'UTC', NOW\(\)\) \+ INTERVAL '7 days'/);
});

test('the created_at windows on naive tables read as naive UTC too, and the timestamptz ones are left alone', () => {
  assert.match(read('routes/flocks.js'), /WHERE f\.created_at > \(NOW\(\) AT TIME ZONE 'UTC'\) - INTERVAL '7 days'/);
  const safety = read('routes/safety.js');
  assert.strictEqual((safety.match(/created_at > \(NOW\(\) AT TIME ZONE 'UTC'\) - \(\$2::int \|\| ' milliseconds'\)::interval/g) || []).length, 3);
  assert.strictEqual((safety.match(/created_at > NOW\(\) - \(\$2::int \|\| ' milliseconds'\)::interval/g) || []).length, 0);
  assert.match(read('routes/checkin.js'), /created_at > NOW\(\) - \(INTERVAL '1 millisecond' \* \$4::double precision\)/);
  assert.match(read('routes/feedback.js'), /created_at > NOW\(\) - INTERVAL '3 hours'/);
});

test('a reconciliation is dated by the business day, not the UTC day', () => {
  const src = read('routes/admin.js');
  assert.match(src, /function businessToday\(\)/);
  assert.match(src, /timeZone: 'America\/New_York'/);
  assert.match(src, /if \(asOf > businessToday\(\)\) \{/);
  assert.match(src, /const today = businessToday\(\);/);
});
