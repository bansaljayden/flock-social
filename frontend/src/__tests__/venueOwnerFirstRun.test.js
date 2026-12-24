// A venue owner's first run, traced 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');
const { firstAuthScreen } = require('../components/auth/AuthOpening');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const onboarding = read('screens/VenueOnboarding.js');
const dash = read('screens/VenueDashboard.js');
const chat = read('components/VenueAdvisorChat.js');
const cards = read('components/VenueInsightCards.js');
const profile = read('screens/ProfileSettings.js');
const landing = read('website/LandingPage.js');
const api = read('services/api.js');

test('finishing onboarding hands the client its new role, the venue mode, and the dashboard', () => {
  expect(onboarding).toMatch(/created = await createVenueProfile\(venueOnboardingData\);/);
  expect(onboarding).toMatch(/if \(created\?\.role && typeof onUserPatch === 'function'\) onUserPatch\(\{ role: created\.role \}\);\s*setUserMode\('venue'\);/);
  expect(onboarding).toMatch(/localStorage\.setItem\('flockUserMode', 'venue'\)/);
  const props = app.slice(app.indexOf('const venueOnboardingProps = {'), app.indexOf('const venueOnboardingProps = {') + 400);
  expect(props).toMatch(/onUserPatch,\s*setShowModeSelection,/);
});

test('billing off is said as one sentence, not a plan the owner holds', () => {
  expect(app).toMatch(/setVenueBillingOn\(p\.billing_enabled !== false\);/);
  expect(dash).toMatch(/\{venueBillingOn && \(process\.env\.REACT_APP_PURCHASES !== 'off' && process\.env\.REACT_APP_PURCHASES !== 'iap'\) && \(\s*<span style=\{\{ \.\.\.tierBadge\[venueData\.tier\]/);
  expect(dash).toMatch(/Every feature is on while venue plans are being set up\. Nothing is charged, and we will email you before anything is\./);
  // The Roost card's 'Current plan' may sit in a fragment beside its Manage billing
  // control (components/venue/VenueBillingControl.js).
  expect(dash).toMatch(/\{venueBillingOn && onRoost \? (<>)?<span/);
  expect(dash).toMatch(/\{venueBillingOn && venueTier === 'free' && <span/);
});

test('an unverified venue is not shown a zero for a feed the server withheld', () => {
  expect(app).toMatch(/incomingFlocksUnverified: unverified/);
  expect(dash).toMatch(/venueListErrors\.incomingFlocksUnverified \|\| !venueListLoaded\.incomingFlocks\) /);
  expect(dash).toMatch(/This feed turns on once your venue is verified\./);
});

test('a claimed place is said at step one, with an address to write to', () => {
  expect(api).toMatch(/export async function checkVenueClaim\(placeId\)/);
  expect(onboarding).toMatch(/checkVenueClaim\(v\.place_id\)/);
  expect(onboarding).toMatch(/if \(r\?\.claimedByAnother\) setVenueSearchError\(/);
});

test('Roost shows the server\'s one reason instead of chips that all refuse', () => {
  expect(chat).toMatch(/setOffReason\(typeof data\?\.reason === 'string' \? data\.reason : ''\);/);
  expect(chat).toMatch(/\{offReason && \(\s*<p [^>]*>\s*\{unverifiedNote \|\| offReason\}\s*<\/p>\s*\)\}/);
  expect(chat).not.toMatch(/LEAD_IN_FREE|LEAD_IN_CHIPS/);
});

test('the deal toast, the claim repair and the intelligence labels tell the truth', () => {
  expect(dash).toMatch(/venueIsVerified \? 'Deal posted\. It is on your venue card now\.' : 'Saved\. It goes on your card once your venue is verified\.'/);
  expect(app).not.toMatch(/applyVenue\(verifiedVenue, resolvedPlaceId, resolvedPlaceId !== savedPlaceId\)/);
  expect(app).toMatch(/applyVenue\(verifiedVenue, savedPlaceId, false\);/);
  expect(app).not.toMatch(/search by name for correct one/);
  expect(app).toMatch(/h\.open === 'Open 24 hours' \|\| \(h\.close && h\.open !== 'Closed'\)/);
  // A chart of rule-engine hours is titled typical for the category (the
  // caption that said it went with the fine print).
  expect(dash).toMatch(/if \(phrase === null\) return modelVersion \? null : 'typical for your category';/);
  expect(cards).toMatch(/if \(phrase === null\) return modelVersion \? null : 'typical for your category';/);
  expect(dash).toMatch(/typical for your category/);
});

test('the In their vote count opens the list of those flocks on the Events tab', () => {
  const start = dash.indexOf('>In their vote</p>');
  expect(start).toBeGreaterThan(-1);
  const tile = dash.slice(start, dash.indexOf('</button>', start));
  expect(tile).toContain("onClick={() => setVenueTab('events')}");
  expect(tile).toContain('aria-label="See which flocks have you in their vote"');
  // And the Events tab is where that list is.
  const events = dash.slice(dash.indexOf("venueTab === 'events' && ("));
  expect(events.indexOf('Flocks with you in their vote</h3>')).toBeGreaterThan(-1);
});

test('the For venues section starts the set-up itself, with email as the second way in', () => {
  const section = landing.slice(landing.indexOf('id="venues"'), landing.indexOf('id="pricing"'));
  expect(section).toMatch(/<h2 id="lp-h-venues">Run a venue\?<\/h2>/);
  const setUp = section.search(/<a className="lp-btn lp-btn-cream" href="\/app\?venue=true&setup=1">\s*Set up your venue\s*<\/a>/);
  expect(setUp).toBeGreaterThan(-1);
  expect(setUp).toBeLessThan(section.indexOf('mailto:'));
});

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

test('an owner with a guest account can set the venue up from it, and sign-up offers the venue form first', () => {
  const signup = read('components/auth/SignupScreen.js');
  expect(profile).toMatch(/authUser\?\.role === 'admin'\) \? \[\] : \[\{ l: 'Set up your venue', s: 'venue-setup', icon: Icons\.mapPin \}\]/);
  expect(profile).toMatch(/if \(m\.s === 'venue-setup'\) \{ openVenueSetup\(\); return; \}/);
  expect(app).toMatch(/const openVenueSetup = useCallback\(\(\) => \{\s*rememberVenueIntent\(\);\s*venueRouteGenRef\.current \+= 1;\s*setShowVenueOnboarding\(true\);/);
  expect(signup).toMatch(/className="auth-venue" onClick=\{onSwitchToVenueSignup\}>\s*Run a venue\? <span>Start here<\/span>/);
  expect(app).toMatch(/onSwitchToVenueSignup=\{\(\) => \{ setVenueSetupAsked\(true\); setAuthScreen\('venue-login'\); \}\}/);
});

test('an admin gets its own door back to the console under You', () => {
  // The welcome screen offers three modes; You reopened only the venue one.
  expect(app).toMatch(/const openAdminDashboard = useCallback\(\(\) => \{\s*if \(authUser\?\.role !== 'admin'\) return;/);
  expect(profile).toMatch(/authUser\?\.role === 'admin' \? \[\{ l: 'Admin dashboard', s: 'admin', icon: Icons\.barChart \}\]/);
  expect(profile).toMatch(/if \(m\.s === 'admin'\) \{ openAdminDashboard\(\); return; \}/);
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

test('one door per mode under You, admin choices end a venue read in flight, and onboarding closing reloads the dashboard', () => {
  // The dashed Admin and Venue Dashboard buttons duplicated the Account rows,
  // and the venue one skipped the profile read.
  expect(profile).not.toMatch(/onClick=\{\(\) => setShowAdminPrompt\(true\)\}/);
  expect(profile).not.toMatch(/onClick=\{\(\) => setCurrentScreen\('venueDashboard'\)\}/);
  expect(app).toMatch(/const openAdminDashboard = useCallback\(\(\) => \{[\s\S]{0,400}?venueRouteGenRef\.current \+= 1;/);
  expect(app).toMatch(/const handleAdminModeSelect = \(\) => \{[\s\S]{0,300}?venueRouteGenRef\.current \+= 1;/);
  expect(app).toMatch(/if \(venueOnboardingWasOpenRef\.current && !showVenueOnboarding\) \{\s*venueProfileReadRef\.current \+= 1;\s*setVenueDashProfileLoaded\(false\);\s*setVenueProfileAsk\(\(n\) => n \+ 1\);/);
});
