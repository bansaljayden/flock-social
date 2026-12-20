/** `LoginScreen`'s date field is not a signup question. */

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
  googleLoginWithToken: jest.fn(),
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
}));

// Default AND the named export the sign-in screens read for their hint line.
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

const api = require('../services/api');
const LoginScreen = require('../components/auth/LoginScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const AUTH_DIR = path.join(__dirname, '..', 'components', 'auth');
const LOGIN_SRC = fs.readFileSync(path.join(AUTH_DIR, 'LoginScreen.js'), 'utf8');
const APPLE_SRC = fs.readFileSync(path.join(AUTH_DIR, 'AppleSignInButton.js'), 'utf8');

// The screen only shows the date field after the server has asked for one, so
// every test starts by getting the 403 that reveals it.
const renderWithDobAsked = async () => {
  api.login.mockRejectedValueOnce(
    Object.assign(new Error('Add your date of birth to continue.'), {
      status: 403, data: { needsDob: true },
    })
  );
  const utils = render(
    React.createElement(LoginScreen, {
      onLoginSuccess: jest.fn(), onSwitchToSignup: jest.fn(), onSwitchToVenueLogin: jest.fn(),
    })
  );
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.submit(utils.container.querySelector('form'));
  await waitFor(() => expect(utils.getByLabelText(/date of birth/i)).toBeTruthy());
  expect(api.login).toHaveBeenCalledTimes(1);
  return utils;
};

const yearsAgo = (n) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().split('T')[0];
};

describe('an under-13 date cannot leave the sign-in screen unread', () => {
  it('reads the date back in words before anything is sent', async () => {
    const { getByLabelText, getByText } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });

    expect(getByText('You entered March 4, 2015.')).toBeTruthy();
    expect(getByText('Check this date')).toBeTruthy();
  });

  it('blocks the submit while the date is unconfirmed', async () => {
    const { container, getByLabelText, getByRole } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });

    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(getByRole('alert').textContent).toMatch(/check the date of birth/i));
    // One call: the one that revealed the field. The mistyped date never left
    // the device, so no row was written and no session was revoked.
    expect(api.login).toHaveBeenCalledTimes(1);
  });

  it('sends the date once the person says it is right', async () => {
    const { container, getByLabelText, getByText } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });
    fireEvent.click(getByText('That date is right'));

    api.login.mockRejectedValueOnce(Object.assign(new Error("We can't create a Flock account for you."), {
      status: 403, data: {},
    }));
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(2));
    expect(api.login).toHaveBeenLastCalledWith('sam@example.com', 'Password1', '2015-03-04');
  });

  it('asks again if the date changes after being confirmed', async () => {
    const { container, getByLabelText, getByText, queryByText } = await renderWithDobAsked();
    const field = getByLabelText(/date of birth/i);
    fireEvent.change(field, { target: { value: '2015-03-04' } });
    fireEvent.click(getByText('That date is right'));
    expect(queryByText('Check this date')).toBeNull();

    // A second typo after the first was confirmed is still a typo.
    fireEvent.change(field, { target: { value: '2016-07-02' } });
    expect(getByText('You entered July 2, 2016.')).toBeTruthy();
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(1));
  });

  it('never appears for a date the age gate accepts', async () => {
    const { container, getByLabelText, queryByText } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: yearsAgo(20) } });
    expect(queryByText('Check this date')).toBeNull();

    api.login.mockResolvedValueOnce({ user: { id: 4 } });
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(2));
  });

  it('guards the Google path, not just the form', async () => {
    const { getByText, getByLabelText, getByRole } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });

    fireEvent.click(getByText(/continue with google/i));
    await waitFor(() => expect(getByRole('alert').textContent).toMatch(/check the date of birth/i));
    expect(api.googleLoginWithToken).not.toHaveBeenCalled();
  });
});

describe('the shape of the choice, so it is not undone by accident', () => {
  it('the field stays uncapped', async () => {
    // The reasoning is written out above the declaration in LoginScreen.js.
    const { getByLabelText } = await renderWithDobAsked();
    expect(getByLabelText(/date of birth/i).hasAttribute('max')).toBe(false);
  });

  it('the screen names no age and no rule, with the panel up', async () => {
    // A refusal that teaches which birthday gets in is not a neutral age screen (16 CFR
    // 312, and the note above the age gate in routes/auth.js).
    const { getByLabelText, container } = await renderWithDobAsked();
    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });

    const visible = container.cloneNode(true);
    visible.querySelectorAll('style, script').forEach((el) => el.remove());
    const onScreen = visible.textContent;
    expect(onScreen).toContain('You entered March 4, 2015.');
    expect(onScreen).not.toMatch(/\b13\b/);
    expect(onScreen).not.toMatch(/\b(older|younger|age|ages|minimum)\b/i);
  });

  it('Apple is stopped before its sheet opens, not after', () => {
    // The one path a screen cannot re-enter for the user: the native sheet
    // needs the button's own tap, so an after-the-fact undo does not exist.
    expect(APPLE_SRC).toMatch(/if \(beforeAuthorize && beforeAuthorize\(\) === false\) return;/);
    expect(LOGIN_SRC).toMatch(/beforeAuthorize=\{\(\) => \{/);
  });
});

describe('the venue portal carries the same read-back on its sign-in half', () => {
  // Same field, same server path, and the account it would end belongs to a customer.
  it('blocks the submit until the date is confirmed', async () => {
    api.login.mockRejectedValueOnce(
      Object.assign(new Error('Add your date of birth to continue.'), {
        status: 403, data: { needsDob: true },
      })
    );
    const { container, getByLabelText, getByText, getByRole } = render(
      React.createElement(VenueLoginScreen, { onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn() })
    );
    fireEvent.change(getByLabelText('Email'), { target: { value: 'bar@example.com' } });
    fireEvent.change(getByLabelText('Password'), { target: { value: 'Password1' } });
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(getByLabelText(/date of birth/i)).toBeTruthy());

    fireEvent.change(getByLabelText(/date of birth/i), { target: { value: '2015-03-04' } });
    expect(getByText('You entered March 4, 2015.')).toBeTruthy();
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(getByRole('alert').textContent).toMatch(/check the date of birth/i));
    expect(api.login).toHaveBeenCalledTimes(1);

    fireEvent.click(getByText('That date is right'));
    api.login.mockRejectedValueOnce(Object.assign(new Error("We can't create a Flock account for you."), {
      status: 403, data: {},
    }));
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(2));
    expect(api.login).toHaveBeenLastCalledWith('bar@example.com', 'Password1', '2015-03-04');
  });
});
