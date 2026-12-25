/** The trusted contacts list said "Loading..."; it draws two of its own rows. */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, within, waitFor } = require('@testing-library/react');
const { profileProps: props, blockFrom } = require('./helpers/tools.cjs');

// Plain functions: the suite resets jest.fn implementations before each test.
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

const ProfileSettings = require('../screens/ProfileSettings').default;

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

/** The four tiles, by their label. */
const tile = (label) => screen.getByText(label, { selector: 'p' }).parentElement;

describe('the stat tiles', () => {
  test('before either read answers: a 28x20 bar in every tile, and no 0 and no dash', () => {
    render(React.createElement(ProfileSettings, props({ flocksLoading: true, userStatsLoaded: false, friendCount: null, streak: null, reliabilityScore: null })));
    for (const label of ['Flocks', 'Friends', 'Streak', 'Reliable']) {
      const t = tile(label);
      const bar = t.querySelector('.skeleton');
      expect(bar).not.toBeNull();
      expect(bar.style.width).toBe('28px');
      expect(bar.style.height).toBe('20px');
      expect(within(t).getByText('Loading')).toBeTruthy();
      expect(t.textContent).not.toMatch(/\b0\b|–/);
    }
  });

  test('a stats read that failed keeps its dash, and a list that failed keeps its dash', () => {
    render(React.createElement(ProfileSettings, props({ flocksLoading: false, flocksError: 'The list did not load.', userStatsLoaded: true, friendCount: null, streak: null, reliabilityScore: null })));
    for (const label of ['Flocks', 'Friends', 'Streak', 'Reliable']) {
      const t = tile(label);
      expect(t.querySelector('.skeleton')).toBeNull();
      expect(t.textContent).toBe(`–${label}`);
    }
  });

  test('reads that landed print their numbers', () => {
    render(React.createElement(ProfileSettings, props({ flocks: [{ id: 1 }, { id: 2 }], flocksLoading: false, userStatsLoaded: true, friendCount: 4, streak: 3, reliabilityScore: 87.4 })));
    expect(tile('Flocks').textContent).toBe('2Flocks');
    expect(tile('Friends').textContent).toBe('4Friends');
    expect(tile('Streak').textContent).toBe('3Streak');
    expect(tile('Reliable').textContent).toBe('87%Reliable');
  });

  test('a refresh of a list already on screen keeps its number', () => {
    render(React.createElement(ProfileSettings, props({ flocks: [{ id: 1 }], flocksLoading: true, userStatsLoaded: true, friendCount: 1, streak: 0, reliabilityScore: null })));
    expect(tile('Flocks').textContent).toBe('1Flocks');
  });

  test('App.js takes the bars down when the stats read fails', async () => {
    const read = APP_SRC.indexOf("(takeBootRead('userStats') || getUserStats())");
    expect(read).toBeGreaterThan(-1);
    const env = {
      friendCountSeqRef: { current: 0 },
      takeBootRead: () => null,
      getUserStats: () => Promise.reject(new Error('offline')),
      getPendingRequests: () => Promise.resolve([]),
      readReliability: (v) => v,
      setStreak: jest.fn(),
      setFriendCount: jest.fn(),
      setReliabilityScore: jest.fn(),
      setPendingRequests: jest.fn(),
      setUserStatsLoaded: jest.fn(),
    };
    new Function(...Object.keys(env), blockFrom(APP_SRC, APP_SRC.lastIndexOf('useEffect(() => {', read)))(...Object.values(env));
    await waitFor(() => expect(env.setUserStatsLoaded).toHaveBeenCalledWith(true));
    expect(env.setStreak).not.toHaveBeenCalled();
  });
});

describe('the trusted contacts', () => {
  test('while the list loads: two of its rows, the 40px initial and the lines, ruled like the list, no "Loading..."', () => {
    const { container } = render(React.createElement(ProfileSettings, props({ profileScreen: 'safety', safetyLoading: true, trustedContacts: [], trustedContactsLoaded: false })));
    expect(screen.getByText('Loading your trusted contacts')).toBeTruthy();
    const initials = Array.from(container.querySelectorAll('.skeleton')).filter((b) => b.style.width === '40px' && b.style.borderRadius === '50%');
    expect(initials).toHaveLength(2);
    // Bare rows: no card around each, the list's own padding.
    initials.forEach((b) => expect(b.parentElement.style.padding).toBe('10px 0px'));
    expect(container.textContent).not.toMatch(/Loading\.\.\./);
    expect(screen.queryByText('No trusted contacts yet')).toBeNull();
  });

  test('a list that landed empty says so, with no skeleton', () => {
    const { container } = render(React.createElement(ProfileSettings, props({ profileScreen: 'safety', safetyLoading: false, trustedContacts: [], trustedContactsLoaded: true })));
    expect(screen.getByText('No trusted contacts yet')).toBeTruthy();
    expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  });
});
