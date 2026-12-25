/**
 * "Confirm your email" asks the server who is signed in. The stored session belongs to the whole
 * browser, so the answer can be about another account, and it can arrive after the screen was left.
 */

const React = require('react');
const { render, fireEvent, waitFor, act } = require('@testing-library/react');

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
  userMessage: (err, fallback) => (err && err.userFacing && err.message) || fallback,
}));

jest.mock('@react-oauth/google', () => ({ useGoogleLogin: () => jest.fn() }));
jest.mock('@capacitor-community/apple-sign-in', () => ({ SignInWithApple: { authorize: jest.fn() } }));

const api = require('../services/api');
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const OPENED = 'I opened the link, continue';
const NOT_CONFIRMED = 'Not confirmed yet. Open the link in the email, then come back and tap this again.';
const OTHER_ACCOUNT = 'This browser is signed in to another account now. Sign in again to carry on.';

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const comeBack = () => act(() => {
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
});
// A read whose answer the test gives when it chooses.
const held = () => {
  let answer;
  api.getCurrentUser.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  return (value) => act(async () => { answer(value); await Promise.resolve(); });
};

const toSignupWait = async ({ reply = {}, onSignupSuccess = jest.fn(), onSwitchToLogin = jest.fn() } = {}) => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true, user: { id: 5 }, ...reply });
  const utils = render(React.createElement(SignupScreen, { onSignupSuccess, onSwitchToLogin }));
  fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  const year = utils.queryByLabelText('Year of birth');
  if (year) fireEvent.change(year, { target: { value: '1999' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
  return { ...utils, onSignupSuccess, onSwitchToLogin };
};

const toVenueWait = async ({ reply = {}, onLoginSuccess = jest.fn() } = {}) => {
  api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true, user: { id: 6 }, ...reply });
  const utils = render(React.createElement(VenueLoginScreen, { onLoginSuccess, onSwitchToUserLogin: jest.fn() }));
  fireEvent.click(utils.getByRole('button', { name: 'Create an account' }));
  fireEvent.change(utils.getByLabelText('Your name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'venue@example.com' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: '1980' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
  await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
  return { ...utils, onLoginSuccess };
};

beforeEach(() => {
  delete window.Capacitor;
  window.history.replaceState({}, '', '/');
});
afterEach(() => { jest.clearAllMocks(); });

describe('the answer is about the account that signed up here', () => {
  it('another confirmed account in the browser does not carry sign-up on, on a return or on a tap', async () => {
    const utils = await toSignupWait();
    api.getCurrentUser.mockResolvedValue({ user: { id: 77, email_verified: true } });
    comeBack();
    await settle();
    expect(api.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(utils.onSignupSuccess).not.toHaveBeenCalled();
    expect(utils.queryByRole('status')).toBeNull();

    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.getByText(OTHER_ACCOUNT)).toBeTruthy());
    expect(utils.onSignupSuccess).not.toHaveBeenCalled();
  });

  it('the venue portal holds to its own account the same way', async () => {
    const utils = await toVenueWait();
    api.getCurrentUser.mockResolvedValue({ user: { id: 77, email_verified: true } });
    comeBack();
    await settle();
    expect(utils.onLoginSuccess).not.toHaveBeenCalled();
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.getByText(OTHER_ACCOUNT)).toBeTruthy());
    expect(utils.onLoginSuccess).not.toHaveBeenCalled();

    api.getCurrentUser.mockResolvedValue({ user: { id: 6, email_verified: true } });
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.onLoginSuccess).toHaveBeenCalledWith({ id: 6, email_verified: true }));
  });

  it('another unconfirmed account is named as another account, not as an unopened link', async () => {
    const utils = await toSignupWait();
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 77, email_verified: false } });
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.getByText(OTHER_ACCOUNT)).toBeTruthy());
    expect(utils.queryByText(NOT_CONFIRMED)).toBeNull();
  });

  it('a sign-up answer that names no account is taken on the session alone', async () => {
    const utils = await toVenueWait({ reply: { user: undefined } });
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 6, email_verified: true } });
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.onLoginSuccess).toHaveBeenCalledWith({ id: 6, email_verified: true }));
  });
});

describe('a screen that was left does not go on', () => {
  it('sign-up closed for the sign-in screen ignores the answer that was on its way', async () => {
    const utils = await toSignupWait();
    const answer = held();
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    utils.unmount();
    await answer({ user: { id: 5, email_verified: true } });
    expect(utils.onSignupSuccess).not.toHaveBeenCalled();
  });

  it('the venue portal back on its sign-in form ignores it too', async () => {
    const utils = await toVenueWait();
    const answer = held();
    comeBack();
    fireEvent.click(utils.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(utils.queryByText('Confirm your email')).toBeNull());
    await answer({ user: { id: 6, email_verified: true } });
    expect(utils.onLoginSuccess).not.toHaveBeenCalled();
  });

  it('and an unconfirmed answer puts no note on the form it went back to', async () => {
    const utils = await toVenueWait();
    const answer = held();
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    fireEvent.click(utils.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(utils.queryByText('Confirm your email')).toBeNull());
    await answer({ user: { id: 6, email_verified: false } });
    expect(utils.queryByText(NOT_CONFIRMED)).toBeNull();
    expect(utils.queryByRole('status')).toBeNull();
    expect(utils.onLoginSuccess).not.toHaveBeenCalled();
  });
});

describe('the screen goes on once', () => {
  it('Continue for now, then a confirmed answer that was already on its way', async () => {
    const utils = await toSignupWait();
    const answer = held();
    comeBack();
    fireEvent.click(utils.getByRole('button', { name: 'Continue for now, confirm later' }));
    expect(utils.onSignupSuccess).toHaveBeenCalledTimes(1);
    expect(utils.onSignupSuccess).toHaveBeenCalledWith({ id: 5 });
    await answer({ user: { id: 5, email_verified: true } });
    expect(utils.onSignupSuccess).toHaveBeenCalledTimes(1);
  });

  it('a confirmed answer, then a second one from a tap made while the first was out', async () => {
    const utils = await toSignupWait();
    const first = held();
    comeBack();
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 5, email_verified: true } });
    fireEvent.click(utils.getByRole('button', { name: OPENED }));
    await waitFor(() => expect(utils.onSignupSuccess).toHaveBeenCalledTimes(1));
    await first({ user: { id: 5, email_verified: true } });
    expect(utils.onSignupSuccess).toHaveBeenCalledTimes(1);
  });

  it('the venue portal offers Continue for now too, once, for the account it made', async () => {
    const utils = await toVenueWait();
    const go = utils.getByRole('button', { name: 'Continue for now, confirm later' });
    fireEvent.click(go);
    fireEvent.click(go);
    expect(utils.onLoginSuccess).toHaveBeenCalledTimes(1);
    expect(utils.onLoginSuccess).toHaveBeenCalledWith({ id: 6 });
    utils.unmount();
    const unnamed = await toVenueWait({ reply: { user: undefined } });
    expect(unnamed.queryByRole('button', { name: 'Continue for now, confirm later' })).toBeNull();
  });

  it('Continue for now a second time does nothing', async () => {
    const utils = await toSignupWait();
    const go = utils.getByRole('button', { name: 'Continue for now, confirm later' });
    fireEvent.click(go);
    fireEvent.click(go);
    expect(utils.onSignupSuccess).toHaveBeenCalledTimes(1);
  });
});

describe('before any link has gone out, the way forward is asking for one', () => {
  const SCREENS = [
    ['sign-up', () => toSignupWait({ reply: { verificationSent: false } })],
    ['the venue portal', () => toVenueWait({ reply: { verificationSent: false } })],
  ];
  SCREENS.forEach(([label, open]) => {
    it(`${label}: Send the link is the filled button, and nothing offers "I opened the link"`, async () => {
      const utils = await open();
      const filled = utils.container.querySelectorAll('.auth-primary');
      expect(filled).toHaveLength(1);
      expect(filled[0].textContent).toBe('Send the link');
      expect(filled[0].closest('.auth-actions')).not.toBeNull();
      expect(utils.queryByRole('button', { name: OPENED })).toBeNull();
      expect(utils.container.querySelector('.auth-secondary')).toBeNull();
    });

    it(`${label}: once one goes out the screen is the usual one`, async () => {
      const utils = await open();
      api.resendVerificationEmail.mockResolvedValueOnce({ verificationSent: true });
      fireEvent.click(utils.getByRole('button', { name: 'Send the link' }));
      await waitFor(() => expect(utils.getByRole('button', { name: OPENED })).toBeTruthy());
      expect(utils.getByRole('button', { name: OPENED }).className).toBe('auth-primary');
      const again = utils.container.querySelector('.auth-secondary');
      expect(again.textContent).toMatch(/^Try again in \d+s$/);
      expect(again.disabled).toBe(true);
    });

    it(`${label}: one that fails again leaves the filled button counting down`, async () => {
      const utils = await open();
      api.resendVerificationEmail.mockResolvedValueOnce({ verificationSent: false });
      fireEvent.click(utils.getByRole('button', { name: 'Send the link' }));
      await waitFor(() => expect(utils.getByText(/did not go out either/i)).toBeTruthy());
      const filled = utils.container.querySelector('.auth-primary');
      expect(filled.textContent).toMatch(/^Try again in \d+s$/);
      expect(filled.disabled).toBe(true);
      expect(utils.queryByRole('button', { name: OPENED })).toBeNull();
    });
  });

  it('the venue portal names a mailbox it cannot reach on that same button', async () => {
    const utils = await toVenueWait({ reply: { verificationSent: false, mailRefused: true } });
    const filled = utils.container.querySelector('.auth-primary');
    expect(filled.textContent).toBe('We cannot mail that address');
    expect(filled.disabled).toBe(true);
  });

  it.each([['personal sign-up', toSignupWait], ['venue portal', toVenueWait]])(
    '%s: a refused address is named even when the check answers first', async (_, open) => {
      const utils = await open();
      const checkSays = held();
      let refuse;
      api.resendVerificationEmail.mockImplementationOnce(() => new Promise((resolve) => { refuse = resolve; }));
      fireEvent.click(utils.getByRole('button', { name: OPENED }));
      fireEvent.click(utils.getByRole('button', { name: 'Send the link again' }));
      await checkSays({ user: { email_verified: false } });
      expect(utils.getByRole('status').textContent).toBe(NOT_CONFIRMED);
      await act(async () => { refuse({ verificationSent: false, mailRefused: true }); await Promise.resolve(); });
      expect(utils.getByRole('status').textContent).toMatch(/^We cannot mail this address/);
    });
});
