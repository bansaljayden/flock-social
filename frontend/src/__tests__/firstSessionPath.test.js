/**
 * Source pins for the four client-side fixes; the venue-name screening is pinned on the
 * backend (moderation.test.js, flockSanitize.test.js).
 */
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the plan name field stops at the limit the server enforces', () => {
  const src = read('screens/CreateScreen.js');
  expect(src).toContain('id="flock-name-input" maxLength={255}');
});

test('the invite-link sentence says the expiry the server sets', () => {
  // routes/flocks.js: expires_at = GREATEST(NOW() + 14 days, event_time + 7 days).
  const src = read('screens/ChatDetail.js');
  expect(src).not.toContain('It stops working in two weeks.');
  expect(src).toContain('It stops working two weeks from now or a week after the plan, whichever is later.');
});

test('the time editor refuses an instant that has already passed', () => {
  const src = read('screens/FlockDetail.js');
  expect(src).toContain("if (chosen.getTime() < Date.now()) {");
  expect(src).toContain("showToast('That time has already passed. Pick a later one.', 'error');");
  expect(src).toContain('await saveFlockEventTime(flock.id, chosen.toISOString());');
});
