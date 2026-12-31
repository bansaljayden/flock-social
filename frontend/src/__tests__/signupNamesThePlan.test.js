/**
 * A guest who came from an invite is told, on "Confirm your email", which plan the link gets
 * them into. The invite is the one the app joins once the account is confirmed.
 */

const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  default: jest.fn(),
  trackAuthScreen: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  getCurrentUser: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
  getAppleNonce: jest.fn(),
  joinFlockByInviteToken: jest.fn(),
  userMessage: (err, fallback) => (err && err.userFacing && err.message) || fallback,
}));

jest.mock('@react-oauth/google', () => ({ useGoogleLogin: () => jest.fn() }));
jest.mock('@capacitor-community/apple-sign-in', () => ({ SignInWithApple: { authorize: jest.fn() } }));

const api = require('../services/api');
const SignupScreen = require('../components/auth/SignupScreen').default;

const KEY = 'flock_pending_invite';
// An invite as the invite page keeps it, on a made-up link.
const keep = (fields) => window.localStorage.setItem(KEY, JSON.stringify({
  token: 'x'.repeat(12), at: Date.now(), flockName: 'Friday dinner', guestToken: null, ...fields,
}));

const toConfirm = async () => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true, user: { id: 5 } });
  const utils = render(React.createElement(SignupScreen, { onSignupSuccess: jest.fn(), onSwitchToLogin: jest.fn() }));
  fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  const year = utils.queryByLabelText('Year of birth');
  if (year) fireEvent.change(year, { target: { value: '1999' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
  return utils;
};

beforeEach(() => {
  delete window.Capacitor;
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => { jest.clearAllMocks(); });

it('names the plan of the invite being kept', async () => {
  keep();
  const utils = await toConfirm();
  expect(utils.container.querySelector('.auth-sub').textContent)
    .toBe('We sent a link to sam@example.com. Open it to join Friday dinner.');
});

it('says keep, not join, to the person keeping a plan they started on the website', async () => {
  keep({ keep: true });
  const utils = await toConfirm();
  expect(utils.container.querySelector('.auth-sub').textContent)
    .toBe('We sent a link to sam@example.com. Open it to keep Friday dinner.');
});

it('still says join to an invited guest, whose stash carries no keep or one that is not true', async () => {
  const join = 'We sent a link to sam@example.com. Open it to join Friday dinner.';
  for (const flag of [false, 'true', 1]) {
    keep({ keep: flag });
    const utils = await toConfirm();
    expect(utils.container.querySelector('.auth-sub').textContent).toBe(join);
    utils.unmount();
  }
});

it('says only that the link lets them in when no invite is kept, or the kept one has no name or has run out', async () => {
  const plain = 'We sent a link to sam@example.com. Open it and you are in.';

  let utils = await toConfirm();
  expect(utils.container.querySelector('.auth-sub').textContent).toBe(plain);
  utils.unmount();

  keep({ flockName: null });
  utils = await toConfirm();
  expect(utils.container.querySelector('.auth-sub').textContent).toBe(plain);
  utils.unmount();

  keep({ at: Date.now() - 25 * 60 * 60 * 1000 });
  utils = await toConfirm();
  expect(utils.container.querySelector('.auth-sub').textContent).toBe(plain);
});

const toConfirmUnsent = async () => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: false, user: { id: 5 } });
  const utils = render(React.createElement(SignupScreen, { onSignupSuccess: jest.fn(), onSwitchToLogin: jest.fn() }));
  fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  const year = utils.queryByLabelText('Year of birth');
  if (year) fireEvent.change(year, { target: { value: '1999' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
  return utils;
};

it('a link that did not go out is still the first thing said, and the plan it is for comes after', async () => {
  keep();
  let utils = await toConfirmUnsent();
  expect(utils.container.querySelector('.auth-sub').textContent)
    .toBe('The link to sam@example.com did not go out. Ask for it below to join Friday dinner, or tap Sign in and use Google or Apple, which needs no link.');
  utils.unmount();

  window.sessionStorage.clear();
  window.localStorage.clear();
  utils = await toConfirmUnsent();
  expect(utils.container.querySelector('.auth-sub').textContent)
    .toBe('The link to sam@example.com did not go out. Ask for it below, or tap Sign in and use Google or Apple, which needs no link.');
});

it('a link that did not go out says keep to the plan\'s starter too', async () => {
  keep({ keep: true });
  const utils = await toConfirmUnsent();
  expect(utils.container.querySelector('.auth-sub').textContent)
    .toBe('The link to sam@example.com did not go out. Ask for it below to keep Friday dinner, or tap Sign in and use Google or Apple, which needs no link.');
});

it('the sign-up form itself names no plan, for a guest or for a starter', () => {
  for (const fields of [{}, { keep: true }]) {
    keep(fields);
    const utils = render(React.createElement(SignupScreen, { onSignupSuccess: jest.fn(), onSwitchToLogin: jest.fn() }));
    expect(utils.getByText('Create your account')).toBeTruthy();
    expect(utils.container.textContent).not.toContain('Friday dinner');
    utils.unmount();
  }
});
