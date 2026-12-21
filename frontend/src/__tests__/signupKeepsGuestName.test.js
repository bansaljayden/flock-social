/**
 * Someone who answered an invite as a guest and then taps Join finds the name
 * they gave already in the sign-up form, in that tab and nowhere else.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  trackAuthScreen: jest.fn(),
  signup: jest.fn(),
  login: jest.fn(),
  googleLoginWithToken: jest.fn(),
  resendVerificationEmail: jest.fn(),
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
}));

jest.mock('../components/auth/AppleSignInButton', () => ({
  __esModule: true,
  default: () => null,
  isAppleSignInAvailable: () => false,
}));

jest.mock('../components/auth/PasswordReset', () => ({
  ForgotPasswordScreen: () => null,
  ResetPasswordScreen: () => null,
  isPasswordResetRoute: () => false,
}));

const SignupScreen = require('../components/auth/SignupScreen').default;
const { pendingGuestName } = require('../services/inviteHandoff');

const LINK = 'link-token-1234';
const GUEST = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const stash = (extra = {}) => window.localStorage.setItem('flock_pending_invite', JSON.stringify({
  token: LINK, at: Date.now(), flockName: 'Friday Night Out', guestToken: GUEST, ...extra,
}));
const joinedFromThisTab = (extra = {}) => window.sessionStorage.setItem('flock_join_name', JSON.stringify({
  token: LINK, guestToken: GUEST, name: '  Grace Kim ', ...extra,
}));
const nameField = () => render(
  React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} })
).getByLabelText('Name');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(cleanup);

test('the name given on the invite page is already in the form, and can be changed', () => {
  stash();
  joinedFromThisTab();
  const field = nameField();
  expect(field.value).toBe('Grace Kim');
  expect(field.getAttribute('readonly')).toBeNull();
});

test('the name is used once: the next sign-up in the same tab starts empty', () => {
  stash();
  joinedFromThisTab();
  expect(nameField().value).toBe('Grace Kim');
  cleanup();
  expect(nameField().value).toBe('');
});

test('a sign-up opened in another tab on the same browser starts empty', () => {
  stash();
  // The guest's answer itself stays in the browser's shared storage.
  window.localStorage.setItem(`flock_guest_${LINK}`, JSON.stringify({ guestToken: GUEST, name: 'Grace Kim', status: 'in' }));
  expect(nameField().value).toBe('');
});

test('without an invite in hand the form starts empty', () => {
  joinedFromThisTab();
  expect(nameField().value).toBe('');
});

test('a name from another invite, or from another guest, is not used', () => {
  stash();
  joinedFromThisTab({ token: 'other-link-5678' });
  expect(pendingGuestName()).toBe('');
  joinedFromThisTab({ guestToken: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee' });
  expect(pendingGuestName()).toBe('');
});

test('an invite joined without answering, or one that has expired, gives no name', () => {
  stash({ guestToken: null });
  joinedFromThisTab();
  expect(pendingGuestName()).toBe('');
  stash({ at: Date.now() - 2 * 24 * 60 * 60 * 1000 });
  expect(pendingGuestName()).toBe('');
});

test('the invite page and the sign-up form use the same tab-only key', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  expect(read('website', 'GuestInvite.js')).toContain("const JOIN_NAME_KEY = 'flock_join_name';");
  expect(read('services', 'inviteHandoff.js')).toContain("const JOIN_NAME_KEY = 'flock_join_name';");
  expect(read('website', 'GuestInvite.js')).toMatch(/window\.sessionStorage\.setItem\(JOIN_NAME_KEY/);
});
