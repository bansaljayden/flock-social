// A venue owner's first run, traced 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');
const { firstAuthScreen } = require('../components/auth/AuthOpening');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const onboarding = read('screens/VenueOnboarding.js');
const dash = read('screens/VenueDashboard.js');
const profile = read('screens/ProfileSettings.js');
const landing = read('website/LandingPage.js');
test('the door back exists under You, and the website has one too', () => {
  expect(app).toMatch(/const openVenueDashboard = useCallback\(\(\) => \{\s*setUserMode\('venue'\);/);
  // The welcome screen's "Change this later under You" line went with the
  // fine print; the door it pointed at stays.
  expect(app).not.toMatch(/Change this later under You/);
  expect(app).not.toMatch(/You can switch modes anytime in your profile/);
  expect(profile).toMatch(/\{ l: 'Venue dashboard', s: 'venue', icon: Icons\.mapPin \}/);
  expect(profile).toMatch(/if \(m\.s === 'venue'\) \{ openVenueDashboard\(\); return; \}/);
  expect(landing).toMatch(/<a className="lp-btn lp-btn-navy" href="\/app\?venue=true&setup=1">\s*Set up your venue\s*<\/a>/);
  expect(landing).toMatch(/Already set up\? <a href="\/app\?venue=true">Sign in<\/a>/);
  expect(firstAuthScreen('/app', '?venue=true')).toBe('venue');
  expect(app).toMatch(/return first === 'venue' \|\| first === 'setup' \? 'venue-login' : first;/);
  // The goals step no longer says it can be changed later (its line went with
  // the fine print); the Settings card that changes it stays.
  expect(onboarding).not.toMatch(/You can change this later/);
  expect(dash).toMatch(/renderVenueField\(\{ dark: false, label: 'Goals'/);
});

test('the admin and venue links are read once per page load, not on every profile save', () => {
  // authUser is a new object after every profile save, and the effect that
  // reads ?admin=true / ?venue=true depends on it.
  expect(app).toMatch(/const urlModeHandledRef = useRef\(false\);\s*useEffect\(\(\) => \{\s*if \(urlModeHandledRef\.current \|\| !authUser\) return;\s*urlModeHandledRef\.current = true;/);
  expect(app).toMatch(/urlParams\.delete\('admin'\);/);
  // A saved Venue mode's profile read cannot swap the console out, and a bare
  // /?admin=true is rewritten to /app so a reload stays in the app.
  expect(app).toMatch(/if \(wantsAdmin && authUser\?\.role === 'admin'\) \{[\s\S]{0,600}?launchChoseScreenRef\.current = true;/);
  expect(app).toMatch(/const path = onWebRoot \? '\/app' : window\.location\.pathname;/);
  // Picking a mode yourself ends the launch's choice, so venue onboarding can
  // still open for an admin who came in by the link and then chose Venue.
  expect(app).toMatch(/const switchMode = \(\) => \{[\s\S]{0,600}?launchChoseScreenRef\.current = false;\s*venueBootRoutedRef\.current = false;\s*venueRouteGenRef\.current \+= 1;/);
  // The You-tab row reads the profile itself (the boot routing does not run
  // again when the mode is already venue), under its own routing count.
  expect(app).toMatch(/const openVenueDashboard = useCallback\(\(\) => \{\s*setUserMode\('venue'\);[\s\S]{0,600}?const gen = \+\+venueRouteGenRef\.current;\s*getVenueProfile\(\)\.then\(\(p\) => \{\s*if \(gen !== venueRouteGenRef\.current\) return;\s*setShowVenueOnboarding\(!\(p && p\.business_name\)\);/);
  // A profile read answers only while no newer choice has been made: both
  // routes, when the read answers and when it fails.
  expect((app.match(/if \(launchChoseScreenRef\.current \|\| gen !== venueRouteGenRef\.current\) return;/g) || []).length).toBe(4);
});
