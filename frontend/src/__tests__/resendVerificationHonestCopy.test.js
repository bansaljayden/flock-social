/**
 * The verification resend refusal must show the server's real rate-limit sentence, not a
 * hardcoded "Try again in a few minutes".
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  // The auth screens report their own arrival (auth_screen_viewed, added
  // 2026-08-27); a factory that omits the tracker crashes the mount effect.
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
}));

jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: jest.fn() },
}));

const api = require('../services/api');
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

// The exact sentence the server sends, standing in for utils/retryAfter.js output.
const SERVER_MSG = 'That is a lot of emails. Try again in about 24 hours.';
const rateLimited = () => Object.assign(new Error(SERVER_MSG), { status: 429, userFacing: true });

const yearsAgo = (n) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().split('T')[0];
};

beforeEach(() => {
  jest.clearAllMocks();
  delete window.Capacitor;
});

async function driveToResendNote(getResendButton) {
  api.resendVerificationEmail.mockRejectedValueOnce(rateLimited());
  const button = await waitFor(getResendButton);
  fireEvent.click(button);
  await waitFor(() => {
    if (!api.resendVerificationEmail.mock.calls.length) throw new Error('not yet');
  });
}

test('SignupScreen renders the server rate-limit sentence, not "a few minutes"', async () => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true });
  const utils = render(
    React.createElement(SignupScreen, {
      onSignupSuccess: jest.fn(),
      onSwitchToLogin: jest.fn(),
    })
  );

  fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 25) } });
  fireEvent.submit(utils.container.querySelector('form'));

  await driveToResendNote(() => utils.getByText('Send the link again'));

  await waitFor(() => expect(utils.getByText(SERVER_MSG)).toBeTruthy());
  expect(utils.queryByText(/few minutes/i)).toBeNull();
});

test('VenueLoginScreen renders the server rate-limit sentence, not "a few minutes"', async () => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true });
  const utils = render(
    React.createElement(VenueLoginScreen, {
      onLoginSuccess: jest.fn(),
      onSwitchToSignup: jest.fn(),
      onSwitchToVenueLogin: jest.fn(),
    })
  );

  // The venue portal opens in sign-in mode; switch it to registration so the
  // signup path (which leads to email verification) is the one under test.
  fireEvent.click(utils.getByText('Create an account'));

  fireEvent.change(utils.getByLabelText('Your name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'venue@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 30) } });
  fireEvent.submit(utils.container.querySelector('form'));

  await driveToResendNote(() => utils.getByText('Send the link again'));

  await waitFor(() => expect(utils.getByText(SERVER_MSG)).toBeTruthy());
  expect(utils.queryByText(/few minutes/i)).toBeNull();
});

test('neither auth screen carries the hardcoded "few minutes" 429 copy any more', () => {
  const signup = read('frontend', 'src', 'components', 'auth', 'SignupScreen.js');
  const venue = read('frontend', 'src', 'components', 'auth', 'VenueLoginScreen.js');
  // Match only the copy inside a string literal, so the explanatory comment
  // that quotes the old words to explain the fix does not trip this.
  const hardcoded = /setResendNote\('[^']*few minutes/;
  expect(hardcoded.test(signup)).toBe(false);
  expect(hardcoded.test(venue)).toBe(false);
  // And the honest branch renders the server message first.
  expect(/status === 429\) setResendNote\(userMessage\(err, /.test(signup)).toBe(true);
  expect(/status === 429\) setResendNote\(userMessage\(err, /.test(venue)).toBe(true);
});

/** A suppressed address, which is the other half of the same lie. */
const REFUSED = /We cannot mail this address/;

test('the venue portal names a refused mailbox instead of offering the loop again', async () => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: false });
  const utils = render(
    React.createElement(VenueLoginScreen, {
      onLoginSuccess: jest.fn(),
      onSwitchToSignup: jest.fn(),
      onSwitchToVenueLogin: jest.fn(),
    })
  );

  fireEvent.click(utils.getByText('Create an account'));
  fireEvent.change(utils.getByLabelText('Your name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'bounced@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 30) } });
  fireEvent.submit(utils.container.querySelector('form'));

  api.resendVerificationEmail.mockResolvedValueOnce({ verificationSent: false, mailRefused: true });
  const button = await waitFor(() => utils.getByText('Send the link'));
  fireEvent.click(button);

  await waitFor(() => expect(utils.getByText(REFUSED)).toBeTruthy());
  // And the control that cannot help is not offered as though it could.
  await waitFor(() => expect(utils.getByText('We cannot mail that address')).toBeTruthy());
  expect(utils.getByText('We cannot mail that address').disabled).toBe(true);
});

test('the in-app verify sheet reads both flags, and retires the button on a refusal', () => {
  const app = read('frontend', 'src', 'App.js');
  const sheet = read('frontend', 'src', 'components', 'VerifyEmailSheet.js');
  // A 200 is not a send.
  expect(app).toMatch(/const data = await resendVerificationEmail\(.*\);\s*const sent = data\?\.verificationSent !== false;/);
  expect(app).toMatch(/if \(data\?\.mailRefused\) setVerifyRefused\(true\);/);
  expect(app).toMatch(/setVerifyNote\(data\?\.mailRefused/);
  expect(app).toMatch(/That one did not go out either\./);
  // The guard is on the handler as well as the button, so a keyboard activation
  // of a stale node cannot spend a cooldown on a send that cannot happen.
  expect(app).toMatch(/if \(verifyCooldown > 0 \|\| verifyRefused\) return;/);
  expect(sheet).toMatch(/disabled=\{verifyCooldown > 0 \|\| verifyRefused\}/);
  expect(sheet).toMatch(/\{verifyRefused\s*\?\s*'We cannot mail that address'/);
});
