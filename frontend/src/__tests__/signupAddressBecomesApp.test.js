/** A session that began on /signup kept /signup in the address bar, so a reload or a copied link went back to sign-up. */

const fs = require('fs');
const path = require('path');
const { leaveSignupAddress } = require('../lib/appAddress');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

const at = (address) => window.history.replaceState({ kept: 1 }, '', address);
const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

afterEach(() => {
  delete window.Capacitor;
  window.history.replaceState({}, '', '/');
});

test('the sign-up address becomes the app path, and its query and hash stay', () => {
  at('/signup');
  leaveSignupAddress();
  expect(address()).toBe('/app');
  expect(window.history.state).toEqual({ kept: 1 });

  at('/signup?venue=true#top');
  leaveSignupAddress();
  expect(address()).toBe('/app?venue=true#top');

  at('/Signup/');
  leaveSignupAddress();
  expect(address()).toBe('/app');
});

test('it adds no history entry, so Back does not return to sign-up', () => {
  at('/signup');
  const before = window.history.length;
  leaveSignupAddress();
  expect(window.history.length).toBe(before);
});

test('every other address is left alone', () => {
  for (const where of ['/app', '/app?flock=12', '/', '/checkin/abc', '/signup/more', '/f/3']) {
    at(where);
    leaveSignupAddress();
    expect(address()).toBe(where);
  }
});

test('a window with no history, or none at all, is not an error', () => {
  expect(() => leaveSignupAddress(undefined)).not.toThrow();
  expect(() => leaveSignupAddress({ location: { pathname: '/signup' } })).not.toThrow();
});

test('every session start does it, which is where the confirm screen moves on', () => {
  const i = APP.indexOf('  const beginSession = useCallback((user) => {');
  const begin = APP.slice(i, APP.indexOf('}, []);', i));
  expect(begin.indexOf('setAuthUser(user);')).toBeGreaterThan(-1);
  expect(begin.indexOf('leaveSignupAddress();')).toBeGreaterThan(begin.indexOf('setAuthUser(user);'));
  expect(APP).toContain('onSignupSuccess={beginSession}');
  expect(APP).toContain('onLoginSuccess={beginSession}');
});
