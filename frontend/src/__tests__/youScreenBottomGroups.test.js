const React = require('react');
const { render, screen } = require('@testing-library/react');
const { profileProps: props } = require('./helpers/tools.cjs');

// Plain functions, not jest.fn: the suite resets mock implementations before each test,
// which would leave the reads the screen makes on mount answering undefined.
jest.mock('../services/api', () => ({
  deleteAccount: () => Promise.resolve(),
  trackNotificationPermission: () => {},
  updatePaymentMethods: () => Promise.resolve(),
  logoutAll: () => Promise.resolve(),
  getCurrentUser: () => Promise.resolve({}),
  clearLocalSession: () => {},
  getProStatus: () => Promise.resolve({}),
  openProPortal: () => Promise.resolve(),
  cancelProSubscription: () => Promise.resolve(),
  resumeProSubscription: () => Promise.resolve(),
  appleLogin: () => Promise.resolve(),
  googleLogin: () => Promise.resolve(),
  googleLoginWithToken: () => Promise.resolve(),
  getAnalyticsChoice: () => Promise.resolve({ optOut: false }),
  setAnalyticsChoice: () => Promise.resolve(),
  knownAnalyticsChoice: () => null,
  currentAccount: () => null,
}));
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

const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const label = (text) => screen.getByRole('heading', { name: text });

test('every group at the bottom has a label drawn like the ones above it', () => {
  render(React.createElement(ProfileSettings, props()));
  const device = label('Device');
  const signOut = label('Sign out and your data');
  const help = label('Help');
  const legal = label('Legal');
  for (const h of [signOut, help, legal]) {
    expect(h.tagName).toBe(device.tagName);
    expect(h.style.fontSize).toBe(device.style.fontSize);
    expect(h.style.fontWeight).toBe(device.style.fontWeight);
    expect(h.style.color).toBe(device.style.color);
    expect(h.style.textTransform).toBe('');
    expect(h.style.textAlign).toBe('');
  }
  // In order: Device, then the sign-out group, then Help, then Legal.
  expect(follows(device, signOut)).toBe(true);
  expect(follows(signOut, screen.getByText('Sign out everywhere'))).toBe(true);
  expect(follows(screen.getByText('Delete account'), help)).toBe(true);
  expect(follows(help, legal)).toBe(true);
});

test('Support is its own row under Help, not a pill under Legal', () => {
  render(React.createElement(ProfileSettings, props()));
  const support = screen.getByRole('button', { name: /Support/ });
  expect(follows(label('Help'), support)).toBe(true);
  expect(follows(support, label('Legal'))).toBe(true);
  for (const doc of ['Terms of service', 'Privacy policy', 'Community guidelines']) {
    expect(follows(label('Legal'), screen.getByRole('button', { name: doc }))).toBe(true);
  }
  expect(screen.queryByText('Terms of Service')).toBeNull();
});
