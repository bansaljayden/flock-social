// The score is the anti-flake feature, and attendance is the only thing that writes it.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const sheet = read('components/overlays/AttendanceModal.js');
const appAndSheet = app + sheet;
const detail = read('screens/FlockDetail.js');
const card = read('components/venue/ConsumerVenueCard.js');
const admin = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'admin.js'), 'utf8');

test('the sheet reopens showing what was recorded, not everybody ticked', () => {
  const i = app.indexOf('const openAttendanceSheet = useCallback(');
  const fn = app.slice(i, i + 2200);
  expect(fn).toMatch(/checks\[m\.id\] = \(m\.attendance \|\| 'unmarked'\) !== 'no_show';/);
  // The all-true seed is gone. It is what let a second tap rewrite a recorded
  // no-show back to 100.
  expect(fn).not.toMatch(/accepted\.forEach\(m => \{ checks\[m\.id\] = true; \}\);/);
});

test('a saved sheet clears the banner that asks for it', () => {
  // attendanceOwed tests for 'unmarked', so the save has to write the answer into the
  // roster this screen holds or the prompt survives its own answer.
  expect(detail).toMatch(/const isDone = flock\.status === 'completed';/);
  expect(detail).toMatch(/const attendanceOwed = isDone && acceptedMembers\.some\(m => typeof m === 'object' && \(m\.attendance \|\| 'unmarked'\) === 'unmarked'\);/);
  expect(appAndSheet).toMatch(/\{ \.\.\.m, attendance: attendanceChecks\[m\.id\] \? 'attended' : 'no_show' \}/);
});

test('a person the server could not score is named, not counted as saved', () => {
  expect(appAndSheet).toMatch(/const saved = await submitAttendance\(attendanceFlockId,/);
  expect(appAndSheet).toMatch(/const missed = Array\.isArray\(saved\?\.unrecorded\) \? saved\.unrecorded\.map\(String\) : \[\];/);
  expect(appAndSheet).toMatch(/left the flock, so there was nothing to mark for them\./);
  // And their row keeps whatever it had, because nothing was written for them.
  expect(appAndSheet).toMatch(/&& !missed\.includes\(String\(m\.id\)\)\)/);
});

test('a reliability score of exactly zero is a score', () => {
  expect(app).toMatch(/const readReliability = \(v\) => \{/);
  expect(app).toMatch(/return Number\.isFinite\(n\) \? n : null;/);
  // All three readers go through it, and none of them coalesce on falsiness.
  expect((appAndSheet.match(/setReliabilityScore\(readReliability\(/g) || []).length).toBe(3);
  expect(appAndSheet).not.toMatch(/setReliabilityScore\((?:d|data)\.reliabilityScore \|\| null\)/);
  // And the sheet takes the helper instead of carrying a copy of it.
  expect(sheet).not.toMatch(/const readReliability = /);
  expect(sheet).toMatch(/^  readReliability,$/m);
});

test('the admin distribution has no gap the flakiest users fall into', () => {
  expect(admin).toMatch(/COUNT\(\*\) FILTER \(WHERE reliability_score >= 0 AND reliability_score < 50\) AS flaky,/);
  expect(admin).not.toMatch(/reliability_score > 0 AND reliability_score < 50/);
});

test('a report from somebody the host marked absent is not verified evidence', () => {
  const feedback = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'feedback.js'), 'utf8');
  expect(feedback).toMatch(/AND fm\.attendance IS DISTINCT FROM 'no_show'/);
});

test('the post-hangout thank-you says whether the report counts', () => {
  // Not every report counts, so thanking everybody identically claimed otherwise.
  expect(detail).toMatch(/const filed = await submitVenueFeedback\(\{/);
  expect(detail).toMatch(/showToast\(filed\?\.verified/);
  expect(detail).toMatch(/Thanks\. Real reports sharpen the forecast for everyone\./);
  expect(detail).toMatch(/const shutAt = filed\?\.plan_window_closed \? reportWindowWords\(filed\.plan_report_closes_at\) : null;/);
  expect(detail).toMatch(/`Thanks\. Reports on this plan counted until \$\{shutAt\}; this one is noted\.`/);
  expect(detail).toMatch(/Thanks\. Reports from a night here with your flock go into the forecast; this one is noted\./);
  expect(detail).not.toMatch(/Thanks! This helps Flock get smarter/);
});

test('a tap in the app is not reported as a tap on a tag', () => {
  // routes/sensors.js counts venue_checkins with no checkin_source filter, and the in-app
  // Check in button writes 'manual'.
  expect(card).toMatch(/check-in\{sensorData\.recent_checkins === 1 \? '' : 's'\} here in the last hour/);
  expect(app + card).not.toMatch(/by tag in the last hour/);
});
