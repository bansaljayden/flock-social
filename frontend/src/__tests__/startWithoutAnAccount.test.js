/**
 * The sign-in and sign-up screens offer a plan that needs no account.
 */

const React = require('react');
const { render, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  default: jest.fn(),
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  getCurrentUser: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
  getAppleNonce: jest.fn(),
  clearLocalSession: jest.fn(),
  RESET_DONE_KEY: 'flock_reset_done',
  userMessage: (err, fallback) => fallback,
}));
jest.mock('@react-oauth/google', () => ({ useGoogleLogin: () => jest.fn() }));
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: jest.fn() },
}));
let mockInvite = null;
jest.mock('../services/inviteHandoff', () => ({
  ...jest.requireActual('../services/inviteHandoff'),
  pendingInvite: () => mockInvite,
}));

const LoginScreen = require('../components/auth/LoginScreen').default;
const SignupScreen = require('../components/auth/SignupScreen').default;

const NAME = 'Start a plan without an account';
const open = (Screen) => render(React.createElement(Screen, {
  onLoginSuccess: jest.fn(),
  onSignupSuccess: jest.fn(),
  onSwitchToLogin: jest.fn(),
  onSwitchToSignup: jest.fn(),
  onSwitchToVenueLogin: jest.fn(),
  onSwitchToVenueSignup: jest.fn(),
}));

afterEach(() => {
  cleanup();
  mockInvite = null;
  delete window.Capacitor;
});

test.each([['sign-in', LoginScreen], ['sign-up', SignupScreen]])('on the web, %s links the start page once', (_, Screen) => {
  const { getAllByRole } = open(Screen);
  const links = getAllByRole('link', { name: NAME });
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute('href')).toBe('/start');
  expect(links[0].getAttribute('target')).toBeNull();
});

test.each([['sign-in', LoginScreen], ['sign-up', SignupScreen]])('in the iPhone app, %s opens the website', (_, Screen) => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  const { getAllByRole } = open(Screen);
  const links = getAllByRole('link', { name: NAME });
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute('href')).toBe('https://www.flockcorp.com/start');
  expect(links[0].getAttribute('target')).toBe('_blank');
});

test('in the iPhone app it comes after the sign-in form, which it would push out of view', () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  const { container, getByRole } = open(LoginScreen);
  const link = getByRole('link', { name: NAME });
  const password = container.querySelector('input[type="password"]');
  expect(link.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
});

test.each([['sign-in', LoginScreen], ['sign-up', SignupScreen]])('%s leaves it out for somebody joining a plan', (_, Screen) => {
  mockInvite = { flockName: 'Friday' };
  const { queryByRole } = open(Screen);
  expect(queryByRole('link', { name: NAME })).toBeNull();
});
