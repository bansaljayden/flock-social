/**
 * Add friends opens on Search, and on a new app a name search finds almost nobody a new
 * account knows.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const { profileProps } = require('./helpers/tools.cjs');

jest.mock('../services/api', () => require('./helpers/tools.cjs').profileApi);
jest.mock('../services/firebase', () => ({
  getNotificationStatus: () => 'granted',
  requestNotificationPermission: () => Promise.resolve(),
}));
jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => () => {},
  GoogleOAuthProvider: ({ children }) => children,
}));
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: () => Promise.resolve({}) },
}));


const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

const OPEN = 'const openAddFriendsFromNest = () => {';
const BODY = (() => {
  const start = APP.indexOf(OPEN);
  if (start === -1) throw new Error('lift: openAddFriendsFromNest moved');
  const end = APP.indexOf('\n  };', start);
  if (end === -1) throw new Error('lift: the end of openAddFriendsFromNest moved');
  return APP.slice(start + OPEN.length, end);
})();

function scope(over = {}) {
  return {
    addFriendsOpenedFromNest: { current: false },
    friendCount: 0,
    contactsSupported: true,
    contactsDenied: false,
    setAddFriendsTab: jest.fn(),
    setCurrentScreen: jest.fn(),
    ...over,
  };
}

function makeOpen(s) {
  const names = Object.keys(s);
  return new Function(...names, `return () => {${BODY}\n};`)(...names.map((n) => s[n]));
}

describe('openAddFriendsFromNest, lifted out of App.js and executed', () => {
  test('an account with no friends, on a phone whose contacts can be read, opens on Contacts', () => {
    const s = scope();
    makeOpen(s)();
    expect(s.setAddFriendsTab).toHaveBeenCalledWith('contacts');
    expect(s.setCurrentScreen).toHaveBeenCalledWith('addFriends');
  });

  test('only the first time: after that the tab is wherever the person left it', () => {
    const s = scope();
    const open = makeOpen(s);
    open();
    open();
    expect(s.setAddFriendsTab).toHaveBeenCalledTimes(1);
    expect(s.setCurrentScreen).toHaveBeenCalledTimes(2);
  });

  test('an account with friends opens where it always did', () => {
    const s = scope({ friendCount: 3 });
    makeOpen(s)();
    expect(s.setAddFriendsTab).not.toHaveBeenCalled();
    expect(s.setCurrentScreen).toHaveBeenCalledWith('addFriends');
  });

  test('a count still loading is not zero', () => {
    const s = scope({ friendCount: null });
    makeOpen(s)();
    expect(s.setAddFriendsTab).not.toHaveBeenCalled();
    expect(s.setCurrentScreen).toHaveBeenCalledWith('addFriends');
  });

  test('where there is no Contacts tab (a browser without the Contacts Picker) it opens on Search', () => {
    const s = scope({ contactsSupported: false });
    makeOpen(s)();
    expect(s.setAddFriendsTab).not.toHaveBeenCalled();
    expect(s.setCurrentScreen).toHaveBeenCalledWith('addFriends');
  });

  test('a contacts refusal already given this session keeps it on Search', () => {
    const s = scope({ contactsDenied: true });
    makeOpen(s)();
    expect(s.setAddFriendsTab).not.toHaveBeenCalled();
  });

  test('the once is spent by any open from the Nest, so a later zero does not move the tab', () => {
    // First open while the count was still loading, second after it said zero.
    const s = scope({ friendCount: null });
    makeOpen(s)();
    const later = scope({ friendCount: 0, addFriendsOpenedFromNest: s.addFriendsOpenedFromNest });
    makeOpen(later)();
    expect(later.setAddFriendsTab).not.toHaveBeenCalled();
  });
});

describe('where it is used, and where it is not', () => {
  test('every one of the Nest\'s Add friends doors goes through it', () => {
    const home = APP.slice(APP.indexOf('const HomeScreen = () => {'));
    const homeEnd = home.indexOf('\n  };\n');
    expect(homeEnd).toBeGreaterThan(0);
    const body = home.slice(0, homeEnd);
    expect(body).toContain("'No flocks yet'");
    // Exactly three buttons, one band link and the friend-request row in Needs you, so a door
    // removed (or one added around the opener) is noticed: 1.
    expect((body.match(/onClick=\{openAddFriendsFromNest\}/g) || []).length).toBe(3);
    expect((body.match(/onAddFriends=\{friendCount > 0 \? openAddFriendsFromNest : undefined\}/g) || []).length).toBe(1);
    expect((body.match(/r\.kind === 'friends' \? openAddFriendsFromNest\n/g) || []).length).toBe(1);
    expect((body.match(/openAddFriendsFromNest/g) || []).length).toBe(5);
    expect(body).not.toContain("setCurrentScreen('addFriends')");
  });

  test('the other ways in are unchanged', () => {
    const ProfileSettings = require('../screens/ProfileSettings').default;
    const p = profileProps({ flocksLoading: false, userStatsLoaded: true });
    const { unmount } = render(React.createElement(ProfileSettings, p));
    fireEvent.click(screen.getByRole('button', { name: 'Add friends' }));
    unmount();
    expect(p.setCurrentScreen).toHaveBeenCalledWith('addFriends');
    expect(read('screens', 'ExploreScreen.js')).toContain("setCurrentScreen('addFriends'); }}");
  });

  test('opening the tab asks for nothing: the contacts read is still behind its own button', () => {
    expect(BODY).not.toMatch(/handleSyncContacts|syncContacts|requestPermission/);
  });
});
