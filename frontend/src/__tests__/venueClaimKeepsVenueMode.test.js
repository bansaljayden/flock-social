/** An account that becomes an owner's by its first venue read stays in venue mode. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, act } from '@testing-library/react';
import { blockFrom } from './helpers/tools.cjs';

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const ROLE = blockFrom(APP, APP.indexOf('React.useEffect(() => {\n    if (!authUser) return;\n    const isPrivileged'));
const ROUTE = blockFrom(APP, APP.indexOf("React.useEffect(() => {\n    if (venueLoginFlag) {\n      setUserMode('venue');"));
const run = (body, scope) => new Function(...Object.keys(scope), body)(...Object.values(scope));

// App.js's own two effects, for somebody who signed in at /app?venue=true.
function App({ profile, saved, out }) {
  const [authUser, setAuthUser] = React.useState({ id: 9, role: 'user' });
  const [userMode, setUserMode] = React.useState('user');
  const [showModeSelection, setShowModeSelection] = React.useState(false);
  const rememberMode = (mode) => { saved.mode = mode; };
  out.mode = userMode;
  const scope = { authUser, userMode, setUserMode, showModeSelection, setShowModeSelection, rememberMode };
  React.useEffect(() => run(ROLE, scope), [showModeSelection, authUser, userMode]);
  React.useEffect(() => run(ROUTE, {
    ...scope,
    venueLoginFlag: true,
    venueRouteGenRef: { current: 0 },
    launchChoseScreenRef: { current: false },
    getVenueProfile: profile,
    patchSessionUser: (patch) => setAuthUser((prev) => ({ ...prev, ...patch })),
    setShowVenueOnboarding: () => {},
    setCurrentScreen: (screen) => { out.screen = screen; },
    venueReadSaysNone: () => true,
  }), []);
  return null;
}
const open = async (profile) => {
  const saved = {};
  const out = {};
  render(<App profile={profile} saved={saved} out={out} />);
  await act(async () => {});
  return { saved: saved.mode, ...out };
};

test('a claim taken up on the way in leaves the owner in venue mode, and remembered there', async () => {
  expect(await open(async () => ({ business_name: 'Test Lanes' }))).toEqual({ saved: 'venue', mode: 'venue', screen: 'venueDashboard' });
});

describe('an email confirmed over the open set-up', () => {
  const CONFIRMED = blockFrom(APP, APP.indexOf('useEffect(() => {\n    const confirmedNow ='));
  const go = async ({ before = { id: 9, email_verified: false }, after = { id: 9, email_verified: true }, open: showVenueOnboarding = true, profile = async () => ({ business_name: 'Test Lanes' }), leaves = false } = {}) => {
    const said = [];
    const say = (what) => (value) => said.push([what, value]);
    const unconfirmedIdRef = { current: null };
    const venueRouteGenRef = { current: 0 };
    const getVenueProfile = jest.fn(profile);
    for (const authUser of [before, after]) {
      run(CONFIRMED, {
        authUser: { role: 'user', ...authUser }, emailUnconfirmed: authUser.email_verified === false, unconfirmedIdRef, venueRouteGenRef,
        showVenueOnboarding, getVenueProfile, patchSessionUser: say('patch'), setUserMode: say('mode'),
        rememberMode: say('saved'), setShowVenueOnboarding: say('setup'), setCurrentScreen: say('screen'),
      });
    }
    if (leaves) venueRouteGenRef.current += 1;
    await act(async () => {});
    return { reads: getVenueProfile.mock.calls.length, said };
  };

  test('takes the linked venue up and opens the dashboard', async () => {
    expect(await go()).toEqual({ reads: 1, said: [['patch', { role: 'venue_owner' }], ['mode', 'venue'], ['saved', 'venue'], ['setup', false], ['screen', 'venueDashboard']] });
  });

  test('asks nothing with no set-up open, or no change in this account', async () => {
    for (const how of [{ open: false }, { before: { id: 8, email_verified: false } }, { before: { id: 9, email_verified: true } }, { after: { id: 9, email_verified: false } }]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await go(how)).toEqual({ reads: 0, said: [] });
    }
  });

  test('leaves the set-up open when there is still no venue, and a screen chosen meanwhile alone', async () => {
    expect(await go({ profile: async () => { throw new Error('none'); } })).toEqual({ reads: 1, said: [] });
    expect(await go({ leaves: true })).toEqual({ reads: 1, said: [['patch', { role: 'venue_owner' }]] });
  });
});

test('an account with no venue goes back to the ordinary mode', async () => {
  expect(await open(async () => { throw new Error('none'); })).toEqual({ saved: 'user', mode: 'user' });
});
