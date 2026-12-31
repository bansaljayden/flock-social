/** Signing up goes straight into the app, and the form names no plan. */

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

beforeEach(() => {
  delete window.Capacitor;
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => { jest.clearAllMocks(); });

it('goes straight into the app, whatever the answer says about the email', async () => {
  for (const reply of [{}, { emailVerificationRequired: false }, { emailVerificationRequired: true, verificationSent: true }]) {
    const onSignupSuccess = jest.fn();
    api.signup.mockResolvedValueOnce({ user: { id: 5 }, ...reply });
    const utils = render(React.createElement(SignupScreen, { onSignupSuccess, onSwitchToLogin: jest.fn() }));
    fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
    fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    const year = utils.queryByLabelText('Year of birth');
    if (year) fireEvent.change(year, { target: { value: '1999' } });
    fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
    fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(onSignupSuccess).toHaveBeenCalledWith({ id: 5 }));
    expect(utils.queryByText('Confirm your email')).toBeNull();
    utils.unmount();
  }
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
