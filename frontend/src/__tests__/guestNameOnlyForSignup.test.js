/** Only the Join button hands a guest's name to the sign-up form; signing in leaves none in the tab. */
const React = require('react');
const { render, screen, fireEvent, act, waitFor } = require('@testing-library/react');

const TOKEN = 'AbCdEfGhJkLmNpQrStUvWxYz';
const GUEST = '3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f';
const PLAN = {
  flock: { name: 'Friday Night Out', when: null, status: 'planning', chosenVenue: null },
  host: 'Maya',
  going: 2,
  people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }, { name: 'Sam', rsvp: 'in', kind: 'guest' }],
  venues: [],
};
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const handedName = () => JSON.parse(window.sessionStorage.getItem('flock_join_name') || 'null');

async function mount() {
  const GuestInvite = require('../website/GuestInvite').default;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: GUEST, name: 'Sam', status: 'in' }));
  window.history.pushState({}, '', `/i/${TOKEN}`);
  global.fetch = jest.fn((url) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    if (route === '/me') return reply(200, { name: 'Sam', status: 'in', reconfirmed: false, reconfirm: null, budget: null });
    if (route === '') return reply(200, PLAN);
    return reply(404, {});
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
}

afterEach(() => { window.history.pushState({}, '', '/'); });

test('Join hands their name to the sign-up form in this tab', async () => {
  await mount();
  fireEvent.click(screen.getByRole('button', { name: /join "friday night out"/i }));
  expect(handedName()).toEqual({ token: TOKEN, guestToken: GUEST, name: 'Sam' });
});

test('Sign in and join hands no name on, and takes back one left from before', async () => {
  await mount();
  window.sessionStorage.setItem('flock_join_name', JSON.stringify({ token: TOKEN, guestToken: GUEST, name: 'Sam' }));
  fireEvent.click(screen.getByRole('button', { name: /sign in and join/i }));
  expect(handedName()).toBeNull();
  const kept = JSON.parse(window.localStorage.getItem('flock_pending_invite'));
  expect(kept.token).toBe(TOKEN);
  // Marked as this tab's, so a session revoked elsewhere does not take it (services/api.js).
  expect(window.sessionStorage.getItem('flock_pending_invite')).toBe(String(kept.at));
});

test('a Join tapped while the answer is on its way waits for it and carries its name and identity', async () => {
  const GuestInvite = require('../website/GuestInvite').default;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.pushState({}, '', `/i/${TOKEN}`);
  let land = null;
  global.fetch = jest.fn((url) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    if (route === '/rsvp') return new Promise((resolve) => { land = () => resolve({ ok: true, status: 200, json: () => Promise.resolve({ guestToken: GUEST }) }); });
    if (route === '/me') return reply(200, { name: 'Robin', status: 'in', reconfirmed: false, reconfirm: null, budget: null });
    if (route === '') return reply(200, PLAN);
    return reply(404, {});
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Robin' } });
  fireEvent.click(screen.getByRole('button', { name: /i'm in/i }));
  expect(land).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /join "friday night out"/i }));
  expect(window.localStorage.getItem('flock_pending_invite')).toBeNull();
  await act(async () => { land(); });
  await waitFor(() => expect(handedName()).toEqual({ token: TOKEN, guestToken: GUEST, name: 'Robin' }));
  expect(JSON.parse(window.localStorage.getItem('flock_pending_invite')).guestToken).toBe(GUEST);
});

const firstVisit = () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.pushState({}, '', `/i/${TOKEN}`);
};
const keptInvite = () => JSON.parse(window.localStorage.getItem('flock_pending_invite') || 'null');
const route = (url) => String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');

test('a second answer while the first is on its way leaves a waiting Join waiting', async () => {
  const GuestInvite = require('../website/GuestInvite').default;
  firstVisit();
  let land = null;
  const answers = [];
  global.fetch = jest.fn((url, init) => {
    if (route(url) === '/rsvp') {
      answers.push(JSON.parse(init.body).status);
      return new Promise((resolve) => { land = () => resolve({ ok: true, status: 200, json: () => Promise.resolve({ guestToken: GUEST }) }); });
    }
    if (route(url) === '/me') return reply(200, { name: 'Robin', status: 'in', reconfirmed: false, reconfirm: null, budget: null });
    if (route(url) === '') return reply(200, PLAN);
    return reply(404, {});
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Robin' } });
  fireEvent.click(screen.getByRole('button', { name: /i'm in/i }));
  fireEvent.click(screen.getByRole('button', { name: /join "friday night out"/i }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /can't make it/i })); });
  expect(answers).toEqual(['in']);
  expect(keptInvite()).toBeNull();
  await act(async () => { land(); });
  await waitFor(() => expect(keptInvite()).not.toBeNull());
  expect(keptInvite().guestToken).toBe(GUEST);
});

test('a Join waiting on an answer the server refuses hands on no identity', async () => {
  const GuestInvite = require('../website/GuestInvite').default;
  firstVisit();
  window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: GUEST, name: 'Sam', status: 'in' }));
  let land = null;
  global.fetch = jest.fn((url) => {
    if (route(url) === '/rsvp') return new Promise((resolve) => { land = () => resolve({ ok: false, status: 403, json: () => Promise.resolve({ error: 'That answer was taken off this plan.' }) }); });
    if (route(url) === '/me') return reply(200, { name: 'Sam', status: 'in', reconfirmed: false, reconfirm: null, budget: null });
    if (route(url) === '') return reply(200, PLAN);
    return reply(404, {});
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.click(screen.getByRole('button', { name: /can't make it/i }));
  expect(land).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /join "friday night out"/i }));
  await act(async () => { land(); });
  await waitFor(() => expect(keptInvite()).not.toBeNull());
  expect(keptInvite().guestToken).toBeNull();
});

test('a Join waiting on an answer whose reply was lost carries the identity it went out with', async () => {
  const GuestInvite = require('../website/GuestInvite').default;
  firstVisit();
  const before = Object.getOwnPropertyDescriptor(window, 'crypto');
  Object.defineProperty(window, 'crypto', { configurable: true, value: { randomUUID: () => '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' } });
  let land = null;
  let sentAs = null;
  global.fetch = jest.fn((url, init) => {
    if (route(url) === '/rsvp') {
      sentAs = JSON.parse(init.body).guestToken;
      return new Promise((resolve, reject) => { land = () => reject(new TypeError('Failed to fetch')); });
    }
    if (route(url) === '') return reply(200, PLAN);
    return reply(404, {});
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Robin' } });
  fireEvent.click(screen.getByRole('button', { name: /i'm in/i }));
  fireEvent.click(screen.getByRole('button', { name: /join "friday night out"/i }));
  await act(async () => { land(); });
  await waitFor(() => expect(keptInvite()).not.toBeNull());
  expect(sentAs).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  expect(keptInvite().guestToken).toBe(sentAs.toLowerCase());
  if (before) Object.defineProperty(window, 'crypto', before);
  else delete window.crypto;
});
