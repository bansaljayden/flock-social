// Notifications and the settings a person can change, traced 2026-09-04.
// Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const firebase = read('services/firebase.js');
test('signing out on a device that never registered does not unregister the account', () => {
  expect(firebase).toMatch(/const everRegistered = !!token \|\| getNotificationStatus\(\) === 'granted';/);
  expect(firebase).toMatch(/: everRegistered\s*(?:\/\/[^\n]*\n\s*)*\? unregisterAllTokens\(isNativeApp\(\) \? \(window\.Capacitor\.getPlatform\(\) === 'android' \? 'android' : 'ios'\) : 'web'\)\.catch\(\(\) => \{\}\)\s*: Promise\.resolve\(\);/);
});

test('every session start pulls the account settings, not only a cold boot', () => {
  const i = app.indexOf('const beginSession = useCallback');
  const fn = app.slice(i, i + 1400);
  expect(fn).toMatch(/pullSettings\(\)\.catch\(\(\) => \{\}\);/);
});

test('the notification row re-reads the OS answer on resume', () => {
  expect(app).toMatch(/document\.addEventListener\('visibilitychange', onVisible\);\s*window\.addEventListener\('focus', read\);/);
  expect(app).toMatch(/window\.removeEventListener\('focus', read\);/);
});
