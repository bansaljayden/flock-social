/**
 * Every sign-in and sign-up screen draws on AuthShell, whose column is a viewport-tall
 * flex column with a hero that stretches.
 */

const fs = require('fs');
const path = require('path');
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

const mockAppleAuthorize = jest.fn();
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: (...args) => mockAppleAuthorize(...args) },
}));

const api = require('../services/api');
const LoginScreen = require('../components/auth/LoginScreen').default;
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;
const VerifyEmailPage = require('../components/auth/VerifyEmailPage').default;
const { ForgotPasswordScreen, ResetPasswordScreen } = require('../components/auth/PasswordReset');

const SHELL_SRC = fs.readFileSync(path.join(__dirname, '..', 'components', 'auth', 'AuthShell.js'), 'utf8');
const FRAME_SRC = fs.readFileSync(path.join(__dirname, '..', 'components', 'auth', 'authFrame.css'), 'utf8');

// The shape the server mints for both link kinds: 32 hex, a dot, a verifier.
const TOKEN = `${'0123456789abcdef'.repeat(2)}.${'Ab-_'.repeat(11)}`;

const asNativeIos = () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
};

const httpError = (status, message, data) => Object.assign(new Error(message), { status, data, userFacing: true });

/** The rule, checked on whatever is on screen: one filled button, in the bar,
 *  the bar last in <main> after the sheet, and nothing else in the bar. */
const theOneFilledButton = (container) => {
  const filled = container.querySelectorAll('.auth-primary');
  expect(filled).toHaveLength(1);
  const bar = container.querySelector('.auth-actions');
  expect(bar).not.toBeNull();
  expect(bar.contains(filled[0])).toBe(true);
  const main = bar.parentElement;
  expect(main.tagName).toBe('MAIN');
  expect(main.lastElementChild).toBe(bar);
  expect(bar.previousElementSibling.classList.contains('auth-sheet')).toBe(true);
  expect(bar.children).toHaveLength(1);
  return filled[0];
};

const openLogin = () => render(React.createElement(LoginScreen, {
  onLoginSuccess: jest.fn(), onSwitchToSignup: jest.fn(), onSwitchToVenueLogin: jest.fn(),
}));
const openSignup = (onSignupSuccess = jest.fn()) => render(React.createElement(SignupScreen, {
  onSignupSuccess, onSwitchToLogin: jest.fn(),
}));
const openVenue = (onLoginSuccess = jest.fn()) => render(React.createElement(VenueLoginScreen, {
  onLoginSuccess, onSwitchToUserLogin: jest.fn(),
}));

const fillSignup = (utils, { name = 'Sam', email = 'sam@example.com', year = '1999', password = 'Password1' } = {}) => {
  fireEvent.change(utils.getByLabelText('Name'), { target: { value: name } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: email } });
  const yearField = utils.queryByLabelText('Year of birth');
  if (yearField) fireEvent.change(yearField, { target: { value: year } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: password } });
};

const realInnerHeight = window.innerHeight;

beforeEach(() => {
  delete window.Capacitor;
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  jest.clearAllMocks();
  delete window.Capacitor;
  delete window.visualViewport;
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: realInnerHeight });
});

describe('every auth screen keeps exactly one filled button, in the bar', () => {
  it('Sign in, on the web (the form first)', () => {
    const { container, getByRole } = openLogin();
    expect(theOneFilledButton(container)).toBe(getByRole('button', { name: 'Sign in' }));
  });

  it('Sign in, in the iPhone app (the providers first)', () => {
    asNativeIos();
    const { container, getByRole } = openLogin();
    expect(theOneFilledButton(container)).toBe(getByRole('button', { name: 'Sign in' }));
  });

  it('Create account, on the web and in the iPhone app', () => {
    const web = openSignup();
    expect(theOneFilledButton(web.container)).toBe(web.getByRole('button', { name: 'Create account' }));
    web.unmount();
    asNativeIos();
    const app = openSignup();
    expect(theOneFilledButton(app.container)).toBe(app.getByRole('button', { name: 'Create account' }));
  });

  it('the venue portal, on both halves', () => {
    const utils = openVenue();
    expect(theOneFilledButton(utils.container)).toBe(utils.getByRole('button', { name: 'Sign in' }));
    fireEvent.click(utils.getByRole('button', { name: 'Create an account' }));
    expect(theOneFilledButton(utils.container)).toBe(utils.getByRole('button', { name: 'Create account' }));
  });

  it('Forgot password, before and after the link is sent', async () => {
    api.default.mockResolvedValueOnce({ ok: true });
    const utils = render(React.createElement(ForgotPasswordScreen, { onBack: jest.fn(), initialEmail: 'sam@example.com' }));
    const send = theOneFilledButton(utils.container);
    expect(send.textContent).toBe('Send me a link');
    fireEvent.click(send);
    await waitFor(() => expect(utils.getByText(/Sent to sam@example.com/)).toBeTruthy());
    // An address with no account gets this same screen and no email, ever, so
    // the screen has to say what else it could be.
    expect(utils.getByText(/different email, or with Google or Apple/)).toBeTruthy();
    expect(theOneFilledButton(utils.container).textContent).toBe('Back to sign in');
  });

  it('Set a new password: the form, then the done screen', async () => {
    window.history.replaceState({}, '', `/reset-password#token=${TOKEN}`);
    api.default.mockResolvedValueOnce({ valid: true, email: 'sam@example.com' });
    const utils = render(React.createElement(ResetPasswordScreen, { onSignIn: jest.fn(), onRequestNew: jest.fn() }));
    await waitFor(() => expect(utils.getByLabelText('New password')).toBeTruthy());
    const save = theOneFilledButton(utils.container);
    expect(save.textContent).toBe('Save new password');

    fireEvent.change(utils.getByLabelText('New password'), { target: { value: 'Password1' } });
    fireEvent.change(utils.getByLabelText('Type it again'), { target: { value: 'Password1' } });
    api.default.mockResolvedValueOnce({});
    fireEvent.click(save);
    await waitFor(() => expect(utils.getByText('Your password is set.')).toBeTruthy());
    expect(api.default).toHaveBeenLastCalledWith('/api/auth/reset-password', expect.objectContaining({ method: 'POST' }));
    expect(theOneFilledButton(utils.container).textContent).toBe('Sign in');
  });

  it('a dead reset link offers a new one from the bar', async () => {
    window.history.replaceState({}, '', `/reset-password#token=${TOKEN}`);
    api.default.mockResolvedValueOnce({ valid: false, reason: 'expired' });
    const utils = render(React.createElement(ResetPasswordScreen, { onSignIn: jest.fn(), onRequestNew: jest.fn() }));
    await waitFor(() => expect(utils.getByText('That link expired')).toBeTruthy());
    expect(theOneFilledButton(utils.container).textContent).toBe('Send me a new link');
  });

  it('while the link is being checked there is nothing to press, and the sheet ends the screen', () => {
    window.history.replaceState({}, '', `/reset-password#token=${TOKEN}`);
    api.default.mockReturnValueOnce(new Promise(() => {}));
    const { container } = render(React.createElement(ResetPasswordScreen, { onSignIn: jest.fn(), onRequestNew: jest.fn() }));
    expect(container.querySelector('.auth-primary')).toBeNull();
    expect(container.querySelector('.auth-actions')).toBeNull();
    // :last-child is what puts the home indicator inset back under the sheet.
    const sheet = container.querySelector('.auth-sheet');
    expect(sheet.parentElement.lastElementChild).toBe(sheet);
  });

  it('Confirm your email (the page the signup link lands on)', () => {
    window.history.replaceState({}, '', `/verify-email#token=${TOKEN}`);
    const { container, getByRole } = render(React.createElement(VerifyEmailPage));
    expect(theOneFilledButton(container)).toBe(getByRole('button', { name: 'Confirm my email' }));
  });
});

describe('a button in the bar still belongs to its form', () => {
  it('Sign in submits the sign-in form: an empty one is answered, and nothing is sent', async () => {
    const { container, getByRole } = openLogin();
    const button = getByRole('button', { name: 'Sign in' });
    const form = container.querySelector('form');
    expect(button.getAttribute('type')).toBe('submit');
    // The form owner a browser resolves from form="...", which is also the
    // button Enter in a field presses (implicit submission).
    expect(button.form).toBe(form);
    expect(form.contains(button)).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(getByRole('alert').textContent).toMatch(/email address you signed up with/i));
    expect(api.login).not.toHaveBeenCalled();
  });

  it('Create account submits the sign-up form', async () => {
    const utils = openSignup();
    const button = utils.getByRole('button', { name: 'Create account' });
    expect(button.form).toBe(utils.container.querySelector('form'));
    fireEvent.click(button);
    await waitFor(() => expect(utils.getByRole('alert').textContent).toMatch(/name your friends know you by/i));
    expect(api.signup).not.toHaveBeenCalled();
  });

  it('the venue portal\'s button submits its form, on both halves', async () => {
    const utils = openVenue();
    expect(utils.getByRole('button', { name: 'Sign in' }).form).toBe(utils.container.querySelector('form'));
    fireEvent.click(utils.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(utils.getByRole('alert').textContent).toMatch(/add your email address/i));
    fireEvent.click(utils.getByRole('button', { name: 'Create an account' }));
    fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(utils.getByRole('alert').textContent).toMatch(/add your name/i));
    expect(api.login).not.toHaveBeenCalled();
    expect(api.signup).not.toHaveBeenCalled();
  });
});

describe('messages and links cannot move the button', () => {
  it('an error renders in the sheet, and the bar still holds only the button', async () => {
    api.login.mockRejectedValueOnce(httpError(401, 'Wrong email or password'));
    const { container, getByLabelText, getByRole } = openLogin();
    fireEvent.change(getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    fireEvent.change(getByLabelText('Password'), { target: { value: 'nope' } });
    fireEvent.click(getByRole('button', { name: 'Sign in' }));
    const alert = await waitFor(() => getByRole('alert'));
    expect(alert.textContent).toBe('Wrong email or password');
    expect(alert.closest('.auth-sheet')).not.toBeNull();
    expect(alert.closest('.auth-actions')).toBeNull();
    theOneFilledButton(container);
  });

  it('the links under the form stay in the sheet', () => {
    const { container, getByRole } = openLogin();
    for (const name of ['Forgot password?', 'Create an account']) {
      const link = getByRole('button', { name });
      expect(link.closest('.auth-sheet')).not.toBeNull();
    }
    expect(container.querySelector('.auth-legal')).toBeNull();
    const signup = openSignup();
    // The consent line stays in the sheet too, ahead of the bar's button.
    expect(signup.container.querySelector('.auth-legal').closest('.auth-sheet')).not.toBeNull();
  });
});

describe('a held year step puts its Continue in the bar', () => {
  const yearAsk = () => httpError(403,
    'No Flock account yet. Add the year you were born, then tap Continue with Apple again.',
    { needsDob: true, dobGranularity: 'year' });

  it('on the sign-in screen: Continue is the one filled button, and the email form steps aside', async () => {
    asNativeIos();
    const utils = openLogin();
    mockAppleAuthorize.mockResolvedValueOnce({ response: { identityToken: 'apple-token', authorizationCode: 'apple-code', user: 'apple-user' } });
    api.appleLogin.mockRejectedValueOnce(yearAsk());
    fireEvent.click(utils.getByRole('button', { name: /continue with apple/i }));
    await waitFor(() => expect(utils.queryByRole('button', { name: /^continue$/i })).not.toBeNull());

    expect(theOneFilledButton(utils.container)).toBe(utils.getByRole('button', { name: /^continue$/i }));
    expect(utils.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(utils.container.querySelector('input[type="email"]')).toBeNull();
    // The year field is where the Apple button was, in the sheet.
    expect(utils.getByLabelText('Year of birth').closest('.auth-sheet')).not.toBeNull();

    fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: '2000' } });
    api.appleLogin.mockResolvedValueOnce({ user: { id: 7 } });
    fireEvent.click(utils.getByRole('button', { name: /^continue$/i }));
    await waitFor(() => expect(api.appleLogin).toHaveBeenCalledTimes(2));
  });

  it('a step that has lost its hold leaves the bar empty: the provider\'s own button is the way on', async () => {
    asNativeIos();
    const utils = openSignup();
    mockAppleAuthorize.mockResolvedValueOnce({ response: { identityToken: 'apple-token', authorizationCode: 'apple-code', user: 'apple-user' } });
    api.appleLogin.mockRejectedValueOnce(yearAsk());
    fireEvent.click(utils.getByRole('button', { name: /continue with apple/i }));
    await waitFor(() => expect(utils.queryByRole('button', { name: /^continue$/i })).not.toBeNull());
    fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: '2000' } });
    // The server refuses the held credentials for good (a 401 lapse).
    api.appleLogin.mockRejectedValueOnce(httpError(401, 'Apple sign-in expired.'));
    fireEvent.click(utils.getByRole('button', { name: /^continue$/i }));
    await waitFor(() => expect(utils.getByRole('button', { name: /continue with apple/i })).toBeTruthy());
    expect(utils.container.querySelector('.auth-primary')).toBeNull();
    expect(utils.container.querySelector('.auth-actions')).toBeNull();
  });
});

describe('the confirm screen after signing up', () => {
  const toConfirmScreen = async (onSignupSuccess = jest.fn()) => {
    api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true, user: { id: 5 } });
    const utils = openSignup(onSignupSuccess);
    fillSignup(utils);
    fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
    return utils;
  };

  it('the filled button is the way forward, and sending the link again is the outlined one in the sheet', async () => {
    const utils = await toConfirmScreen();
    expect(theOneFilledButton(utils.container)).toBe(utils.getByRole('button', { name: 'I opened the link, continue' }));
    const resend = utils.getByRole('button', { name: 'Send the link again' });
    expect(resend.className).toBe('auth-secondary');
    expect(resend.closest('.auth-sheet')).not.toBeNull();
  });

  it('the filled button checks the account and goes on when the address is confirmed', async () => {
    const onSignupSuccess = jest.fn();
    const utils = await toConfirmScreen(onSignupSuccess);
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 5, email_verified: true } });
    fireEvent.click(utils.getByRole('button', { name: 'I opened the link, continue' }));
    await waitFor(() => expect(onSignupSuccess).toHaveBeenCalledWith({ id: 5, email_verified: true }));
  });

  const toVenueConfirmScreen = async (onLoginSuccess = jest.fn()) => {
    api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true });
    const utils = openVenue(onLoginSuccess);
    fireEvent.click(utils.getByRole('button', { name: 'Create an account' }));
    fireEvent.change(utils.getByLabelText('Your name'), { target: { value: 'Sam' } });
    fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'venue@example.com' } });
    fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: '1980' } });
    fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
    fireEvent.click(utils.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
    return utils;
  };

  it('the venue portal\'s confirm screen is laid out the same way', async () => {
    const utils = await toVenueConfirmScreen();
    expect(theOneFilledButton(utils.container)).toBe(utils.getByRole('button', { name: 'I opened the link, continue' }));
    const resend = utils.getByRole('button', { name: 'Send the link again' });
    expect(resend.className).toBe('auth-secondary');
    expect(resend.closest('.auth-sheet')).not.toBeNull();
  });

  it('and its filled button goes on into the portal once the address is confirmed', async () => {
    const onLoginSuccess = jest.fn();
    const utils = await toVenueConfirmScreen(onLoginSuccess);
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 6, email_verified: false } });
    fireEvent.click(utils.getByRole('button', { name: 'I opened the link, continue' }));
    await waitFor(() => expect(utils.getByText('Not confirmed yet. Open the link in the email, then come back and tap this again.')).toBeTruthy());
    expect(onLoginSuccess).not.toHaveBeenCalled();
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 6, email_verified: true } });
    fireEvent.click(utils.getByRole('button', { name: 'I opened the link, continue' }));
    await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith({ id: 6, email_verified: true }));
  });

  describe('coming back to the screen after opening the link somewhere else', () => {
    // One return fires both events.
    const comeBack = () => act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

    it('sign-up goes on by itself, asking once', async () => {
      const onSignupSuccess = jest.fn();
      await toConfirmScreen(onSignupSuccess);
      api.getCurrentUser.mockResolvedValue({ user: { id: 5, email_verified: true } });
      comeBack();
      await waitFor(() => expect(onSignupSuccess).toHaveBeenCalledWith({ id: 5, email_verified: true }));
      expect(api.getCurrentUser).toHaveBeenCalledTimes(1);
      expect(onSignupSuccess).toHaveBeenCalledTimes(1);
    });

    it('the venue portal does the same', async () => {
      const onLoginSuccess = jest.fn();
      await toVenueConfirmScreen(onLoginSuccess);
      api.getCurrentUser.mockResolvedValue({ user: { id: 6, email_verified: true } });
      comeBack();
      await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith({ id: 6, email_verified: true }));
      expect(api.getCurrentUser).toHaveBeenCalledTimes(1);
      expect(onLoginSuccess).toHaveBeenCalledTimes(1);
    });

    it('an unconfirmed address, or a read that fails, changes nothing on screen', async () => {
      for (const answer of [() => Promise.resolve({ user: { id: 6, email_verified: false } }), () => Promise.reject(httpError(503, 'Down for a moment.'))]) {
        const onLoginSuccess = jest.fn();
        const utils = await toVenueConfirmScreen(onLoginSuccess);
        api.getCurrentUser.mockImplementationOnce(answer);
        comeBack();
        await settle();
        expect(api.getCurrentUser).toHaveBeenCalledTimes(1);
        expect(onLoginSuccess).not.toHaveBeenCalled();
        expect(utils.queryByRole('status')).toBeNull();
        expect(utils.getByRole('button', { name: 'I opened the link, continue' }).disabled).toBe(false);
        utils.unmount();
        jest.clearAllMocks();
      }
    });

    it('a page still hidden asks nothing, and neither does a screen that was left', async () => {
      const utils = await toVenueConfirmScreen();
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      try {
        comeBack();
        await settle();
        expect(api.getCurrentUser).not.toHaveBeenCalled();
      } finally {
        delete document.visibilityState;
      }
      fireEvent.click(utils.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(utils.queryByText('Confirm your email')).toBeNull());
      comeBack();
      await settle();
      expect(api.getCurrentUser).not.toHaveBeenCalled();
    });
  });
});

describe('the bar rides the keyboard', () => {
  it('the keyboard\'s quantized footprint and its slack are set where the bar reads them', () => {
    // A 344px keyboard over an 844px window: 320 once rounded down to the
    // 80px step, with the step itself as slack under the button.
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { height: 500, offsetTop: 0, addEventListener: jest.fn(), removeEventListener: jest.fn() },
    });
    let utils;
    act(() => { utils = openLogin(); });
    const root = utils.container.querySelector('.auth-root');
    expect(root.style.getPropertyValue('--kb-pad')).toBe('320px');
    expect(root.style.getPropertyValue('--kb-slack')).toBe('80px');
  });

  describe('in the app, where nothing shrinks for the keys', () => {
    const keysUp = (height) => act(() => { window.dispatchEvent(Object.assign(new Event('keyboardWillShow'), { keyboardHeight: height })); });
    const keysDown = () => act(() => { window.dispatchEvent(new Event('keyboardWillHide')); });
    let shown;
    beforeEach(() => {
      asNativeIos();
      shown = [];
      Element.prototype.scrollIntoView = function scrollIntoView(how) { shown.push([this.id, how && how.block]); };
    });
    afterEach(() => { delete Element.prototype.scrollIntoView; });

    it('the keyboard\'s own events lift the bar, and the suggestions row coming and going moves nothing', () => {
      const { container } = openLogin();
      const pad = () => container.querySelector('.auth-root').style.getPropertyValue('--kb-pad');
      keysUp(291);
      expect(pad()).toBe('max(0px, calc(291px - var(--safe-bottom)))');
      keysUp(336);
      expect(pad()).toBe('max(0px, calc(336px - var(--safe-bottom)))');
      keysUp(291);
      expect(pad()).toBe('max(0px, calc(336px - var(--safe-bottom)))');
      expect(container.querySelector('.auth-root').style.getPropertyValue('--kb-slack')).toBe('0px');
      keysDown();
      expect(pad()).toBe('0px');
    });

    it('the field being typed in is brought above the keys, and so is the next one', () => {
      const { getByLabelText } = openLogin();
      act(() => { getByLabelText('Email').focus(); });
      expect(shown).toEqual([]);
      keysUp(336);
      expect(shown).toEqual([['login-email', 'nearest']]);
      act(() => { getByLabelText('Password').focus(); });
      expect(shown).toEqual([['login-email', 'nearest'], ['login-password', 'nearest']]);
      keysDown();
      act(() => { getByLabelText('Email').focus(); });
      expect(shown).toHaveLength(2);
    });

    it('a screen that opens with the keys already up, as Forgot password does, knows it', () => {
      document.documentElement.style.setProperty('--kb-height', '336px');
      try {
        const { container, getByLabelText } = render(React.createElement(ForgotPasswordScreen, { onBack: jest.fn() }));
        expect(document.activeElement).toBe(getByLabelText('Email'));
        expect(container.querySelector('.auth-root').style.getPropertyValue('--kb-pad')).toBe('max(0px, calc(336px - var(--safe-bottom)))');
        expect(shown).toEqual([['forgot-email', 'nearest']]);
      } finally {
        document.documentElement.style.removeProperty('--kb-height');
      }
    });

    it('the same holds on sign-up and on the venue portal', () => {
      const signup = openSignup();
      act(() => { signup.getByLabelText('Password').focus(); });
      keysUp(336);
      expect(shown.map(([id]) => id)).toEqual([signup.getByLabelText('Password').id]);
      keysDown();
      signup.unmount();
      const venue = openVenue();
      act(() => { venue.getByLabelText('Password').focus(); });
      keysUp(336);
      expect(shown[1][0]).toBe(venue.getByLabelText('Password').id);
    });
  });

  it('with no keyboard both are zero', () => {
    const { container } = openLogin();
    const root = container.querySelector('.auth-root');
    expect(root.style.getPropertyValue('--kb-pad')).toBe('0px');
    expect(root.style.getPropertyValue('--kb-slack')).toBe('0px');
  });

  it('the stylesheet sticks the bar to the bottom, lifted by the keyboard, and keeps the sheet from carrying the inset twice', () => {
    // A rule runs to the first brace that ends a line; the stylesheet's
    // ${AUTH...} interpolations close with a brace too, but mid-line.
    const block = (selector, src = FRAME_SRC) => {
      const at = src.indexOf(`${selector} {`);
      expect(at).toBeGreaterThan(-1);
      return src.slice(at, at + src.slice(at).search(/\}\r?\n/));
    };
    const bar = block('.auth-actions', SHELL_SRC);
    expect(bar).toMatch(/position: sticky;/);
    expect(bar).toMatch(/bottom: calc\(var\(--cb-height, 0px\) \+ var\(--kb-pad, 0px\)\);/);
    expect(bar).toMatch(/padding: 12px 22px max\(calc\(var\(--safe-bottom\) \+ 16px\), calc\(var\(--kb-slack, 0px\) \+ 12px\)\);/);
    // Opaque, in the sheet's own colour, so the sheet scrolls under it.
    expect(bar).toMatch(/background: \$\{AUTH\.sheet\};/);
    expect(block('.auth-sheet')).not.toMatch(/--safe-bottom/);
    expect(block('.auth-sheet:last-child')).toMatch(/padding-bottom: calc\(var\(--safe-bottom\) \+ 24px\);/);
    // A field or an error a screen focuses scrolls into view above the bar.
    expect(block('.auth-root')).toMatch(/scroll-padding-bottom: calc\(var\(--kb-pad, 0px\) \+ 160px\);/);
  });
});
