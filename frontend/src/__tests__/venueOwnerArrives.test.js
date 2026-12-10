/**
 * A venue owner's way in, and two places it gave out.
 *
 *   1. A new owner signed up, was told to confirm their email, and the link
 *      in that email loaded the app signed in as an ordinary account with
 *      nothing saying it had come to run a venue. It opened on the consumer
 *      home screen, and nothing there leads to venue onboarding. The sign-up
 *      now leaves a mark on the device that the next load reads, and the
 *      site's venue link is honoured for an account that is not an owner yet.
 *   2. Onboarding's "already claimed by a verified owner" sentence was drawn
 *      beside the search box, which the pick itself replaces with a card, so
 *      it was never seen and the owner was refused eleven steps later.
 *   3. Any failed read of the venue profile was taken as "no venue", so a
 *      timeout opened "claim your venue" over an owner who has one.
 *   4. A list read that left before the read mark could land after the chat
 *      was open and write the old unread count back onto its row.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern=venueOwnerArrives
 */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const PORTAL = read('components', 'auth', 'VenueLoginScreen.js');
const ONBOARDING = read('screens', 'VenueOnboarding.js');

describe('the mark a venue sign-up leaves', () => {
  // eslint-disable-next-line global-require
  const { rememberVenueIntent, hasVenueIntent, forgetVenueIntent } = require('../services/venueIntent');

  beforeEach(() => window.localStorage.clear());

  test('is absent until a sign-up writes it, and gone once it is forgotten', () => {
    expect(hasVenueIntent()).toBe(false);
    rememberVenueIntent();
    expect(hasVenueIntent()).toBe(true);
    forgetVenueIntent();
    expect(hasVenueIntent()).toBe(false);
  });

  test('is a key the sign-out sweep takes', () => {
    rememberVenueIntent();
    const key = Object.keys(window.localStorage).find((k) => window.localStorage.getItem(k) === '1');
    expect(key.startsWith('flock')).toBe(true);
    const api = read('services', 'api.js');
    expect(api).toMatch(/key\.startsWith\('flock'\) && !KEEP_ON_SIGN_OUT\.has\(key\)/);
    const keep = api.slice(api.indexOf('KEEP_ON_SIGN_OUT = new Set('), api.indexOf(')', api.indexOf('KEEP_ON_SIGN_OUT = new Set(')));
    expect(keep).not.toContain(key);
  });

  test('a storage that throws costs the mark, not the page', () => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('blocked'); };
    try {
      expect(() => rememberVenueIntent()).not.toThrow();
    } finally {
      Storage.prototype.setItem = real;
    }
    expect(hasVenueIntent()).toBe(false);
  });
});

describe('where the mark is written, read and removed', () => {
  test('the portal writes it when the sign-up is left waiting on its email', () => {
    expect(PORTAL).toMatch(/if \(data\?\.emailVerificationRequired\) \{[\s\S]{0,500}?rememberVenueIntent\(\);\s*setAwaitingVerification\(true\);\s*return;/);
  });

  test('the app starts in the venue route for that load, and for the venue link', () => {
    expect(APP).toMatch(/const \[venueLoginFlag, setVenueLoginFlag\] = useState\(\(\) => \(\s*hasVenueIntent\(\)\s*\|\| \(typeof window !== 'undefined' && new URLSearchParams\(window\.location\.search \|\| ''\)\.get\('venue'\) === 'true'\)\s*\)\);/);
    expect(APP).not.toMatch(/const \[venueLoginFlag, setVenueLoginFlag\] = useState\(false\);/);
  });

  test('choosing the ordinary sign-in from the portal ends it', () => {
    expect(APP).toMatch(/onSwitchToUserLogin=\{\(\) => \{ setVenueLoginFlag\(false\); setAuthScreen\('login'\); \}\}/);
  });

  test('onboarding removes it when it finishes and when the person says they are not a venue', () => {
    expect(ONBOARDING).toMatch(/lsSet\('flockVenueOnboardingComplete', 'true'\);\s*forgetVenueIntent\(\);/);
    expect(ONBOARDING).toMatch(/onClick=\{\(\) => \{ forgetVenueIntent\(\); setShowVenueOnboarding\(false\); setUserMode\('user'\);[^\n]*Not a venue\? Back to Flock/);
  });
});

describe('a place another owner holds', () => {
  const step1 = ONBOARDING.slice(ONBOARDING.indexOf('{venueOnboardingData.googlePlaceId ? ('), ONBOARDING.indexOf("<div style={{ position: 'relative' }}>"));

  test('the sentence is drawn under the picked card', () => {
    expect(step1).toMatch(/\{venueSearchError && \(\s*<p role="alert"[^\n]*\{withSupportAddress\(venueSearchError\)\}<\/p>\s*\)\}/);
  });

  test('Continue waits while it stands', () => {
    expect(ONBOARDING).toMatch(/if \(venueOnboardingStep === 1\) return !!venueOnboardingData\.googlePlaceId && !venueSearchError;/);
  });

  test('"Not this one" still clears it', () => {
    expect(step1).toMatch(/googlePlaceId: ''[\s\S]{0,300}?setVenueSearchError\(''\);/);
  });
});

describe('a venue profile read that failed', () => {
  const src = APP.slice(APP.indexOf('const venueReadSaysNone ='), APP.indexOf('\n', APP.indexOf('const venueReadSaysNone =')));
  // eslint-disable-next-line no-new-func
  const venueReadSaysNone = new Function(`${src}; return venueReadSaysNone;`)();

  test('only a 404 says an owner has no venue', () => {
    expect(venueReadSaysNone({ status: 404 }, 'venue_owner')).toBe(true);
    expect(venueReadSaysNone({ status: 500 }, 'venue_owner')).toBe(false);
    expect(venueReadSaysNone({ status: 429 }, 'venue_owner')).toBe(false);
    expect(venueReadSaysNone(new Error('timeout'), 'venue_owner')).toBe(false);
    expect(venueReadSaysNone(undefined, 'admin')).toBe(false);
  });

  test('an account that is not an owner yet has none, whatever the read said', () => {
    expect(venueReadSaysNone({ status: 500 }, 'user')).toBe(true);
    expect(venueReadSaysNone(new Error('timeout'), undefined)).toBe(true);
  });

  test('all three reads use it, and an owner whose read failed gets the dashboard', () => {
    expect((APP.match(/if \(venueReadSaysNone\(err, authUser\?\.role\)\) setShowVenueOnboarding\(true\);\s*else \{ setShowVenueOnboarding\(false\); setCurrentScreen\('venueDashboard'\); \}/g) || []).length).toBe(2);
    expect(APP).toMatch(/\.catch\(\(err\) => \{ if \(gen === venueRouteGenRef\.current\) setShowVenueOnboarding\(err\?\.status === 404\); \}\);/);
    expect(APP).not.toMatch(/\.catch\(\(\) => \{[^\n]*setShowVenueOnboarding\(true\); \}\)/);
  });
});

describe('the unread count of the conversation on screen', () => {
  test('the plan chat clears a count written back by a late list read', () => {
    expect(APP).toMatch(/next\[fi\] = \{ \.\.\.next\[fi\], unread: 0 \};\s*return next;\s*\}\);\s*(\/\/[^\n]*\s*)*\}, \[currentScreen, selectedFlockId, selectedFlock\?\.messages, selectedFlock\?\.unread, docVisible\]\);/);
  });

  test('the DM does the same, and leaves the return-from-hidden case to the effect that marks it read', () => {
    const at = APP.indexOf("// The same late list read as the plan chat's");
    expect(at).toBeGreaterThan(APP.indexOf('const dmHiddenOnRef = useRef(null);'));
    const effect = APP.slice(at, APP.indexOf('}, [', at));
    expect(effect).toContain("if (currentScreen !== 'dmDetail' || !selectedDmId || !docVisible) return;");
    expect(effect).toContain('if (dmHiddenOnRef.current === selectedDmId) return;');
    expect(effect).toContain('setDirectMessages(prev => prev.map(d => (d.userId === selectedDmId && d.unread ? { ...d, unread: 0 } : d)));');
  });
});
