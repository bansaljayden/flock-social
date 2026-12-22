/**
 * The iPhone app opens on sign-in. Its way to make an account by email sits right under
 * the Apple button, ahead of the email form: at the foot of the form it was behind the
 * Sign in bar on a fresh install.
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

const LoginScreen = require('../components/auth/LoginScreen').default;

const openLogin = () => render(React.createElement(LoginScreen, {
  onLoginSuccess: jest.fn(), onSwitchToSignup: jest.fn(), onSwitchToVenueLogin: jest.fn(),
}));

const comesBefore = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

afterEach(() => {
  cleanup();
  delete window.Capacitor;
});

test('in the iPhone app, Create an account comes before the email form, once', () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  const { container, getAllByRole, getByRole } = openLogin();
  const links = getAllByRole('button', { name: 'Create an account' });
  expect(links).toHaveLength(1);
  const email = container.querySelector('input[type="email"]');
  expect(email).not.toBeNull();
  expect(comesBefore(links[0], email)).toBe(true);
  expect(comesBefore(getByRole('button', { name: /Continue with Apple/ }), links[0])).toBe(true);
  expect(links[0].closest('.auth-foot-early')).not.toBeNull();
});

test('on the website, where the form comes first, it stays under the form', () => {
  const { container, getAllByRole } = openLogin();
  const links = getAllByRole('button', { name: 'Create an account' });
  expect(links).toHaveLength(1);
  const email = container.querySelector('input[type="email"]');
  expect(comesBefore(email, links[0])).toBe(true);
  expect(links[0].closest('.auth-foot-early')).toBeNull();
});

const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const openVenueLogin = () => render(React.createElement(VenueLoginScreen, {
  onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn(),
}));

test('the venue portal in the iPhone app puts Create an account before the email form, once', () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  const { container, getAllByRole, getByRole } = openVenueLogin();
  const links = getAllByRole('button', { name: 'Create an account' });
  expect(links).toHaveLength(1);
  const email = container.querySelector('input[type="email"]');
  expect(email).not.toBeNull();
  expect(comesBefore(links[0], email)).toBe(true);
  expect(comesBefore(getByRole('button', { name: /Continue with Apple/ }), links[0])).toBe(true);
  expect(links[0].closest('.auth-foot-early')).not.toBeNull();
});

test('the venue portal on the website keeps it under the form', () => {
  const { container, getAllByRole } = openVenueLogin();
  const links = getAllByRole('button', { name: 'Create an account' });
  expect(links).toHaveLength(1);
  const email = container.querySelector('input[type="email"]');
  expect(comesBefore(email, links[0])).toBe(true);
  expect(links[0].closest('.auth-foot-early')).toBeNull();
});
