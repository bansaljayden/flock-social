/**
 * The site's Set up your venue button opens the register half of the venue sign-in. Every
 * other way to that screen opens the sign-in half.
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
  userMessage: (err, fallback) => fallback,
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
}));

const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const open = (over = {}) => render(React.createElement(VenueLoginScreen, {
  onLoginSuccess: () => {}, onSwitchToUserLogin: () => {}, ...over,
}));

afterEach(cleanup);

test('asked for by the set-up link, the screen opens on Register your venue', () => {
  const screen = open({ startOnRegister: true });
  expect(screen.getByRole('heading', { name: 'Register your venue' })).toBeTruthy();
  expect(screen.getByLabelText('Your name')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
});

test('sign in is one tap away from there', () => {
  const screen = open({ startOnRegister: true });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(screen.getByRole('heading', { name: 'Venue portal' })).toBeTruthy();
});

test('without the link it opens on sign in', () => {
  const screen = open();
  expect(screen.getByRole('heading', { name: 'Venue portal' })).toBeTruthy();
  expect(screen.queryByLabelText('Your name')).toBeNull();
});

test('the site links the register half from both set-up buttons and sign in from the third', () => {
  const landing = read('website', 'LandingPage.js');
  expect(landing.match(/href="\/app\?venue=true&setup=1">\s*Set up your venue/g)).toHaveLength(2);
  expect(landing).toMatch(/Already set up\? <a href="\/app\?venue=true">Sign in<\/a>/);
});

test('the app reads the link once and forgets it at a sign-in or a switch to the ordinary screen', () => {
  const app = read('App.js');
  expect(app).toMatch(/const \[venueSetupAsked, setVenueSetupAsked\] = useState\(\(\) => \(\s*typeof window !== 'undefined' && new URLSearchParams\(window\.location\.search \|\| ''\)\.get\('setup'\) === '1'\s*\)\);/);
  expect(app).toMatch(/startOnRegister=\{venueSetupAsked\}/);
  expect(app).toMatch(/setAuthEmail\(''\);\s+setVenueSetupAsked\(false\);\s+setAuthUser\(user\);/);
  expect(app).toMatch(/setVenueLoginFlag\(false\); setVenueSetupAsked\(false\); setAuthScreen\('login'\);/);
});
