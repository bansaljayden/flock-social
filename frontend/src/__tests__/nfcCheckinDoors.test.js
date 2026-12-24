// A tag tap reaches the app, the screen is a component, and check-ins are visible without
// a hardware sensor.
import { checkinPlaceFrom, intentFromUrl } from '../services/pushNavigation';

const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const aasa = fs.readFileSync(path.join(__dirname, '..', '..', 'api', 'apple-app-site-association.js'), 'utf8');

test('a tag tap is a claimed universal link with an intent behind it', () => {
  expect(aasa).toMatch(/\{ '\/': '\/checkin\/\*', comment: 'NFC venue check-in; routed by intentFromUrl' \}/);
  expect(intentFromUrl('https://www.flockcorp.com/checkin/ChIJabc?sig=s1')).toEqual({ screen: 'checkin', placeId: 'ChIJabc', sig: 's1', type: 'link' });
  expect(app).toMatch(/\} else if \(intent\.screen === 'checkin' && intent\.placeId\) \{\s*(?:\/\/[^\n]*\n\s*)*setNfcPlaceId\(intent\.placeId\);\s*setNfcSig\(intent\.sig \|\| null\);\s*setCurrentScreen\('nfcCheckin'\);/);
});

test('a check-in link with a broken escape opens the check-in screen instead of crashing the page', () => {
  expect(checkinPlaceFrom('/checkin/ChIJ%20abc')).toBe('ChIJ abc');
  expect(checkinPlaceFrom('/checkin/ChIJabc%E0%A4')).toBe('ChIJabc%E0%A4');
  expect(checkinPlaceFrom('/checkin/%')).toBe('%');
  expect(checkinPlaceFrom('/app')).toBeNull();
  expect(checkinPlaceFrom(undefined)).toBeNull();
  // The page reads its own address with the same function, on every render.
  expect(app).toContain("const nfcInitialPlaceId = typeof window !== 'undefined' ? checkinPlaceFrom(window.location?.pathname) : null;");
  expect(app).not.toMatch(/decodeURIComponent\(/);
});

test('a signed-out tap is told the check-in is saved once they sign in', () => {
  expect(app).toMatch(/const \[checkinNote, setCheckinNote\] = useState\(\(\) => \(/);
  expect(app).toMatch(/'Sign in and this check-in is saved to your account\.'/);
  // The invite note shares the same bar since 2026-09-04.
  expect(app).toMatch(/const noticeText = linkText \|\| sessionNote \|\| \(!authUser \? \(checkinNote \|\| inviteNote\) : ''\);/);
  expect(app).toMatch(/setLinkNote\(''\); setSessionNote\(''\); setCheckinNote\(''\); setInviteNote\(''\);/);
});
