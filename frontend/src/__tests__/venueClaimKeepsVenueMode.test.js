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

test('an account with no venue goes back to the ordinary mode', async () => {
  expect(await open(async () => { throw new Error('none'); })).toEqual({ saved: 'user', mode: 'user' });
});
