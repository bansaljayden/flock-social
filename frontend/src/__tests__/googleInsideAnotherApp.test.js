/** Google refuses sign-in from another app's built-in browser, so a tap there says so and opens nothing. */
const React = require('react');
const { render, fireEvent, screen } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
  RESET_DONE_KEY: 'flock_reset_done',
  userMessage: (err, fallback) => (err && err.userFacing && err.message) || fallback,
}));
const mockWebStart = jest.fn();
window.google = { accounts: { oauth2: {} } };
jest.mock('@react-oauth/google', () => ({ useGoogleLogin: () => mockWebStart }));

process.env.REACT_APP_GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || 'web-client.apps.googleusercontent.com';
const { inAppBrowser } = require('../lib/inAppBrowser');
const { googleBlockedInside } = require('../components/auth/useGoogleAuth');
const LoginScreen = require('../components/auth/LoginScreen').default;
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const SNAPCHAT = `${IPHONE} Snapchat/13.10.0.40 (like Safari/8618.1.15, panda)`;
const as = (ua) => jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);

beforeEach(() => mockWebStart.mockClear());
afterEach(() => jest.restoreAllMocks());

test.each([
  [SNAPCHAT, 'Snapchat'],
  ['Mozilla/5.0 (Linux; Android 12; Pixel 6 Pro; wv) Chrome/103.0 Mobile Safari/537.36Snapchat/11.83.0.31 (Pixel 6 Pro; Android 12)', 'Snapchat'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.1 (iPhone15,2; iOS 18_0; en_US)', 'Instagram'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 musical_ly_37.0 BytedanceWebview/d8a21c6', 'TikTok'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/480.0]', 'Messenger'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 [FBAN/FBIOS;FBAV/480.0]', 'Facebook'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.31', 'LinkedIn'],
  ['Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0;]', 'Facebook'],
  ['Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0 Mobile Safari/537.36', "another app's browser"],
  [IPHONE, ''],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36', ''],
  ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36', ''],
])('%s is %s', (ua, app) => {
  expect(inAppBrowser(ua)).toBe(app);
});

const SCREENS = [
  ['sign in', () => React.createElement(LoginScreen, { onLoginSuccess: jest.fn(), onSwitchToSignup: jest.fn(), onSwitchToVenueLogin: jest.fn() })],
  ['sign up', () => React.createElement(SignupScreen, { onSignupSuccess: jest.fn(), onSwitchToLogin: jest.fn() })],
  ['the venue portal', () => React.createElement(VenueLoginScreen, { onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn() })],
  ['venue sign up', () => React.createElement(VenueLoginScreen, { onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn(), startOnRegister: true })],
];

test.each(SCREENS)('%s, inside Snapchat: the first tap says why and names the ways that work', (name, make) => {
  as(SNAPCHAT);
  render(make());
  fireEvent.click(screen.getByRole('button', { name: /Continue with Google/ }));
  expect(screen.getByText("Google doesn't allow sign-in inside Snapchat. Use your email here, or open this page in your browser.")).toBeTruthy();
  expect(mockWebStart).not.toHaveBeenCalled();
});

test('inside an app that does not give its name the words still read as a sentence', () => {
  expect(googleBlockedInside(inAppBrowser('Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) Chrome/141.0 Mobile Safari/537.36')))
    .toBe("Google doesn't allow sign-in inside another app's browser. Use your email here, or open this page in your browser.");
});

test('in an ordinary browser the tap opens Google', () => {
  as(IPHONE);
  render(SCREENS[0][1]());
  fireEvent.click(screen.getByRole('button', { name: /Continue with Google/ }));
  expect(mockWebStart).toHaveBeenCalledTimes(1);
});

test('the check for somebody already signed in does not offer email, which it does not have', () => {
  expect(googleBlockedInside('Instagram', true)).toBe("Google doesn't allow sign-in inside Instagram. Open this page in your browser to use it.");
});
