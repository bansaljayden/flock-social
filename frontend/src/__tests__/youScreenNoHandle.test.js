/** The You screen printed "@" and the local part of the account's email under the name. */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen } = require('@testing-library/react');
const { profileParams, profileProps: props } = require('./helpers/tools.cjs');

// Plain functions: the suite resets jest.fn implementations before each test.
jest.mock('../services/api', () => require('./helpers/tools.cjs').profileApi);
jest.mock('../services/firebase', () => ({
  getNotificationStatus: () => 'granted',
  requestNotificationPermission: () => Promise.resolve(),
}));
jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => () => {},
  GoogleOAuthProvider: ({ children }) => children,
}));
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: () => Promise.resolve({}) },
}));

const ProfileSettings = require('../screens/ProfileSettings').default;

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

test('a Hide My Email account shows its name and no relay mailbox name', () => {
  const { container } = render(React.createElement(ProfileSettings, props({
    authUser: { id: 42, name: 'Sam Rivera', email: 'h7h8vgjm2n@privaterelay.appleid.com' },
    profileName: 'Sam Rivera',
    profileHandle: 'h7h8vgjm2n',
  })));
  expect(screen.getByRole('heading', { name: 'Sam Rivera' })).toBeTruthy();
  expect(container.textContent).not.toMatch(/@h7h8vgjm2n/);
  expect(container.textContent).not.toMatch(/h7h8vgjm2n/);
});

test('an ordinary email is not printed as a handle either', () => {
  const { container } = render(React.createElement(ProfileSettings, props({
    authUser: { id: 42, name: 'Sam Rivera', email: 'sam.rivera@example.com' },
    profileName: 'Sam Rivera',
    profileHandle: 'sam.rivera',
  })));
  expect(container.textContent).not.toMatch(/@sam\.rivera|sam\.rivera/);
});

test('the screen takes no handle and App.js derives none', () => {
  expect(profileParams()).not.toContain('profileHandle');
  expect(APP_SRC).not.toMatch(/profileHandle/);
  expect(APP_SRC).not.toMatch(/authUser\?\.email\?\.split\('@'\)\[0\]/);
});
