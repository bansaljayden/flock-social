/**
 * Return on a sign-up or sign-in field goes to the next empty field. Only a filled form is sent
 * from the keyboard, so nobody is shown an error for a field they have not reached.
 */
const React = require('react');
const { render, cleanup, fireEvent } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  trackAuthScreen: jest.fn(),
  signup: jest.fn(() => new Promise(() => {})),
  login: jest.fn(() => new Promise(() => {})),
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

const api = require('../services/api');
const SignupScreen = require('../components/auth/SignupScreen').default;
const LoginScreen = require('../components/auth/LoginScreen').default;
const { returnGoesOn } = require('../components/auth/AuthShell');

const pressReturn = (field) => fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  jest.clearAllMocks();
});
afterEach(cleanup);

test('sign-up: Return walks name, email, year, password, and nothing is sent or flagged on the way', () => {
  const view = render(React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} }));
  const name = view.getByLabelText('Name');
  const email = view.getByLabelText('Email');
  const year = view.getByLabelText('Year of birth');
  const password = view.getByLabelText('Password');

  fireEvent.change(name, { target: { value: 'Ren' } });
  name.focus();
  expect(pressReturn(name)).toBe(false);
  expect(document.activeElement).toBe(email);

  fireEvent.change(email, { target: { value: 'ren@example.test' } });
  expect(pressReturn(email)).toBe(false);
  expect(document.activeElement).toBe(year);

  fireEvent.change(year, { target: { value: '2004' } });
  expect(pressReturn(year)).toBe(false);
  expect(document.activeElement).toBe(password);

  expect(view.queryByRole('alert')).toBeNull();
  expect(api.signup).not.toHaveBeenCalled();
});

test('sign-up: Return passes over a field that is already filled', () => {
  const view = render(React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} }));
  fireEvent.change(view.getByLabelText('Email'), { target: { value: 'ren@example.test' } });
  const name = view.getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Ren' } });
  pressReturn(name);
  expect(document.activeElement).toBe(view.getByLabelText('Year of birth'));
});

test('Return on the last field, or on a filled form, is left to send the form', () => {
  const view = render(React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} }));
  fireEvent.change(view.getByLabelText('Name'), { target: { value: 'Ren' } });
  fireEvent.change(view.getByLabelText('Email'), { target: { value: 'ren@example.test' } });
  fireEvent.change(view.getByLabelText('Year of birth'), { target: { value: '2004' } });
  const password = view.getByLabelText('Password');
  fireEvent.change(password, { target: { value: 'Abcdefg1' } });
  // Not prevented: the browser sends the form, as it does today.
  expect(pressReturn(password)).toBe(true);
  expect(pressReturn(view.getByLabelText('Name'))).toBe(true);
});

test('Return on an empty field is left alone, so the form still says what is missing', () => {
  const view = render(React.createElement(SignupScreen, { onSignupSuccess: () => {}, onSwitchToLogin: () => {} }));
  const name = view.getByLabelText('Name');
  name.focus();
  expect(pressReturn(name)).toBe(true);
  expect(document.activeElement).toBe(name);
});

test('sign-in: Return on the email goes to the password', () => {
  const view = render(React.createElement(LoginScreen, {
    onLoginSuccess: () => {}, onSwitchToSignup: () => {}, onSwitchToVenueLogin: () => {},
  }));
  const email = view.getByLabelText('Email');
  fireEvent.change(email, { target: { value: 'ren@example.test' } });
  expect(pressReturn(email)).toBe(false);
  expect(document.activeElement).toBe(view.getByLabelText('Password'));
  expect(view.queryByRole('alert')).toBeNull();
  expect(api.login).not.toHaveBeenCalled();
});

test('a Return that ends a composition, and one pressed on a button, are not taken', () => {
  document.body.innerHTML = '<input id="a" value="x"><input id="b" value="">';
  const a = document.getElementById('a');
  const prevented = jest.fn();
  returnGoesOn({ key: 'Enter', nativeEvent: { isComposing: true }, target: a, preventDefault: prevented }, ['a', 'b']);
  returnGoesOn({ key: 'Enter', nativeEvent: {}, target: { id: 'other', value: 'x' }, preventDefault: prevented }, ['a', 'b']);
  returnGoesOn({ key: 'a', nativeEvent: {}, target: a, preventDefault: prevented }, ['a', 'b']);
  expect(prevented).not.toHaveBeenCalled();
  returnGoesOn({ key: 'Enter', nativeEvent: {}, target: a, preventDefault: prevented }, ['a', 'missing', 'b']);
  expect(prevented).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(document.getElementById('b'));
  document.body.innerHTML = '';
});
