/**
 * The host of a plan started on the website has a link of their own. It carries the identity that can
 * change the plan, for their other phone and for a browser that forgets.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import GuestInvite from '../website/GuestInvite';
import { hostIdentityIn, hostLinkFor } from '../lib/guestLink';

// Built, never written out.
const TOKEN = 'd'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const HOST = uuid('3');
const OTHER = uuid('6');
const KEY = `flock_guest_${TOKEN}`;
const LINK = `https://flockcorp.com/w/${TOKEN}`;

const plan = (extra = {}) => ({
  flock: { name: 'Thursday run', when: null, status: 'planning', chosenVenue: null },
  host: 'Sam',
  unclaimed: true,
  going: 1,
  full: false,
  guestsFull: false,
  people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }],
  venues: [],
  budget: null,
  reconfirm: null,
  ...extra,
});
const me = (isHost = true, status = 'in') => ({ name: 'Sam', status, isHost, reconfirmed: false, reconfirm: null, budget: null });
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

const realLocation = window.location;
const realClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
let calls;
let replaced;

const openAt = (hash, { view = plan(), whoAmI = () => reply(200, me()) } = {}) => {
  window.location.hash = hash;
  calls = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    calls.push({ route, body: opts.body ? JSON.parse(opts.body) : null });
    if (route === '') return reply(200, view);
    return route === '/me' ? whoAmI() : reply(404, {});
  });
  return render(<GuestInvite />);
};
const band = () => screen.queryByRole('region', { name: 'Send this link to your group' });
const question = () => screen.queryByRole('group', { name: "This is Sam's own link. It changes the plan." });
const kept = () => JSON.parse(window.localStorage.getItem(KEY));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete window.location;
  window.location = { href: LINK, origin: 'https://flockcorp.com', pathname: `/w/${TOKEN}`, search: '', hash: '', assign: jest.fn() };
  replaced = jest.spyOn(window.history, 'replaceState').mockImplementation(() => { window.location.hash = ''; });
});

afterEach(() => {
  replaced.mockRestore();
  window.location = realLocation;
  if (realClipboard) Object.defineProperty(window.navigator, 'clipboard', realClipboard); else delete window.navigator.clipboard;
});

test('only an identity in full is one', () => {
  expect(hostIdentityIn(new URL(hostLinkFor(LINK, HOST)).hash)).toBe(HOST);
  for (const hash of ['', '#', '#host=', `#host=${HOST}x`, `#host=${HOST.slice(1)}`, '#gi-content', undefined]) {
    expect(hostIdentityIn(hash)).toBeNull();
  }
});

test('the host copies it from the band, and is told to keep it', async () => {
  const writeText = jest.fn(() => Promise.resolve());
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
  openAt('');
  fireEvent.click(await screen.findByRole('button', { name: 'Copy a link for my other phone' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${LINK}#host=${HOST}`));
  await within(band()).findByText('Copied. Keep this one for yourself: it changes the plan from any phone.');
  expect(question()).toBeNull();
});

test('a guest is offered no such link', async () => {
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
  openAt('', { whoAmI: () => reply(200, { ...me(false), name: 'Riley' }) });
  await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
  expect(screen.queryByRole('button', { name: 'Copy a link for my other phone' })).toBeNull();
});

test('opened somewhere else, it leaves the address bar and asks whose it is', async () => {
  openAt(`#host=${HOST}`);
  await waitFor(() => expect(question()).not.toBeNull());
  expect(replaced).toHaveBeenCalledWith(window.history.state, '', `/w/${TOKEN}`);
  expect(band()).toBeNull();
  // Nothing is kept and nobody is asked about before the answer.
  expect(window.localStorage.getItem(KEY)).toBeNull();
  expect(calls.map((c) => c.route)).toEqual(['']);

  fireEvent.click(within(question()).getByRole('button', { name: "I'm Sam" }));
  await waitFor(() => expect(band()).not.toBeNull());
  expect(calls.find((c) => c.route === '/me').body).toEqual({ guestToken: HOST });
  expect(kept()).toMatchObject({ guestToken: HOST, name: 'Sam', status: 'in', host: true });
  expect(question()).toBeNull();
  expect(screen.getByText('Answering as', { exact: false }).textContent).toMatch(/Answering as Sam\./);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Send this link to your group' })));
});

test("somebody else it was sent to says so, and answers as themselves", async () => {
  openAt(`#host=${HOST}`);
  await waitFor(() => expect(question()).not.toBeNull());
  fireEvent.click(within(question()).getByRole('button', { name: "I'm not" }));
  expect(question()).toBeNull();
  expect(screen.getByLabelText('Your first name')).toBeInTheDocument();
  expect(window.localStorage.getItem(KEY)).toBeNull();
  expect(calls.map((c) => c.route)).toEqual(['']);
});

test('the browser that has the plan already is asked nothing', async () => {
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
  openAt(`#host=${HOST}`);
  await waitFor(() => expect(band()).not.toBeNull());
  expect(question()).toBeNull();
});

test("the host takes the place of a guest's answer given in the same browser", async () => {
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'out' }));
  openAt(`#host=${HOST}`, { whoAmI: () => reply(200, calls[calls.length - 1].body.guestToken === HOST ? me() : { ...me(false, 'out'), name: 'Riley' }) });
  await waitFor(() => expect(question()).not.toBeNull());
  fireEvent.click(within(question()).getByRole('button', { name: "I'm Sam" }));
  await waitFor(() => expect(band()).not.toBeNull());
  expect(kept()).toMatchObject({ guestToken: HOST, name: 'Sam', status: 'in', host: true });
});

test('a link the plan no longer knows says so, and the page stays a guest\'s', async () => {
  openAt(`#host=${HOST}`, { whoAmI: () => reply(403, { error: 'RSVP first' }) });
  await waitFor(() => expect(question()).not.toBeNull());
  fireEvent.click(within(question()).getByRole('button', { name: "I'm Sam" }));
  await screen.findByText("That link for the host doesn't work anymore.");
  expect(question()).toBeNull();
  expect(band()).toBeNull();
  expect(window.localStorage.getItem(KEY)).toBeNull();
});

test('a reply that never came leaves the question up to try again', async () => {
  openAt(`#host=${HOST}`, { whoAmI: () => Promise.reject(new TypeError('Failed to fetch')) });
  await waitFor(() => expect(question()).not.toBeNull());
  fireEvent.click(within(question()).getByRole('button', { name: "I'm Sam" }));
  await within(question()).findByText('That did not go through. Check your connection and try again.');
  expect(question()).not.toBeNull();
});

test('pasted over the plan already open in the tab, it asks there', async () => {
  openAt('');
  await screen.findByRole('heading', { level: 1, name: 'Thursday run' });
  expect(question()).toBeNull();
  window.location.hash = `#host=${HOST}`;
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  expect(question()).not.toBeNull();
  expect(window.location.hash).toBe('');
});

test('a plan an account has kept asks nothing: it is changed in the app', async () => {
  openAt(`#host=${HOST}`, { view: plan({ unclaimed: false }) });
  await screen.findByRole('heading', { level: 1, name: 'Thursday run' });
  expect(question()).toBeNull();
  expect(replaced).toHaveBeenCalled();
});
