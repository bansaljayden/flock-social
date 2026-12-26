/** WHERE a notification tap lands — the client half. */

const fs = require('fs');
const path = require('path');

const { intentFromData, intentFromUrl } = require('../services/pushNavigation');

const REPO = path.resolve(__dirname, '..', '..', '..');
// Normalised to LF: these files are CRLF on disk, and a multi-line assertion
// written with \n would pass on one checkout convention and fail on the other.
const readSource = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = readSource('frontend', 'src', 'App.js');
// The intent that sets highlightedInviteId is still App.js's; the card that reads it and
// calls itself out is in the list, so the pin on the card reads this file.
const CHAT_LIST = readSource('frontend', 'src', 'screens', 'ChatListScreen.js');
const FIREBASE_SERVICE = readSource('backend', 'services', 'firebaseService.js');

describe('a tapped invite lands on the invite', () => {
  test('flock_invite is its own destination, never the chat', () => {
    expect(intentFromData({ type: 'flock_invite', flockId: '12', fromUserId: '3' }))
      .toEqual({ screen: 'flockInvite', flockId: 12, type: 'flock_invite' });
  });

  test('the link form the backend emits resolves to the same place', () => {
    expect(intentFromUrl('/?invite=12'))
      .toEqual({ screen: 'flockInvite', flockId: 12, type: 'link' });
  });

  test('an invite with no usable id is dropped rather than pointed somewhere', () => {
    for (const bad of [{}, { flockId: '0' }, { flockId: 'abc' }, { flockId: '-1' }]) {
      expect(intentFromData({ type: 'flock_invite', ...bad })).toBeNull();
    }
    expect(intentFromUrl('/?invite=0')).toBeNull();
  });

  test('every link a notification carries opens the app, not the website', () => {
    const index = readSource('frontend', 'src', 'index.js');
    const params = index.match(/const APP_INTENT_PARAMS = \[([^\]]*)\]/)[1].match(/\w+/g);
    const links = FIREBASE_SERVICE.slice(FIREBASE_SERVICE.indexOf('function deepLinkPath('), FIREBASE_SERVICE.indexOf('function absoluteLink('));
    const used = [...links.matchAll(/[`']\/\?(\w+)=/g)].map((m) => m[1]);
    expect(used).toEqual(expect.arrayContaining(['dm', 'tab', 'venue', 'invite', 'flock']));
    expect(used.filter((p) => !params.includes(p))).toEqual([]);

    // The worker tells the app from the website by the same addresses.
    const worker = readSource('frontend', 'public', 'firebase-messaging-sw.js');
    expect(worker.match(/var APP_PARAMS = \[([^\]]*)\]/)[1].match(/\w+/g)).toEqual(params);
    const appPath = new RegExp(worker.match(/var APP_PATH = \/(.*)\/;/)[1]);
    for (const p of ['/app', '/app/x', '/signup', '/checkin/abc', '/f/3', '/flock/3', '/dm/3']) expect([p, appPath.test(p)]).toEqual([p, true]);
    for (const p of ['/', '/tonight', '/i/abc', '/apple', '/plan/abc', '/w/abc']) expect([p, appPath.test(p)]).toEqual([p, false]);
  });

  test('App.js routes the invite intent to the plans list, not to a chat', () => {
    // The pending-invite card is on the plans list and already carries Accept, Decline,
    // the plan name and the host name, so it IS the decision.
    expect(APP).toMatch(/intent\.screen === 'flockInvite'/);
    expect(APP).toMatch(/setPushInviteFlockId\(intent\.flockId\)/);
  });

  test('resolution waits for the lists, because a cold start has neither yet', () => {
    // A tap that LAUNCHES the app delivers its intent before GET /api/flocks
    // has answered, so the invite is in neither list at the moment it arrives.
    expect(APP).toMatch(/if \(!pushInviteFlockId \|\| flocksLoading\) return;/);
    // Three outcomes, and none of them is the "this plan isn't open anymore"
    // panel: still invited, already joined, or genuinely gone.
    expect(APP).toMatch(/pendingFlockInvites\.some\(f => f\.id === pushInviteFlockId\)/);
    expect(APP).toMatch(/flocks\.some\(f => f\.id === pushInviteFlockId\)/);
    expect(APP).toMatch(/That invite is no longer open\./);
  });

  const invitedEffect = (reread = { current: null }) => {
    const at = APP.indexOf('if (!pushInviteFlockId || flocksLoading) return;');
    const start = APP.lastIndexOf('useEffect(() => {', at);
    const end = APP.indexOf('\n  }, [', at);
    const body = APP.slice(start + 'useEffect('.length, end + '\n  }'.length);
    const NAMES = ['pushInviteFlockId', 'flocksLoading', 'flocksError', 'pendingFlockInvites', 'flocks',
      'setHighlightedInviteId', 'setSelectedFlockId', 'setCurrentTab', 'setCurrentScreen', 'showToast', 'setPushInviteFlockId',
      'loadFlocks', 'pushInviteRereadRef'];
    return (state) => {
      const calls = { setHighlightedInviteId: jest.fn(), setSelectedFlockId: jest.fn(), setCurrentTab: jest.fn(), setCurrentScreen: jest.fn(), showToast: jest.fn(), setPushInviteFlockId: jest.fn(), loadFlocks: jest.fn() };
      const scope = { ...state, ...calls, pushInviteRereadRef: reread };
      new Function(...NAMES, `return ${body};`)(...NAMES.map((n) => scope[n]))();
      return calls;
    };
  };

  test('an invite newer than the lists on screen is looked for again before it is called closed', () => {
    const run = invitedEffect();
    const older = { pushInviteFlockId: 12, flocksLoading: false, flocksError: '', pendingFlockInvites: [], flocks: [{ id: 3 }] };
    const first = run(older);
    expect(first.loadFlocks).toHaveBeenCalledTimes(1);
    expect(first.showToast).not.toHaveBeenCalled();
    expect(first.setPushInviteFlockId).not.toHaveBeenCalled();

    const found = run({ ...older, pendingFlockInvites: [{ id: 12 }] });
    expect(found.setHighlightedInviteId).toHaveBeenCalledWith(12);

    // Missing from a fresh read too: closed, and read once only.
    run(older);
    const gone = run(older);
    expect(gone.loadFlocks).not.toHaveBeenCalled();
    expect(gone.showToast).toHaveBeenCalledWith('That invite is no longer open.');
    expect(gone.setPushInviteFlockId).toHaveBeenCalledWith(null);
  });

  test('a failed list read holds the tap, rather than calling a live invite closed', () => {
    // On a cold start whose GET /api/flocks fails, loading ends with both lists empty and
    // flocksError set.
    const run = invitedEffect();
    const failed = run({ pushInviteFlockId: 12, flocksLoading: false, flocksError: 'Your flocks are not loading right now.', pendingFlockInvites: [], flocks: [] });
    expect(failed.showToast).not.toHaveBeenCalled();
    expect(failed.setPushInviteFlockId).not.toHaveBeenCalled();

    // The retry answers: the invite is there, and the tap lands on its card.
    const answered = run({ pushInviteFlockId: 12, flocksLoading: false, flocksError: '', pendingFlockInvites: [{ id: 12 }], flocks: [] });
    expect(answered.setHighlightedInviteId).toHaveBeenCalledWith(12);
    expect(answered.showToast).not.toHaveBeenCalled();
    expect(answered.setPushInviteFlockId).toHaveBeenCalledWith(null);
  });

  test('the card the tap meant is called out on the list', () => {
    expect(CHAT_LIST).toMatch(/const tapped = highlightedInviteId === f\.id;/);
    expect(APP).toMatch(/setHighlightedInviteId/);
  });
});

describe('a chat screen opened for a flock we do not have is honest about it', () => {
  test('getSelectedFlock no longer falls back to somebody else\'s plan', () => {
    const line = APP.split('\n').find((l) => l.includes('const getSelectedFlock ='));
    expect(line).toBeTruthy();
    // `|| flocks[0]` silently rendered a DIFFERENT plan: its venue, its roster, its
    // messages, with every control on the screen wired to it.
    expect(line).not.toMatch(/\|\|\s*flocks\[0\]/);
    expect(line).toMatch(/flocks\.find\(f => f\.id === selectedFlockId\)/);
  });

  test('the selectedFlock the read cursor and Opened receipt use has no fallback either', () => {
    // The receipts take their message id from this memo.
    const start = APP.indexOf('const selectedFlock = useMemo(');
    expect(start).toBeGreaterThan(-1);
    const memo = APP.slice(start, APP.indexOf(');', start));
    expect(memo).not.toMatch(/\|\|\s*flocks\[0\]/);
    expect(memo).toMatch(/flocks\.find\(f => f\.id === selectedFlockId\)/);
    // And no other line in App.js reintroduces the fallback in code.
    const code = APP.split('\n').filter((l) => !l.trim().startsWith('//'));
    expect(code.filter((l) => /\|\|\s*flocks\[0\]/.test(l))).toEqual([]);
  });

  test('the empty state does not call a plan deleted while the list is still loading', () => {
    const start = APP.indexOf('const MissingFlockPanel = useCallback(() => (flocksLoading ? (');
    expect(start).toBeGreaterThan(-1);
    const panel = APP.slice(start, APP.indexOf('[flocksLoading, currentScreen, colors]);', start));
    expect(panel).toMatch(/flocksLoading \? \(\s*<OpeningScreenSkeleton[\s\S]*?label="Opening your plan"/);
    expect(panel.indexOf("This flock isn't open anymore")).toBeGreaterThan(panel.indexOf('label="Opening your plan"'));
  });
});

describe('a notification opens the surface it names', () => {
  const cases = [
    ['bill_created', 'bill'],
    ['bill_settled', 'bill'],
    // The payer's reminder lands on the bill, where Settle Up is.
    ['bill_reminder', 'bill'],
    ['budget_ready', 'budget'],
    ['budget_reminder', 'budget'],
    ['crowd_alert', 'plan'],
    ['flock_updated', 'plan'],
    ['flock_cancelled', 'plan'],
    // "The votes are in" lands on the vote panel, where the host's Confirm is
    // on every venue; the plan screen's Lock it in needs a venue already set.
    ['flock_votes_in', 'votes'],
  ];

  test.each(cases)('%s carries the %s surface, not just the flock', (type, view) => {
    expect(intentFromData({ type, flockId: '12' }))
      .toEqual({ screen: 'flock', flockId: 12, view, type });
    expect(intentFromUrl(`/?flock=12&view=${view}`))
      .toEqual({ screen: 'flock', flockId: 12, view, type: 'link' });
  });

  test('the chat stays the default for everything that IS the conversation', () => {
    for (const type of ['flock_message', 'flock_rsvp', 'flock_confirmed', 'guest_rsvp']) {
      expect(intentFromData({ type, flockId: '12' }))
        .toEqual({ screen: 'flock', flockId: 12, type });
    }
    // And the bare link keeps the exact shape it always had, so a notification
    // sent before `view` existed still routes.
    expect(intentFromUrl('/?flock=12'))
      .toEqual({ screen: 'flock', flockId: 12, type: 'link' });
  });

  test('a view the client does not know is ignored rather than obeyed', () => {
    expect(intentFromUrl('/?flock=12&view=../admin'))
      .toEqual({ screen: 'flock', flockId: 12, type: 'link' });
  });

  test('the score lands on the score, which is on the profile', () => {
    expect(intentFromData({ type: 'attendance_marked', flockId: '12', fromUserId: '3' }))
      .toEqual({ screen: 'friends', tab: 'profile', type: 'attendance_marked' });
  });

  // The votes and money sheets over the chat are run in chatThreadSwitch.test.js.
  test('App.js opens the plan screen for the plan', () => {
    expect(APP).toMatch(/if \(intent\.view === 'plan'\) \{\s*\n\s*setCurrentScreen\('detail'\);/);
  });

  test('the client map and the server map name the same surfaces', () => {
    const serverBlock = FIREBASE_SERVICE.slice(
      FIREBASE_SERVICE.indexOf('const FLOCK_VIEW = {'),
      FIREBASE_SERVICE.indexOf('function deepLinkPath')
    );
    for (const [type, view] of cases) {
      expect(serverBlock).toContain(`${type}: '${view}'`);
    }
  });
});

describe('every type the app declares has somewhere to go', () => {
  test('a moderation alert reaches the moderation surface', () => {
    expect(intentFromData({ type: 'moderation_report', reportId: '3' }))
      .toEqual({ screen: 'admin', type: 'moderation_report' });
    // The address-bar form opens the admin console (App.js), not the queue:
    // as an intent it redirected to /admin/moderation and beat the console.
    expect(intentFromUrl('/?admin=true')).toBeNull();
  });

  test('an SOS tap opens the alert modal from its own payload, with the location it carries', () => {
    // The payload carries who and where, so the tap resolves with no server round trip.
    expect(intentFromData({
      type: 'safety_alert', fromUserId: '7', fromUserName: 'Ava',
      latitude: '40.05', longitude: '-75.12', at: '2026-08-27T04:00:00.000Z',
    })).toEqual({
      screen: 'safety', userId: 7, name: 'Ava',
      lat: 40.05, lng: -75.12, at: '2026-08-27T04:00:00.000Z', type: 'safety_alert',
    });
    // No shared location: the two coordinate keys are absent from the payload,
    // and the intent reports them as null rather than as some default place.
    expect(intentFromData({ type: 'safety_alert', fromUserId: '7', fromUserName: 'Ava', at: 'x' }))
      .toEqual({ screen: 'safety', userId: 7, name: 'Ava', lat: null, lng: null, at: 'x', type: 'safety_alert' });
    // No sender id is not a usable alert.
    expect(intentFromData({ type: 'safety_alert', fromUserName: 'Ava' })).toBeNull();
  });

  test('the stand-down push clears the alarm it follows', () => {
    // Until now the one type with no branch at all: the tap resolved to null,
    // landed on home, and the full-screen SOS from the earlier push stayed up.
    expect(intentFromData({ type: 'safety_alert_cancelled', fromUserId: '7', fromUserName: 'Ava' }))
      .toEqual({ screen: 'safety', cancelled: true, userId: 7, name: 'Ava', type: 'safety_alert_cancelled' });
    expect(intentFromData({ type: 'safety_alert_cancelled', fromUserName: 'Ava' })).toBeNull();
    const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
    const branch = APP.slice(APP.indexOf("intent.screen === 'safety' && intent.cancelled"), APP.indexOf("} else if (intent.screen === 'safety') {"));
    expect(branch).toMatch(/const from = String\(intent\.userId\);/);
    expect(branch).toMatch(/setSafetyAlert\(\(prev\) => \(prev && prev\.userId === from && standDownCovers\(prev\.at, intent\.at\) \? null : prev\)\);/);
    expect(branch).toMatch(/says they are OK/);
    // Its live fields are a name and a location, so it deliberately gets NO deep-link
    // URL: a cold web tap lands on the app, never a coordinate in the address bar.
    expect(FIREBASE_SERVICE).toMatch(/if \(type === 'safety_alert'\) return '\/';/);
  });

  test('the App.js safety branch feeds the same modal the live socket handler does', () => {
    expect(APP).toContain("intent.screen === 'safety'");
    // Both the tap branch and the onSafetyAlert socket handler build the modal
    // object, so both must set it through the same setter.
    expect((APP.match(/setSafetyAlert\(\{/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  test('the admin intent is role-checked, waits for the account, and opens the queue itself', () => {
    expect(APP).toMatch(/if \(!pushAdminIntent \|\| !authUser\) return;/);
    // The destination is the moderation console, not the analytics dashboard.
    expect(APP).toMatch(/if \(authUser\.role === 'admin'\) window\.location\.assign\('\/admin\/moderation'\);/);
    expect(FIREBASE_SERVICE).toContain("if (type === 'moderation_report') return '/admin/moderation';");
  });

  test('an accepted request names the friend whose chat it opens, on both paths', () => {
    expect(intentFromData({ type: 'friend_accepted', fromUserId: '4' }))
      .toEqual({ screen: 'friends', tab: 'profile', friendId: 4, type: 'friend_accepted' });
    expect(intentFromUrl('/?tab=you&friend=4'))
      .toEqual({ screen: 'friends', tab: 'profile', friendId: 4, type: 'link' });
    // Nobody usable named: You, as before.
    for (const fromUserId of [undefined, '', '0', 'abc']) {
      expect(intentFromData({ type: 'friend_accepted', fromUserId }))
        .toEqual({ screen: 'friends', tab: 'profile', type: 'friend_accepted' });
    }
    expect(intentFromUrl('/?tab=you&friend=0')).toEqual({ screen: 'friends', tab: 'profile', type: 'link' });
    // A score that changed is about the reader, whoever marked it.
    expect(intentFromData({ type: 'attendance_marked', flockId: '3', fromUserId: '4' }))
      .toEqual({ screen: 'friends', tab: 'profile', type: 'attendance_marked' });
  });

  test("the new friend's chat is opened by the one opener that names it, and only for a friend", () => {
    // The browser suite (tools/e2e/chat.spec.js) drives the tap itself.
    const start = APP.indexOf('if (!pushNewFriendId || !authUser?.id) return undefined;');
    expect(start).toBeGreaterThan(-1);
    const effect = APP.slice(start, APP.indexOf('}, [pushNewFriendId, authUser?.id, onYouPage]);', start));
    expect(effect.length).toBeLessThan(1200);
    expect(effect).toContain('getFriends()');
    expect(effect).toMatch(/if \(!friend\) return;[\s\S]*startNewDmWithUserRef\.current\(friend\);/);
    expect(effect).toContain('if (!onYouPage) { setPushNewFriendId(null); return undefined; }');
  });

  test('a friend request opens Add Friends on the request itself', () => {
    // It used to stop at the You page, two taps short of the request.
    expect(intentFromData({ type: 'friend_request', fromUserId: '4' }))
      .toEqual({ screen: 'addFriends', tab: 'requests', type: 'friend_request' });
    // The link form, for a web tap with no Flock tab open.
    expect(intentFromUrl('/?tab=requests')).toEqual({ screen: 'addFriends', tab: 'requests', type: 'link' });
    expect(FIREBASE_SERVICE).toContain("if (type === 'friend_request') return '/?tab=requests';");
    expect(readSource('frontend', 'public', 'firebase-messaging-sw.js')).toContain("friend_request: '/?tab=requests',");
    expect(APP).toMatch(/\} else if \(intent\.screen === 'addFriends'\) \{[\s\S]{0,400}setAddFriendsTab\(intent\.tab === 'requests' \? 'requests' : 'username'\);\s*setCurrentScreen\('addFriends'\);/);
  });

  test("a friend's /add/ link is a code to ask about, never a request on its own", () => {
    expect(intentFromUrl('https://www.flockcorp.com/add/FLOCK-NJQXUGUM'))
      .toEqual({ screen: 'addFriend', code: 'FLOCK-NJQXUGUM', type: 'link' });
    // Any case, without the prefix, with a trailing slash: the one reader.
    expect(intentFromUrl('https://flockcorp.com/add/flock-njqxugum/')).toEqual({ screen: 'addFriend', code: 'FLOCK-NJQXUGUM', type: 'link' });
    expect(intentFromUrl('/add/NJQXUGUM')).toEqual({ screen: 'addFriend', code: 'FLOCK-NJQXUGUM', type: 'link' });
    // A link whose code cannot be read opens nothing.
    expect(intentFromUrl('/add/not-a-code')).toBeNull();
    expect(intentFromUrl('/add/')).toBeNull();
    // App.js keeps the code and raises the sheet that asks; the branch itself
    // sends nothing.
    const branch = APP.slice(APP.indexOf("} else if (intent.screen === 'addFriend' && intent.code) {"), APP.indexOf("} else if (intent.screen === 'home') {"));
    expect(branch).toMatch(/openFriendLinkRef\.current\(intent\.code\);/);
    expect(branch).not.toMatch(/addFriendByCode|sendFriendCode|sendFriendRequest/);
  });

  test('a free-tonight pulse opens the Nest, where the answer is', () => {
    expect(intentFromData({ type: 'availability_pulse', fromUserId: '4' }))
      .toEqual({ screen: 'home', type: 'availability_pulse' });
    expect(intentFromUrl('/?tab=home')).toEqual({ screen: 'home', type: 'link' });
  });

  test('a cancellation with no flock left opens the plans list', () => {
    // The row is deleted, so the payload carries no id: there is nothing for
    // the visibility gate to check and no screen to open.
    expect(intentFromData({ type: 'flock_cancelled' }))
      .toEqual({ screen: 'flocks', type: 'flock_cancelled' });
    expect(intentFromUrl('/?tab=chat')).toEqual({ screen: 'flocks', type: 'link' });
  });

  test('a table alert opens the venue dashboard\'s Tables tab, on both paths a tap can arrive on', () => {
    // The owner's push that a table has waited for a server or needs clearing.
    expect(intentFromData({ type: 'table_alert', table: '3', state: 'w' }))
      .toEqual({ screen: 'venueTables', type: 'table_alert' });
    expect(intentFromUrl('/?venue=tables')).toEqual({ screen: 'venueTables', type: 'link' });
    // The venue sign-in arrival is not an intent; App.js reads it directly.
    expect(intentFromUrl('/?venue=true')).toBeNull();
    // The service worker's fallback for a notification with no link agrees.
    const SW = readSource('frontend', 'public', 'firebase-messaging-sw.js');
    expect(SW).toContain("table_alert: '/?venue=tables',");
  });

  test('App.js finishes the table alert once the dashboard is open and the tab is in its bar', () => {
    expect(APP).toContain("} else if (intent.screen === 'venueTables') {");
    expect(APP).toMatch(/setPushTablesIntent\(true\);/);
    // The role check the dashboard's own redirect makes, then the dashboard's
    // own door, then the tab, and never a second pull once the owner has left.
    expect(APP).toMatch(/if \(!pushTablesIntent \|\| !authUser\) return;\s*if \(authUser\.role !== 'venue_owner' && authUser\.role !== 'admin'\) \{\s*setPushTablesIntent\(false\);\s*return;\s*\}/);
    expect(APP).toMatch(/if \(currentScreen !== 'venueDashboard'\) \{\s*if \(pushTablesReachedRef\.current\) \{\s*pushTablesReachedRef\.current = false;\s*setPushTablesIntent\(false\);\s*return;\s*\}\s*openVenueDashboard\(\);\s*return;\s*\}/);
    expect(APP).toMatch(/if \(ownerTablesSeen\) \{\s*setVenueTab\('tables'\);\s*\} else if \(ownerTables === undefined\) \{/);
    // The boot routing is left to the dashboard's own door for this tap.
    expect(APP).toContain("if (intent.screen !== 'safety' && intent.screen !== 'admin' && intent.screen !== 'venueTables') launchChoseScreenRef.current = true;");
  });

  describe('a tap while something is open over the app', () => {
    const start = APP.indexOf('useEffect(() => onPushNavigate((intent) => {');
    const handler = APP.slice(start, APP.indexOf('}), [showToast, loadFlocks, authUser?.id]);', start));
    const at = APP.indexOf('  clearTopRef.current = (asked, type) => {');
    const closer = APP.slice(at, APP.indexOf('\n  };\n', at) + 5);

    // Every name the closer calls, as a spy that writes down what it was given.
    const run = (state = {}, asked = 'dm', type = 'link') => {
      const calls = {};
      const names = [...new Set([...closer.matchAll(/\b((?:set|close)[A-Z][A-Za-z]*)\(/g)].map((m) => m[1]))];
      const scope = {
        clearTopRef: {}, friendLinkSheetRef: { current: null }, sosArmed: false, sosAlertSending: false, sosStandingDown: false, ...state,
      };
      names.forEach((n) => { scope[n] = (v) => { calls[n] = v === undefined ? 'called' : v; }; });
      // eslint-disable-next-line no-new-func
      new Function(...Object.keys(scope), `${closer}\nclearTopRef.current(${JSON.stringify(asked)}, ${JSON.stringify(type)});`)(...Object.values(scope));
      return calls;
    };

    test('what is on top closes before the screen is chosen, for every tap that asks for one', () => {
      const closes = handler.indexOf("if (intent.screen !== 'safety' && intent.screen !== 'admin') clearTopRef.current(intent.screen, intent.type);");
      expect(closes).toBeGreaterThan(-1);
      expect(closes).toBeLessThan(handler.indexOf('setCurrentScreen('));
      // A votes or money tap opens its sheet after that.
      expect(closes).toBeLessThan(handler.indexOf('openSheet(true)'));
    });

    test('everything the app can draw over a screen is closed', () => {
      const calls = run();
      // The pieces of state that draw an overlay, read off the app's own markup after the screens.
      // Those over the tab bar sit ten spaces in, the rest six.
      const from = APP.lastIndexOf('          {userProfileTarget && (');
      const toast = APP.indexOf('<ToastRegion ', from);
      const gatesOf = (text, indent) => [...text.matchAll(/^( +)\{\(*([a-z][A-Za-z]*)\b[^\n]*&& \($/gm)]
        .filter((m) => m[1].length === indent).map((m) => m[2]);
      const gates = [
        ...gatesOf(APP.slice(from, toast), 10), ...gatesOf(APP.slice(from, toast), 6),
        ...gatesOf(APP.slice(toast, APP.indexOf('const SESSION_END_COPY = {')), 6),
      ].filter((name) => APP.includes(`const [${name}, `));
      expect(gates).toEqual(expect.arrayContaining(['userProfileTarget', 'paywallTrigger', 'showSearchResults', 'eventDetail', 'qrScannerOpen', 'showCameraViewfinder', 'showPaymentPicker', 'venueDetailModal', 'showAttendanceModal']));
      const closerOf = {
        userProfileTarget: 'closeUserProfile',
        showCameraViewfinder: 'closeCameraViewfinder',
        showPaymentPicker: 'setPaymentPickerOpen',
        venueDetailModal: 'closeVenueDetailSheet',
      };
      // The alarm itself is what a safety tap opens.
      for (const gate of gates.filter((g) => g !== 'safetyAlert')) {
        expect([gate, Object.keys(calls)]).toEqual([gate, expect.arrayContaining([closerOf[gate] || `set${gate[0].toUpperCase()}${gate.slice(1)}`])]);
      }
      // The ones drawn by a function or that keep their own gate.
      for (const name of ['setShowSOS', 'closeMapsChooser', 'setShowPicModal', 'setCropImageSrc', 'setAiChatMode', 'setShowAdminPrompt', 'setShowNewDmModal', 'setVerifyPrompt', 'setModerationTarget', 'setPaymentFallback']) {
        expect(Object.keys(calls)).toContain(name);
      }
      // Birdie on the Nest's own page is part of that page.
      expect(calls.setAiChatMode('fullscreen')).toBe('bubble');
      expect(calls.setAiChatMode('inline')).toBe('inline');
    });

    test('an SOS being armed, sent or called off stays up, and typed words are left alone', () => {
      expect(run().setShowSOS).toBe(false);
      for (const busy of ['sosArmed', 'sosAlertSending', 'sosStandingDown']) {
        expect(run({ [busy]: true })).not.toHaveProperty('setShowSOS');
      }
      expect(closer).not.toMatch(/setChatInput|setPendingImage|setDmPendingImage|setFlockReplyingTo/);
    });

    test('a friend\'s code is forgotten only when its sheet was up, and a friend link leaves that to its own opener', () => {
      expect(run()).not.toHaveProperty('closeFriendLink');
      const up = { friendLinkSheetRef: { current: { code: 'X' } } };
      expect(run(up)).toHaveProperty('closeFriendLink');
      // The same link twice a moment apart is the same sheet, not a second read.
      expect(run(up, 'addFriend')).not.toHaveProperty('closeFriendLink');
    });

    test('the plan an invite just joined opens under a friend or a place kept through the same sign-in', () => {
      const up = { friendLinkSheetRef: { current: { code: 'X' } } };
      const joined = run(up, 'flock', 'invite_link');
      expect(joined).not.toHaveProperty('closeFriendLink');
      expect(joined).not.toHaveProperty('closePlanLink');
      expect(joined).toHaveProperty('setVerifyPrompt');
      expect(run(up, 'flock', 'flock_message')).toMatchObject({ closeFriendLink: 'called', closePlanLink: 'called' });
      expect(fs.readFileSync(path.join(__dirname, '..', 'services', 'inviteHandoff.js'), 'utf8')).toContain("type: 'invite_link' }");
    });

    test('an invite link tapped again may ask for the confirmed email again', () => {
      const branch = handler.slice(handler.indexOf("intent.screen === 'invite' && intent.token"), handler.indexOf("intent.screen === 'checkin'"));
      expect(branch).toContain('inviteVerifyAskedRef.current = false;');
      expect(branch.indexOf('inviteVerifyAskedRef.current = false;')).toBeLessThan(branch.indexOf('loadFlocks();'));
    });

    test('the sheets of Settings are not left waiting for the next visit', () => {
      expect(run()).toMatchObject({ setShowDeleteAccount: false, setShowExportData: false, setUnblockTarget: null, setShowTimeEditor: false });
    });

    test('a tap for the chat that is already open closes its photo and shows its newest message', () => {
      expect(run().setTapSeq(4)).toBe(5);
      for (const [file, id, shut] of [['ChatDetail.js', 'flock.id', 'setPlusOpen(false);'], ['DmDetail.js', 'selectedDmId', 'setDmPlusOpen(false);']]) {
        const screen = readSource('frontend', 'src', 'screens', file);
        const end = screen.indexOf('}, [tapSeq]);');
        const effect = screen.slice(screen.lastIndexOf('React.useEffect(() => {', end), end);
        expect(screen).toMatch(/usePhotoViewer\(.+, tapSeq\);/);
        expect(effect).toContain(shut);
        expect(screen).toContain('threadKey={`${' + id + '}:${tapSeq || 0}`}');
      }
      expect(APP).toMatch(/const chatDetailProps = \{\n\s+tapSeq,/);
      expect(APP).toMatch(/const dmDetailProps = \{\n\s+tapSeq,/);
    });

    test('a tap about you lands on You itself, not on the settings page left open there', () => {
      const branch = handler.slice(handler.indexOf("intent.screen === 'friends'"), handler.indexOf("intent.screen === 'addFriends'"));
      expect(branch).toContain("setProfileScreen('main');");
    });
  });

  test('App.js has a branch for every screen the intent parser can produce', () => {
    for (const screen of ['flockInvite', 'flocks', 'home', 'admin', 'safety', 'venueTables', 'addFriends', 'addFriend']) {
      expect(APP).toContain(`intent.screen === '${screen}'`);
    }
  });
});

// A type missing from the third copy is a tap that lands on the home screen instead of on
// the thing it names, and nothing failed when it happened.
describe('the flock-scoped type list does not drift between its three copies', () => {
  const PUSH_NAV = readSource('frontend', 'src', 'services', 'pushNavigation.js');
  const SW = readSource('frontend', 'public', 'firebase-messaging-sw.js');

  // Slice between the declaration and the first `]`, and then REFUSE a slice that is not
  // list-shaped.
  const typeList = (source, declaration) => {
    const start = source.indexOf(declaration);
    expect(start).toBeGreaterThan(-1);
    const open = source.indexOf('[', start);
    const close = source.indexOf(']', open);
    expect(open).toBeGreaterThan(start);
    expect(close).toBeGreaterThan(open);
    const slice = source.slice(open + 1, close);
    expect(slice.length).toBeGreaterThan(80);
    expect(slice.length).toBeLessThan(700);
    // A comment inside the literal is prose, not a type name.
    const names = (slice.replace(/\/\/[^\n]*/g, '').match(/'[a-z_]+'/g) || [])
      .map((s) => s.slice(1, -1));
    expect(names.length).toBeGreaterThan(8);
    return names.slice().sort();
  };

  const backend = typeList(FIREBASE_SERVICE, 'const FLOCK_SCOPED_TYPES = new Set(');

  test('pushNavigation.js carries exactly the backend list', () => {
    expect(typeList(PUSH_NAV, 'const FLOCK_TYPES = new Set(')).toEqual(backend);
  });

  test('the service worker fallback carries exactly the backend list', () => {
    expect(typeList(SW, 'var FLOCK_TYPES = [')).toEqual(backend);
  });
});
