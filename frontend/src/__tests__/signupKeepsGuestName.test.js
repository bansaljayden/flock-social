/**
 * Someone who answered an invite as a guest and then taps Join finds the name
 * they gave already in the sign-up form.
 */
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
const answered = (entry) => window.localStorage.setItem(`flock_guest_${LINK}`, JSON.stringify(entry));
const nameField = () => render(
  React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} })
).getByLabelText('Name');

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

test('the name given on the invite page is already in the form', () => {
  stash();
  answered({ guestToken: GUEST, name: '  Grace Kim ' });
  expect(nameField().value).toBe('Grace Kim');
});

test('it can still be changed', () => {
  stash();
  answered({ guestToken: GUEST, name: 'Grace Kim' });
  expect(nameField().getAttribute('readonly')).toBeNull();
});

test('without an invite in hand the form starts empty', () => {
  answered({ guestToken: GUEST, name: 'Grace Kim' });
  expect(nameField().value).toBe('');
});

test('an invite they joined without answering starts empty', () => {
  stash({ guestToken: null });
  expect(pendingGuestName()).toBe('');
  expect(nameField().value).toBe('');
});

test('an expired invite, or an entry with no guest identity, gives no name', () => {
  stash({ at: Date.now() - 2 * 24 * 60 * 60 * 1000 });
  answered({ guestToken: GUEST, name: 'Grace Kim' });
  expect(pendingGuestName()).toBe('');
  stash();
  answered({ name: 'Grace Kim' });
  expect(pendingGuestName()).toBe('');
});
