/** A claim approved or declined while the dashboard was away shows when the owner comes back. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, act } from '@testing-library/react';
import { blockFrom } from './helpers/tools.cjs';

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const AT = APP.indexOf('useEffect(() => {\n    const shown = venueProfile?.verification_status;');
const EFFECT = blockFrom(APP, AT);
const DEPS = APP.slice(AT).match(/\n {2}\}, \[([^\]]+)\]\);/)[1].split(', ');

// App.js's own effect, run on its own dependency list.
function Owner({ server, start = 'pending', docVisible = true, currentScreen = 'venueDashboard', reconnectTick = 0, loaded = true, out }) {
  const [venueProfile, setVenueProfile] = React.useState({ business_name: 'Hoppers', verification_status: start, verification_requested_at: 'then' });
  const [note, setVerificationRequestNote] = React.useState('Request received.');
  const venueProfileReadRef = React.useRef(1);
  Object.assign(out, { venueProfile, note, readRef: venueProfileReadRef });
  const scope = {
    venueProfile, setVenueProfile, setVerificationRequestNote, venueProfileReadRef, currentScreen, docVisible, reconnectTick,
    venueDashProfileLoaded: loaded, getVenueProfile: server.read, forgetUnverifiedReads: out.forget, retryVenueProfile: out.retry,
  };
  React.useEffect(() => new Function(...Object.keys(scope), EFFECT)(...Object.values(scope)), DEPS.map((d) => scope[d]));
  return null;
}
const settle = () => act(async () => {});
const setup = (status, props = {}) => {
  const server = { status, read: jest.fn(async () => ({ verification_status: server.status, verification_requested_at: null })) };
  const out = { forget: jest.fn(), retry: jest.fn() };
  const view = render(<Owner server={server} out={out} {...props} />);
  const show = async (next) => { view.rerender(<Owner server={server} out={out} {...props} {...next} />); await settle(); };
  return { server, out, show };
};

test.each([
  ['the app comes back to the front', { docVisible: false }],
  ['the owner comes back to the dashboard', { currentScreen: 'main' }],
])('an approval shows when %s, and the rest is read again', async (_, away) => {
  const { server, out, show } = setup('pending');
  await settle();
  await show(away);
  server.status = 'verified';
  expect(out.venueProfile.verification_status).toBe('pending');
  await show({});
  expect(out.venueProfile).toMatchObject({ business_name: 'Hoppers', verification_status: 'verified', verification_requested_at: null });
  expect(out.note).toBeNull();
  expect(out.forget).toHaveBeenCalledTimes(1);
  expect(out.retry).toHaveBeenCalledTimes(1);
});

test('a decline takes the request off, so the owner can ask again', async () => {
  const { server, out, show } = setup('pending');
  await show({ docVisible: false });
  server.status = 'unverified';
  await show({});
  expect(out.venueProfile.verification_status).toBe('unverified');
  expect(out.note).toBeNull();
  expect(out.forget).not.toHaveBeenCalled();
  expect(out.retry).toHaveBeenCalledTimes(1);
});

test('the same answer, or a read that fails, changes nothing', async () => {
  const { server, out, show } = setup('pending');
  await show({ docVisible: false });
  await show({});
  server.read.mockRejectedValueOnce(new Error('offline'));
  await show({ reconnectTick: 1 });
  expect(out.venueProfile.verification_status).toBe('pending');
  expect(out.note).toBe('Request received.');
  expect(out.retry).not.toHaveBeenCalled();
});

test('an answer older than a newer read of the profile is dropped', async () => {
  const { server, out, show } = setup('pending');
  await show({ docVisible: false });
  let land;
  server.read.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
  await show({});
  out.readRef.current += 1;
  await act(async () => { land({ verification_status: 'unverified' }); });
  expect(out.venueProfile.verification_status).toBe('pending');
});

test('a verified venue, or one whose first read is still out, asks for nothing', async () => {
  const verified = setup('verified', { start: 'verified' });
  const loading = setup('pending', { loaded: false });
  await verified.show({ reconnectTick: 1 });
  await loading.show({ reconnectTick: 1 });
  expect(verified.server.read).not.toHaveBeenCalled();
  expect(loading.server.read).not.toHaveBeenCalled();
});
