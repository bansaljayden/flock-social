/**
 * The address somebody typed follows them between the sign-in screens and back from a
 * reset, and a password they have said they forgot is not left in its box.
 */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, cleanup, fireEvent } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  trackAuthScreen: jest.fn(),
  signup: jest.fn(() => new Promise(() => {})),
  login: jest.fn(() => new Promise(() => {})),
  googleLoginWithToken: jest.fn(),
  resendVerificationEmail: jest.fn(),
  RESET_DONE_KEY: 'flock_password_reset_done',
  RESET_EMAIL_KEY: 'flock_password_reset_email',
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
}));

jest.mock('../components/auth/AppleSignInButton', () => ({
  __esModule: true,
  default: () => null,
  isAppleSignInAvailable: () => false,
}));

let mockOnResetRoute = false;
jest.mock('../components/auth/PasswordReset', () => {
  const ReactInMock = require('react');
  return {
    ForgotPasswordScreen: ({ initialEmail, onBack }) => ReactInMock.createElement(
      'button', { type: 'button', onClick: () => onBack() }, `back from forgot ${initialEmail}`,
    ),
    ResetPasswordScreen: ({ onSignIn }) => ReactInMock.createElement(
      'button', { type: 'button', onClick: () => onSignIn({ updated: true, email: 'ren@example.test' }) }, 'reset done',
    ),
    isPasswordResetRoute: () => mockOnResetRoute,
  };
});

const SignupScreen = require('../components/auth/SignupScreen').default;
const LoginScreen = require('../components/auth/LoginScreen').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const loginProps = (over = {}) => ({
  onLoginSuccess: () => {}, onSwitchToSignup: () => {}, onSwitchToVenueLogin: () => {}, ...over,
});
const signupProps = (over = {}) => ({ onSignupSuccess: () => {}, onSwitchToLogin: () => {}, ...over });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  mockOnResetRoute = false;
});
afterEach(cleanup);

test('create account hands the typed address to sign in, which opens with it', () => {
  const onSwitchToLogin = jest.fn();
  const signup = render(React.createElement(SignupScreen, signupProps({ onSwitchToLogin })));
  fireEvent.change(signup.getByLabelText('Email'), { target: { value: 'ren@example.test' } });
  fireEvent.click(signup.getByRole('button', { name: 'Sign in' }));
  expect(onSwitchToLogin).toHaveBeenCalledWith('ren@example.test');
  cleanup();

  const login = render(React.createElement(LoginScreen, loginProps({ initialEmail: 'ren@example.test' })));
  expect(login.getByLabelText('Email').value).toBe('ren@example.test');
  expect(login.getByLabelText('Password').value).toBe('');
});

test('sign in hands the typed address to create account, which opens with it', () => {
  const onSwitchToSignup = jest.fn();
  const login = render(React.createElement(LoginScreen, loginProps({ onSwitchToSignup })));
  fireEvent.change(login.getByLabelText('Email'), { target: { value: 'ren@example.test' } });
  fireEvent.click(login.getByRole('button', { name: 'Create an account' }));
  expect(onSwitchToSignup).toHaveBeenCalledWith('ren@example.test');
  cleanup();

  const signup = render(React.createElement(SignupScreen, signupProps({ initialEmail: 'ren@example.test' })));
  expect(signup.getByLabelText('Email').value).toBe('ren@example.test');
});

test('with nothing typed, both screens open empty', () => {
  const login = render(React.createElement(LoginScreen, loginProps()));
  expect(login.getByLabelText('Email').value).toBe('');
  cleanup();
  const signup = render(React.createElement(SignupScreen, signupProps()));
  expect(signup.getByLabelText('Email').value).toBe('');
});

test('a password said to be forgotten is gone from its box on the way back, and the address stays', () => {
  const login = render(React.createElement(LoginScreen, loginProps()));
  fireEvent.change(login.getByLabelText('Email'), { target: { value: 'ren@example.test' } });
  fireEvent.change(login.getByLabelText('Password'), { target: { value: 'the-old-one' } });
  fireEvent.click(login.getByRole('button', { name: 'Forgot password?' }));
  fireEvent.click(login.getByRole('button', { name: 'back from forgot ren@example.test' }));
  expect(login.getByLabelText('Email').value).toBe('ren@example.test');
  expect(login.getByLabelText('Password').value).toBe('');
});

test('after a reset on the standalone page, sign in opens with that address, once', () => {
  window.sessionStorage.setItem('flock_password_reset_done', '1');
  window.sessionStorage.setItem('flock_password_reset_email', 'ren@example.test');
  const login = render(React.createElement(LoginScreen, loginProps()));
  expect(login.getByLabelText('Email').value).toBe('ren@example.test');
  expect(login.getByText('Password updated. Sign in with the new one.')).toBeTruthy();
  expect(window.sessionStorage.getItem('flock_password_reset_email')).toBeNull();
  cleanup();

  const again = render(React.createElement(LoginScreen, loginProps()));
  expect(again.getByLabelText('Email').value).toBe('');
});

test('after a reset inside the app, sign in opens with that address and an empty password', () => {
  mockOnResetRoute = true;
  const login = render(React.createElement(LoginScreen, loginProps()));
  fireEvent.click(login.getByRole('button', { name: 'reset done' }));
  expect(login.getByLabelText('Email').value).toBe('ren@example.test');
  expect(login.getByLabelText('Password').value).toBe('');
  expect(login.getByText('Password updated. Sign in with the new one.')).toBeTruthy();
});

test('the app carries the address between the two screens and drops it once somebody is in', () => {
  const app = read('App.js');
  expect(app).toMatch(/onSwitchToLogin=\{\(typed\) => \{ setAuthEmail\(typeof typed === 'string' \? typed : ''\); setAuthScreen\('login'\); \}\}\s+initialEmail=\{authEmail\}/);
  expect(app).toMatch(/onSwitchToSignup=\{\(typed\) => \{ setAuthEmail\(typeof typed === 'string' \? typed : ''\); setAuthScreen\('signup'\); \}\}\s+onSwitchToVenueLogin=\{\(\) => setAuthScreen\('venue-login'\)\}\s+initialEmail=\{authEmail\}/);
  expect(app).toMatch(/setSessionNote\(''\);\s+setAuthEmail\(''\);\s+setAuthUser\(user\);/);
});

test('the reset page hands its address on, and the venue sign-in empties a forgotten password too', () => {
  const reset = read('components', 'auth', 'PasswordReset.js');
  expect(reset).toContain('onSignIn({ updated: true, email: account })');
  expect(reset).toContain('if (arg.email) { try { sessionStorage.setItem(RESET_EMAIL_KEY, arg.email); }');
  expect(read('services', 'api.js')).toContain("export const RESET_EMAIL_KEY = 'flock_password_reset_email';");
  expect(read('components', 'auth', 'VenueLoginScreen.js')).toContain("onClick={() => { setError(''); setPassword(''); setView('forgot'); }}");
});
