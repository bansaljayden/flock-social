// A fresh install, traced end to end on 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');
const { firstAuthScreen } = require('../components/auth/AuthOpening');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const signup = read('components/auth/SignupScreen.js');
const confirmWait = read('components/auth/useConfirmWait.js');
const login = read('components/auth/LoginScreen.js');
const calendarScreen = read('screens/CalendarScreen.js');
const exploreScreen = read('screens/ExploreScreen.js');

test('confirming the email in Safari has a way back into the app', () => {
  expect(signup).toMatch(/const confirm = useConfirmWait\(\{\s*waiting: awaitingVerification,\s*accountId: pendingUser\?\.id,\s*onConfirmed: onSignupSuccess,/);
  expect(confirmWait).toMatch(/const me = await getCurrentUser\(\);/);
  expect(confirmWait).toMatch(/if \(user\?\.email_verified && theirs\) \{\s*if \(current\(\)\) finish\(user\);/);
  expect(signup).toMatch(/I opened the link, continue/);
  expect(confirmWait).toMatch(/Not confirmed yet\. Open the link in the email, then come back and tap this again\./);
});

test('a fresh install opens on sign-in, and both doors stay reachable', () => {
  // On a short viewport that line is never on screen, so the credentials cannot be used
  // and the account reads as broken.
  expect(app).toMatch(/const \[authScreen, setAuthScreen\] = useState\(\(\) => \{/);
  expect(app).toMatch(/const first = firstAuthScreen\(window\.location\.pathname, window\.location\.search\);/);
  expect(firstAuthScreen('/app', '')).toBe('login');
  expect(firstAuthScreen('/', '?venue=1&setup=1')).toBe('login');
  // The deep link from the marketing site's Create account CTA still has to
  // pick signup, or that button goes to the wrong screen.
  expect(firstAuthScreen('/signup', '')).toBe('signup');
  expect(firstAuthScreen('/signup', '?venue=true')).toBe('signup');
  expect(firstAuthScreen('/app', '?venue=true&setup=1&find=Escape%20Room')).toBe('setup');
  // And the way BACK to account creation has to stay on the sign-in screen,
  // because that is now the only door a new arrival is shown.
  expect(login).toMatch(/New here\?/);
  expect(login).toMatch(/onClick=\{\(\) => onSwitchToSignup\(email\)\}/);
});

// The invite page's Join and the site's Create account send somebody with no account to
// /signup.
describe('which auth screen a session ending leaves', () => {
  const src = app.replace(/\r\n/g, '\n');
  const start = src.indexOf('const endSession = useCallback(');
  const fnStart = src.indexOf('(note, opts) => {', start);
  const fnEnd = src.indexOf('\n  }, []);', fnStart);
  const fnText = src.slice(fnStart, fnEnd + '\n  }'.length);

  // The note a friend's /add/ link puts over the sign-in form, and the code it promises,
  // which the sign-out sweeps with the rest of the account (lib/friendCode.js).
  const ADD_FRIEND_NOTE = 'friend link note';
  const run = (ranHere, { codeKept = null, noteBefore = '' } = {}) => {
    const screens = [];
    let note = noteBefore;
    const ref = (current) => ({ current });
    const make = new Function(
      'sessionEndedRef', 'sessionEndedByRevokeRef', 'sessionLiveRef',
      'unregisterPushToken', 'forgetDeliveredNotifications', 'disconnectSocket', 'logout',
      'setAuthUser', 'setAuthScreen', 'setVenueLoginFlag', 'setSessionNote',
      'setInviteNote', 'SIGNED_OUT_LINK_NOTES', 'pendingFriendCode', 'setLinkNote', 'lsGet',
      `return ${fnText};`,
    );
    const endSession = make(
      ref(false), ref(false), ref(ranHere),
      () => Promise.resolve(), () => {}, () => {}, () => Promise.resolve(),
      () => {}, (s) => screens.push(s), () => {}, () => {},
      (next) => { note = typeof next === 'function' ? next(note) : next; },
      { addFriend: ADD_FRIEND_NOTE }, () => codeKept,
      (next) => { run.linkNote = next; },
      (key) => localStorage.getItem(key),
    );
    run.linkNote = undefined;
    endSession('Your session expired. Sign in again to pick up where you left off.');
    run.lastNote = note;
    return screens;
  };

  test('the extraction found the function it is meant to run', () => {
    expect(start).toBeGreaterThan(-1);
    expect(fnStart).toBeGreaterThan(start);
    expect(fnText).toContain('setAuthScreen(');
  });

  test('after a session that ran on this page, back to sign-in', () => {
    expect(run(true)).toEqual(['login']);
    // The email link's note went with the session it was about.
    expect(run.linkNote).toBe('');
  });

  test('a venue owner signing out goes back to the venue portal', () => {
    localStorage.setItem('flockUserMode', 'venue');
    try {
      expect(run(true)).toEqual(['venue-login']);
    } finally {
      localStorage.removeItem('flockUserMode');
    }
  });

  test('at a boot that finds the stored session already dead, the screen the page opened on stays', () => {
    expect(run(false)).toEqual([]);
  });

  // A friend's link note says a code is waiting for the sign-in.
  test('the friend-link note goes only with the code it promised', () => {
    run(true, { codeKept: null, noteBefore: ADD_FRIEND_NOTE });
    expect(run.lastNote).toBe('');
    run(false, { codeKept: 'FLOCK-ABCDEFGH', noteBefore: ADD_FRIEND_NOTE });
    expect(run.lastNote).toBe(ADD_FRIEND_NOTE);
    run(true, { codeKept: null, noteBefore: 'an invite note' });
    expect(run.lastNote).toBe('an invite note');
  });
});

test('every ask for location on a first run carries the control', () => {
  // The window is wide enough for the three-sentence gate (the ask, the
  // wait, the failure) that sits between the heading and the control.
  const events = exploreScreen.slice(exploreScreen.indexOf('Events need your location'), exploreScreen.indexOf('Events need your location') + 2400);
  expect(events).toMatch(/if \(!locationEnabled\) toggleLocation\(true\); else requestUserLocation\(true\);/);
  // The control reads Continue, the word Apple asks of a message shown before
  // a system permission prompt (Guideline 5.1.1(iv)), not Turn on.
  expect(events).toMatch(/: 'Continue'\}<\/button>/);
  expect(events).not.toMatch(/Turn on location/);
  expect(exploreScreen).toMatch(/Finding where you are\. Venues near you show up once that lands\./);
});

test('the events gate reads the list once a location lands, and says what it is doing', () => {
  expect(app).toMatch(/if \(!showEventsView \|\| !userLocation\) return;\s*if \(featuredEvents \|\| featuredEventsLoading \|\| featuredEventsError\) return;\s*fetchFeaturedEvents\(`\$\{userLocation\.lat\},\$\{userLocation\.lng\}`, eventsSearchQuery\);/);
  const events = exploreScreen.slice(exploreScreen.indexOf('Events need your location'), exploreScreen.indexOf('Events need your location') + 2400);
  expect(events).toMatch(/Finding where you are\. Events near you show up once that lands\./);
  expect(events).toMatch(/Could not get your location just now\. Try again\./);
  expect(events).toMatch(/Turn it on in Settings, then come back\./);
  expect(events).toMatch(/disabled=\{locationLoading\}/);
});

test('the empty calendar has a next action', () => {
  // Asserted before the slice: indexOf returning -1 would make the window an
  // empty string, and an empty window passes nothing rather than failing loudly.
  expect(calendarScreen).toContain('Nothing on this day');
  const plans = calendarScreen.slice(calendarScreen.indexOf('Nothing on this day'), calendarScreen.indexOf('Nothing on this day') + 900);
  expect(plans).toMatch(/setCurrentTab\('home'\); setCurrentScreen\('create'\);/);
  expect(plans).toMatch(/Start a flock/);
});

// Opening Birdie asks for location only on a device that has never answered.
test('opening Birdie does not reload the map on a device that already has a location', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'App.js'), 'utf8');
  // Birdie on the Nest's page ('inline') asks the same way.
  const start = app.indexOf("if (aiChatMode !== 'panel' && aiChatMode !== 'fullscreen' && aiChatMode !== 'inline') return;");
  expect(start).toBeGreaterThan(-1);
  const effect = app.slice(start, app.indexOf('}, [aiChatMode]);', start));
  expect(effect).toMatch(/if \(userLocation \|\| localStorage\.getItem\('flock_user_lat'\) !== null\) return;\s*requestUserLocation\(\);/);
});
