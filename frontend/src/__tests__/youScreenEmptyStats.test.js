// A brand-new account shows one line instead of a row of zeros, and no flame on a zero streak.
const React = require('react');
const { render, screen } = require('@testing-library/react');
const { profileProps: props } = require('./helpers/tools.cjs');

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

/** The four tiles, by their label. */
const tile = (label) => screen.getByText(label, { selector: 'p' }).parentElement;

const landed = { flocks: [], flocksLoading: false, flocksError: '', userStatsLoaded: true };

test('a brand-new account: one line, no tiles, no flame', () => {
  const { container } = render(React.createElement(ProfileSettings, props({ ...landed, friendCount: 0, streak: 0, reliabilityScore: null })));
  expect(container.querySelector('[data-stats-empty]').textContent).toBe('Start a flock to get your streak going.');
  for (const label of ['Flocks', 'Friends', 'Streak', 'Reliable']) expect(screen.queryByText(label, { selector: 'p' })).toBeNull();
});

test('a zero streak among real numbers: the tiles, and no flame on the zero', () => {
  render(React.createElement(ProfileSettings, props({ ...landed, flocks: [{ id: 1 }], friendCount: 2, streak: 0, reliabilityScore: null })));
  expect(tile('Streak').textContent).toBe('0Streak');
  expect(tile('Streak').querySelector('svg')).toBeNull();
});

test('a streak above zero lights the flame', () => {
  render(React.createElement(ProfileSettings, props({ ...landed, flocks: [{ id: 1 }], friendCount: 2, streak: 3, reliabilityScore: 90 })));
  expect(tile('Streak').querySelector('svg')).not.toBeNull();
});

test('reads still out, or a read that failed, keep the tiles', () => {
  const { unmount } = render(React.createElement(ProfileSettings, props({ ...landed, userStatsLoaded: false, friendCount: null, streak: null })));
  expect(document.querySelector('[data-stats-empty]')).toBeNull();
  expect(tile('Friends')).toBeTruthy();
  unmount();
  // Stats read landed but failed: friendCount null, not 0.
  render(React.createElement(ProfileSettings, props({ ...landed, friendCount: null, streak: null, reliabilityScore: null })));
  expect(document.querySelector('[data-stats-empty]')).toBeNull();
  expect(tile('Friends').textContent).toBe('–Friends');
});
