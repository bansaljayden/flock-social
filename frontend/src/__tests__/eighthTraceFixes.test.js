/**
 * What the eighth flow trace found: password rules, Discover's filter, the
 * Pro page and row, the reset link, the bill's payer, and two labels.
 *
 *   1. Settings' change-password said one rule and the server has three, so a
 *      new password was refused one rule at a time.
 *   2. Discover's category filter hid pins while the count chip and the list
 *      went on showing every venue.
 *   3. The two "nothing here" lines on the map told people to move the map,
 *      and moving the map loads nothing.
 *   4. A failed typed search left its sentence over the map after the box was
 *      emptied.
 *   5. The older of two reset links said only that it does not work.
 *   6. The bill form offered every member as the payer to somebody the server
 *      only lets name themselves.
 *   7. The Pro page with an ended session offered a Try again that could not
 *      work; a subscriber whose billing could not be read saw no Cancel and
 *      no word; the paywall said "already Pro" and left the app as it was;
 *      Back from checkout could leave the sheet locked.
 *   8. A browser that cannot do push was labelled as blocked.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern=eighthTraceFixes
 */
import { venueMatchesCategory } from '../lib/venueCategory';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const EXPLORE = read('screens', 'ExploreScreen.js');
const MAP = read('components', 'map', 'MapLibreMapView.js');
const PROFILE = read('components', 'EditProfileForm.js');
const RESET = read('components', 'auth', 'PasswordReset.js');
const CHAT = read('screens', 'ChatDetail.js');
const SHEET = read('components', 'PaywallSheet.js');
const PRO = read('website', 'ProPage.js');
const SETTINGS = read('screens', 'ProfileSettings.js');

describe('the new password in Settings', () => {
  test('is checked against all three of the server rules before it is sent', () => {
    expect(PROFILE).toContain("if (newPw && (newPw.length < 8 || !/[A-Z]/.test(newPw) || !/[0-9]/.test(newPw))) { setEditError('New password needs at least 8 characters, with one uppercase letter and one number'); return; }");
    const server = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'users.js'), 'utf8');
    expect(server).toContain("withMessage('Password must contain at least one uppercase letter')");
    expect(server).toContain("withMessage('Password must contain at least one number')");
  });

  test('and the field says them', () => {
    expect(PROFILE).toContain('placeholder="8+ characters, 1 uppercase, 1 number"');
    expect(PROFILE).not.toContain('Min 8 characters');
  });
});

describe("Discover's category filter", () => {
  const bar = { name: 'The Anchor', types: ['bar'] };
  const gym = { name: 'Iron Works', types: ['gym'] };
  const hall = { name: 'Blue Note Jazz', types: ['establishment'] };

  test('the one predicate: All shows everything, a category shows its own', () => {
    for (const v of [bar, gym, hall]) {
      expect(venueMatchesCategory(v, 'All')).toBe(true);
      expect(venueMatchesCategory(v, undefined)).toBe(true);
    }
    expect(venueMatchesCategory(gym, 'Sports')).toBe(true);
    expect(venueMatchesCategory(bar, 'Sports')).toBe(false);
    expect(venueMatchesCategory(bar, 'Nightlife')).toBe(true);
    expect(venueMatchesCategory(hall, 'Live Music')).toBe(true);
    expect(venueMatchesCategory(gym, 'Live Music')).toBe(false);
  });

  test('the count chip and the list apply it where they are drawn', () => {
    // App.js hands out one venue list under one plain name; the plan chat's
    // venue picker reads the same list and has no filter.
    expect(APP).not.toMatch(/budgetFilteredVenues: /);
    expect(EXPLORE).toMatch(/if \(!boxAheadOfPins\) \{\s*const list = budgetFilteredVenues \|\| \[\];\s*return category && category !== 'All' \? list\.filter\(\(v\) => venueMatchesCategory\(v, category\)\)\.length : list\.length;\s*\}/);
    const LIST = read('components', 'SearchResultsOverlay.js');
    expect(LIST).toMatch(/const filterOn = !!category && category !== 'All';\s*const filtered = filterOn \? budgetFilteredVenues\.filter\(\(v\) => venueMatchesCategory\(v, category\)\) : budgetFilteredVenues;/);
    // A filter that leaves nothing says so, not "try a different search".
    expect(LIST).toContain('filterOn && budgetFilteredVenues.length > 0 ? `No ${category.toLowerCase()} spots here. Pick another filter.`');
    // And the list is told the filter.
    const props = APP.slice(APP.indexOf('const searchResultsOverlayProps = {'), APP.indexOf('};', APP.indexOf('const searchResultsOverlayProps = {')));
    expect(props).toMatch(/budgetFilteredVenues,\s*category,/);
  });

  test('neither empty line tells anybody to move the map', () => {
    expect(EXPLORE).not.toMatch(/or move the map/);
    expect(MAP).not.toMatch(/or move the map/);
  });
});

describe('a failed typed search', () => {
  test('remembers its own sentence, and emptying the box takes down that sentence only', () => {
    expect(APP).toMatch(/setVenueLoadError\(userMessage\(err, 'Search is not responding\. Try again in a moment\.'\)\);\s*venueSearchErrorRef\.current = userMessage\(err, 'Search is not responding\. Try again in a moment\.'\);/);
    expect(APP).toMatch(/const said = venueSearchErrorRef\.current;\s*if \(said\) \{ venueSearchErrorRef\.current = ''; setVenueLoadError\(prev => \(prev === said \? '' : prev\)\); \}\s*return;/);
  });
});

describe('the older of two reset links', () => {
  test('says why it does not work', () => {
    expect(RESET).toMatch(/invalid: \{\s*title: 'That link does not work',\s*body: 'If you asked for more than one link, only the newest one works\.',\s*\},/);
  });
});

describe("the bill's payer", () => {
  test('somebody who did not make the plan is offered themselves for a first bill', () => {
    expect(CHAT).toMatch(/\(billSplit \|\| \(flock\.creatorId && String\(flock\.creatorId\) === String\(authUser\?\.id\)\)\) \? \(flock\.members \|\| \[\]\) : \[\]\)\.filter\(m => typeof m === 'object' && m\.id && String\(m\.id\) !== String\(authUser\?\.id\)/);
    const server = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'billing.js'), 'utf8');
    expect(server).toContain('existingBill.rows.length === 0 && payerId !== userId && userId !== flockCreatorId');
  });
});

describe('Pro on the web', () => {
  test('a session that ended shows the signed-out page, not a Try again', () => {
    expect(PRO).toContain('const [signedIn, setSignedIn] = useState(() => !!getToken());');
    expect(PRO).toMatch(/if \(!getToken\(\)\) \{ setSignedIn\(false\); setPhase\('ready'\); return; \}\s*setLoadError\(/);
  });

  test('a subscription that could not be read is said, on the page and on the row', () => {
    expect(PRO).toMatch(/\{status\.hasWebSubscription === null && \(\s*<div role="alert">\s*<p className="pro-note">Could not load your subscription just now\.<\/p>\s*<button type="button" className="pro-cta pro-cta-quiet" onClick=\{load\}>Try again<\/button>/);
    expect(SETTINGS).toContain('const statusError = (statusFailed || (premium && !!status && status.hasWebSubscription === null)) ? (');
  });

  test('the paywall tells the app when the account already has Pro', () => {
    expect(SHEET).toMatch(/if \(data\?\.isPremium\) \{\s*setLoadState\('web-pro'\);\s*(\/\/[^\n]*\s*)*onAlreadyProRef\.current\?\.\(\);/);
  });

  test('a page restored by Back from checkout is not left busy', () => {
    expect(SHEET).toMatch(/const back = \(e\) => \{ if \(e && e\.persisted\) setBusy\(false\); \};\s*window\.addEventListener\('pageshow', back\);/);
    expect(PRO).toMatch(/const back = \(e\) => \{ if \(e && e\.persisted\) setPending\(null\); \};\s*window\.addEventListener\('pageshow', back\);/);
  });
});

describe('a browser that cannot do push', () => {
  test('is not called blocked', () => {
    expect(SETTINGS).toContain("notifStatus === 'unsupported' ? 'Not available in this browser' : 'Blocked in browser'");
  });
});
