/** A venue's own link: /claim#<token>, and the sign-up it makes. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fs = require('fs');
const path = require('path');

const ClaimVenuePage = require('../components/auth/ClaimVenuePage').default;
const { scrubUrlTokens } = require('../lib/scrubUrlTokens');
const api = require('../services/api');
const { APP_ROUTES, OPENINGS } = require('../../scripts/build-cloudflare.js');

const read = (...at) => fs.readFileSync(path.join(__dirname, '..', '..', ...at), 'utf8').replace(/\r\n/g, '\n');
const TOKEN = 'venue'.repeat(5).slice(0, 22);
const OTHER = 'other'.repeat(5).slice(0, 22);
const LANES = { state: 'open', name: 'Test Lanes', town: 'Allentown, PA', email: 'hello@testlanes.com' };

const realLocation = window.location;
let assigned;
let calls;
let answers;

const json = (status, body) => ({
  ok: status < 400, status, headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

// A signed token's shape, which is all this browser reads of one.
const session = (userId) => `x.${btoa(JSON.stringify({ userId, exp: 4102444800 }))}.x`;

const openAt = (hash) => {
  assigned = [];
  delete window.location;
  window.location = { hash, search: '', pathname: '/claim', href: `https://www.flockcorp.com/claim${hash}`, origin: 'https://www.flockcorp.com', assign: (to) => assigned.push(to), replace: () => {} };
};

beforeEach(() => {
  // This tab is nobody's, as on a fresh load.
  api.clearLocalSession();
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  answers = {
    invite: () => json(200, LANES),
    signup: () => json(201, { token: session(9), refreshToken: 'r', user: { id: 9, role: 'venue_owner', email: LANES.email }, emailVerificationRequired: false }),
    login: () => json(200, { token: session(9), refreshToken: 'r', user: { id: 9, role: 'user', email: LANES.email } }),
    accept: () => json(200, { verified: true, opened: true }),
    me: () => json(401, { error: 'No' }),
  };
  global.fetch = jest.fn(async (url, options = {}) => {
    const at = String(url).replace(/^https?:\/\/[^/]+/, '');
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push([at, body]);
    if (at === '/api/auth/venue-invite') return answers.invite(body);
    if (at === '/api/auth/signup') return answers.signup(body);
    if (at === '/api/auth/login') return answers.login(body);
    if (at === '/api/auth/me') return answers.me();
    if (at === '/api/auth/accept-venue-invite') return answers.accept(body);
    if (at === '/api/auth/reset-password/check') return answers.check();
    if (at === '/api/venue-profile' && answers.profile) return answers.profile();
    return json(200, {});
  });
});

afterEach(() => { window.location = realLocation; jest.restoreAllMocks(); });

const field = (label) => screen.getByLabelText(label);
const fill = ({ name = 'Lou', year = '1980', password = 'Password1' } = {}) => {
  if (name) fireEvent.change(field('Your name'), { target: { value: name } });
  if (year) fireEvent.change(field('Year of birth'), { target: { value: year } });
  if (password) fireEvent.change(field('Choose a password'), { target: { value: password } });
};
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Claim our page' }));
const sentTo = (path) => calls.filter(([at]) => at === path).map(([, body]) => body);
const signups = () => sentTo('/api/auth/signup');
const accepts = () => sentTo('/api/auth/accept-venue-invite');
const kept = () => (localStorage.getItem('flock_venue_claim') || '').split(' ')[1];

test('it says whose link it is, and asks for a person and a password and nothing about the venue', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  expect(await screen.findByText('Test Lanes, Allentown, PA')).toBeInTheDocument();
  expect(calls).toEqual([['/api/auth/venue-invite', { token: TOKEN }]]);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Your venue on Flock');
  expect([...document.querySelectorAll('input')].map((el) => [el.id, el.readOnly])).toEqual([
    ['claim-email', true], ['claim-name', false], ['claim-year', false], ['claim-password', false],
  ]);
  expect(field('Email')).toHaveValue('hello@testlanes.com');
  // The token stays in the address, so a reload is still this page.
  expect(window.location.hash).toBe(`#${TOKEN}`);
});

test('it shows the nights the account starts with, four at most, and no list without any', async () => {
  const soon = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const weekday = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-US', { weekday: 'long' }); };
  const trivia = { title: 'Trivia night', event_date: soon(3), event_time: '7 PM', starts_at: '19:00', repeats_weekly: true };
  const eve = { title: "New Year's Eve party", event_date: soon(4), event_time: '9 PM', starts_at: '21:00' };
  const tonight = { ...trivia, title: 'Open mic', event_date: soon(0) };
  answers.invite = () => json(200, { ...LANES, nights: [tonight, trivia, eve] });
  openAt(`#${TOKEN}`);
  const { unmount } = render(<ClaimVenuePage />);
  const list = await screen.findByRole('region', { name: 'Already on your Flock page' });
  const rows = () => [...document.querySelectorAll('section[aria-labelledby="claim-nights"] li')].map((li) => li.textContent);
  expect(list).toBeInTheDocument();
  expect(rows()).toEqual([`Open micEvery ${weekday(0)} · 7 PM`, `Trivia nightEvery ${weekday(3)} · 7 PM`, `New Year's Eve party${weekday(4)} · 9 PM`]);
  unmount();

  answers.invite = () => json(200, { ...LANES, nights: ['18:00', '19:00', '20:00', '21:00', '22:00', '23:00'].map((at) => ({ ...trivia, starts_at: at })) });
  const many = render(<ClaimVenuePage />);
  await screen.findByRole('region', { name: 'Already on your Flock page' });
  expect([rows().length, rows()[4]]).toEqual([5, 'and 2 more']);
  many.unmount();

  answers.invite = () => json(200, LANES);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  expect(document.querySelector('#claim-nights')).toBeNull();
});

test('it says what a free account does, starting with the nights when there are some', async () => {
  const free = () => [...document.querySelectorAll('section[aria-labelledby="claim-free"] li')].map((li) => li.textContent);
  openAt(`#${TOKEN}`);
  const { unmount } = render(<ClaimVenuePage />);
  expect(await screen.findByRole('region', { name: 'Free with your account' })).toBeInTheDocument();
  expect(free()).toEqual([
    'Post your events', 'See the groups with you in their vote', 'Put a deal on your page', 'Answer your reviews',
    'Get a QR code customers plan a visit from',
  ]);
  unmount();
  answers.invite = () => json(200, { ...LANES, nights: [{ title: 'Trivia night', event_date: '2027-01-05', event_time: '7 PM', starts_at: '19:00', repeats_weekly: true }] });
  render(<ClaimVenuePage />);
  await screen.findByRole('region', { name: 'Free with your account' });
  expect(free()[0]).toBe('Change your nights, or take them off');
});

test('one button makes the account and opens the dashboard', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  fill();
  send();
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
  expect(signups()).toEqual([{
    name: 'Lou', email: 'hello@testlanes.com', password: 'Password1', date_of_birth: '1980-12-31', venue: true, venue_invite: TOKEN,
  }]);
  expect(localStorage.getItem('flockToken')).toBe(session(9));
});

test('back from the app it goes on to it again, and does not stay on the button it left', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  fill();
  send();
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
  expect(screen.getByRole('button', { name: 'Setting up…' })).toBeDisabled();

  answers.invite = () => json(200, { ...LANES, state: 'account' });
  answers.me = () => json(200, { user: { id: 9, email: LANES.email, role: 'venue_owner' } });
  const shown = new Event('pageshow');
  Object.defineProperty(shown, 'persisted', { value: true });
  act(() => { window.dispatchEvent(shown); });
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true', '/app?venue=true']));
  expect(accepts()).toEqual([{ token: TOKEN }]);
});

test('each thing missing is named and sends nothing', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  const steps = [
    [{ name: '', year: '', password: '' }, 'Add your name.'],
    [{ name: 'Lou', year: '', password: '' }, 'Add the year you were born.'],
    [{ name: '', year: '80', password: '' }, 'Write the year in full, like 1984.'],
    [{ name: '', year: '2999', password: '' }, 'That year does not look right. Check it and try again.'],
    [{ name: '', year: '1980', password: '' }, 'Choose a password.'],
    [{ name: '', year: '', password: 'password' }, 'Your password is missing a requirement listed below it.'],
  ];
  const about = [];
  for (const [words, said] of steps) {
    fill(words);
    send();
    expect(screen.getByRole('alert')).toHaveTextContent(said);
    // Beside its field, which has the focus, so a phone stays where the thing to fix is.
    const at = document.activeElement;
    about.push(at.id);
    expect([said, screen.getByRole('alert').closest('.auth-field-row').contains(at)]).toEqual([said, true]);
    expect([at.getAttribute('aria-invalid'), at.getAttribute('aria-describedby').split(' ')[0]]).toEqual(['true', screen.getByRole('alert').id]);
  }
  expect(about).toEqual(['claim-name', 'claim-year', 'claim-year', 'claim-year', 'claim-password', 'claim-password']);
  fill({ name: '', year: '', password: 'Password1' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(signups()).toEqual([]);
});

test('somebody else signed in on this browser is replaced, and nothing they kept is left behind', async () => {
  localStorage.setItem('flockToken', session(4));
  localStorage.setItem('flockRefreshToken', 'theirs');
  localStorage.setItem('flock_plan_draft', 'theirs');
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  expect(localStorage.getItem('flockToken')).toBe(session(4));
  fill();
  send();
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
  expect(localStorage.getItem('flockToken')).toBe(session(9));
  expect(localStorage.getItem('flock_plan_draft')).toBeNull();
});

test('an account whose listing was not made goes on to the set-up, with its search filled in', async () => {
  answers.signup = () => json(201, { token: session(9), user: { id: 9, role: 'user', email: LANES.email }, emailVerificationRequired: true });
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  fill();
  send();
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true&find=Test%20Lanes%20Allentown']));
  expect(localStorage.getItem('flock_venue_intent')).toBe('1');
  expect(kept()).toBe(TOKEN);
});

test('another address signs up on the same page, and the venue follows it', async () => {
  localStorage.setItem('flockToken', session(4));
  localStorage.setItem('flock_plan_draft', 'theirs');
  answers.signup = () => json(201, { token: session(9), refreshToken: 'r', user: { id: 9, role: 'user', email: 'lou@example.com' }, emailVerificationRequired: true });
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Use another one' }));
  const mail = await screen.findByLabelText('Email');
  expect([mail.value, mail.readOnly]).toEqual(['', false]);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Your venue on Flock');
  expect(screen.getByText('Test Lanes, Allentown, PA')).toBeInTheDocument();
  // And back, to the address the link was mailed to.
  fireEvent.click(screen.getByRole('button', { name: 'Use hello@testlanes.com' }));
  expect(field('Email')).toHaveValue('hello@testlanes.com');
  fireEvent.click(screen.getByRole('button', { name: 'Use another one' }));

  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'lou@example.com' } });
  fireEvent.change(field('Your name'), { target: { value: 'Lou' } });
  fireEvent.change(field('Year of birth'), { target: { value: '1980' } });
  fireEvent.change(document.getElementById('venue-password'), { target: { value: 'Password1' } });
  fireEvent.click(document.querySelector('button[form="venue-form"]'));
  expect(await screen.findByRole('heading', { name: 'Confirm your email' })).toBeInTheDocument();
  expect(signups()).toEqual([expect.objectContaining({ email: 'lou@example.com', venue: true })]);
  expect(signups()[0].venue_invite).toBeUndefined();
  // Whoever was signed in here before took their things with them, and the link is still kept.
  expect([localStorage.getItem('flockToken'), localStorage.getItem('flock_plan_draft'), kept()]).toEqual([session(9), null, TOKEN]);

  // Not confirmed yet, so the set-up asks for the venue and the link waits.
  answers.accept = () => json(403, { error: 'Confirm your email address first.', emailVerificationRequired: true });
  fireEvent.click(screen.getByRole('button', { name: /confirm later/ }));
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true&find=Test%20Lanes%20Allentown']));
  expect([accepts(), kept(), localStorage.getItem('flock_venue_intent')]).toEqual([[{ token: TOKEN }], TOKEN, '1']);
});

describe('an address that has an account already', () => {
  beforeEach(() => { answers.invite = () => json(200, { ...LANES, state: 'account' }); });

  test('signs in on the same page and has the venue', async () => {
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    expect(await screen.findByText('hello@testlanes.com already has a Flock account.')).toBeInTheDocument();
    expect(field('Email')).toHaveValue('hello@testlanes.com');
    expect(kept()).toBe(TOKEN);
    fireEvent.change(document.getElementById('venue-password'), { target: { value: 'Password1' } });
    fireEvent.click(document.querySelector('button[form="venue-form"]'));
    await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
    expect(sentTo('/api/auth/login')).toEqual([expect.objectContaining({ email: 'hello@testlanes.com', password: 'Password1' })]);
    expect([accepts(), kept()]).toEqual([[{ token: TOKEN }], undefined]);
  });

  test.each([['google', 'Google'], ['apple', 'Apple']])('hears that it signs in with %s', async (signInWith, name) => {
    answers.invite = () => json(200, { ...LANES, state: 'account', signInWith });
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    expect(await screen.findByText(`hello@testlanes.com already has a Flock account that signs in with ${name}.`)).toBeInTheDocument();
  });

  test('and is signed in here goes straight on', async () => {
    localStorage.setItem('flockToken', session(9));
    answers.me = () => json(200, { user: { id: 9, email: 'Hello@TestLanes.com', role: 'user' } });
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
    expect(document.querySelector('input')).toBeNull();
    expect(accepts()).toEqual([{ token: TOKEN }]);
  });

  test.each([
    ['testlanes@gmail.com', 'test.lanes+flock@googlemail.com', true],
    ['test.lanes@gmail.com', 'testlanes@gmail.com', true],
    ['test.lanes@example.com', 'testlanes@example.com', false],
    ['info+venue@testlanes.com', 'info@testlanes.com', false],
  ])('an account at %s is the one a link for %s was made for: %s', async (account, mailed, same) => {
    localStorage.setItem('flockToken', session(9));
    answers.invite = () => json(200, { ...LANES, email: mailed, state: 'account' });
    answers.me = () => json(200, { user: { id: 9, email: account, role: 'user' } });
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    if (same) await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
    else expect(await screen.findByText(`${mailed} already has a Flock account.`)).toBeInTheDocument();
    expect(accepts()).toEqual(same ? [{ token: TOKEN }] : []);
  });

  test('is asked to sign in when somebody else is signed in here', async () => {
    localStorage.setItem('flockToken', session(9));
    answers.me = () => json(200, { user: { id: 9, email: 'somebody@example.com', role: 'user' } });
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    expect(await screen.findByText('hello@testlanes.com already has a Flock account.')).toBeInTheDocument();
    expect([assigned, accepts()]).toEqual([[], []]);
  });

  test('and a venue already is told so, and can use another email', async () => {
    localStorage.setItem('flockToken', session(9));
    answers.me = () => json(200, { user: { id: 9, email: LANES.email, role: 'venue_owner' } });
    answers.accept = () => json(200, { verified: false, opened: false });
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
    expect(await screen.findByText('This account already has a venue on Flock, so Test Lanes needs one of its own.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use another email' }));
    expect(await screen.findByLabelText('Email')).toHaveValue('');
    // Their address has an account, so there is no form of its own to go back to.
    expect(screen.queryByRole('button', { name: /^Use hello/ })).toBeNull();
    expect(kept()).toBe(TOKEN);
  });
});

test('a venue another account holds says so, and its own account goes straight to it', async () => {
  answers.invite = () => json(200, { ...LANES, state: 'taken' });
  openAt(`#${TOKEN}`);
  const { unmount } = render(<ClaimVenuePage />);
  const said = /^Test Lanes is already on Flock under another account\. If it is yours, email social@flockcorp\.com/;
  const line = async () => { await screen.findByRole('button', { name: 'Sign in' }); return screen.getByRole('status'); };
  expect(await line()).toHaveTextContent(said);
  expect(kept()).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect([assigned, accepts()]).toEqual([['/app?venue=true'], []]);
  unmount();

  localStorage.setItem('flockToken', session(9));
  answers.accept = () => json(409, { error: 'That business is already on Flock under another account.' });
  openAt(`#${TOKEN}`);
  const second = render(<ClaimVenuePage />);
  expect(await line()).toHaveTextContent(said);
  expect([assigned, kept()]).toEqual([[], undefined]);
  second.unmount();

  answers.accept = () => json(200, { verified: true, opened: true });
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
});

test('signed in to another account, Sign in on a venue already held asks for the account that has it', async () => {
  localStorage.setItem('flockToken', session(8));
  answers.invite = () => json(200, { ...LANES, state: 'taken' });
  answers.accept = () => json(409, { error: 'Taken' });
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  expect(await screen.findByLabelText('Email')).toHaveValue('');
  expect(document.getElementById('venue-name')).toBeNull();
  expect(screen.queryByText(/already has a Flock account/)).toBeNull();
  expect(assigned).toEqual([]);

  answers.accept = () => json(200, { verified: true, opened: true });
  fireEvent.change(document.getElementById('venue-email'), { target: { value: 'owner@testlanes.com' } });
  fireEvent.change(document.getElementById('venue-password'), { target: { value: 'Password1' } });
  fireEvent.submit(document.getElementById('venue-form'));
  await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
  expect(localStorage.getItem('flockToken')).toBe(session(9));
});

describe('an open link, with somebody signed in', () => {
  const PLACE = 'ChIJlanes0001';
  const arrive = (profile) => {
    localStorage.setItem('flockToken', session(9));
    localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
    answers.invite = () => json(200, { ...LANES, placeId: PLACE });
    answers.profile = profile;
    openAt(`#${TOKEN}`);
    render(<ClaimVenuePage />);
  };

  test('goes to the dashboard when their account has this venue waiting', async () => {
    arrive(() => json(200, { google_place_id: PLACE, business_name: 'Test Lanes', verified: false }));
    await waitFor(() => expect(assigned).toEqual(['/app?venue=true']));
    expect([document.querySelector('input'), accepts()]).toEqual([null, []]);
  });

  test.each([
    ['has no venue', () => json(404, { error: 'No venue profile found' })],
    ['has another venue', () => json(200, { google_place_id: 'ChIJelsewhere01' })],
    ['has a venue with no place', () => json(200, { google_place_id: null })],
    ['could not be read', () => json(403, { error: 'No' })],
  ])('shows the form when their account %s, and takes nothing up', async (_, profile) => {
    arrive(profile);
    expect(await screen.findByLabelText('Your name')).toBeInTheDocument();
    expect([assigned, accepts()]).toEqual([[], []]);
  });
});

test('a link that is over, and one with its token cut off, lead to the set-up', async () => {
  answers.invite = () => json(410, { error: 'That link has expired or part of it is missing.' });
  for (const hash of [`#${TOKEN}`, '#aB3dE5fG7', '']) {
    openAt(hash);
    const page = render(<ClaimVenuePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up your venue' }));
    expect([hash, assigned]).toEqual([hash, ['/app?venue=true&setup=1']]);
    page.unmount();
  }
  expect(calls).toHaveLength(1);
});

test('with no answer from Flock it says so, and Try again asks again', async () => {
  answers.invite = () => { throw new TypeError('Failed to fetch'); };
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  const again = await screen.findByRole('button', { name: 'Try again' });
  answers.invite = () => json(200, LANES);
  fireEvent.click(again);
  expect(await screen.findByText('Test Lanes, Allentown, PA')).toBeInTheDocument();
});

test('a sign-up whose answer was lost ends on the sign-in, not on the same form', async () => {
  answers.signup = () => {
    answers.invite = () => json(200, { ...LANES, state: 'account' });
    throw new TypeError('Failed to fetch');
  };
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  fill();
  send();
  expect(await screen.findByText('hello@testlanes.com already has a Flock account.')).toBeInTheDocument();
  expect(assigned).toEqual([]);
});

test('a second link opened in the same tab is the one the page is about', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  await screen.findByText('Test Lanes, Allentown, PA');
  answers.invite = () => json(200, { ...LANES, name: 'Other Lanes' });
  window.location.hash = `#${OTHER}`;
  act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  expect(await screen.findByText('Other Lanes, Allentown, PA')).toBeInTheDocument();
  expect(calls[1]).toEqual(['/api/auth/venue-invite', { token: OTHER }]);
});

test('the token is found in whatever a mail program made of the link', async () => {
  for (const hash of [`#${TOKEN}.`, `#%20${TOKEN}%29`, `#/${TOKEN}?utm=x`]) {
    calls = [];
    openAt(hash);
    const page = render(<ClaimVenuePage />);
    await screen.findByText('Test Lanes, Allentown, PA');
    expect([hash, calls[0][1]]).toEqual([hash, { token: TOKEN }]);
    page.unmount();
  }
});

describe('a link kept from the page', () => {
  const profileReads = () => calls.filter(([at]) => at === '/api/venue-profile').length;

  test('is taken up when the owner reaches the app another way, once', async () => {
    localStorage.setItem('flockToken', session(9));
    localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
    await api.getVenueProfile();
    expect([accepts(), profileReads(), kept()]).toEqual([[{ token: TOKEN }], 1, undefined]);
    await api.getVenueProfile();
    expect(accepts()).toHaveLength(1);
  });

  test.each([[403, true], [500, true], [409, false], [410, false]])('stays after a %s: %s', async (status, stays) => {
    localStorage.setItem('flockToken', session(9));
    localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
    answers.accept = () => json(status, { error: 'No' });
    await api.getVenueProfile();
    expect([profileReads(), kept() === TOKEN]).toEqual([1, stays]);
  });

  test.each([
    ['another account holds the place', () => json(409, { error: 'That business is already on Flock under another account.' }), 'That business is already on Flock under another account.'],
    ['the account runs another venue', () => json(200, { verified: false, opened: false }), 'This account already has a venue on Flock, so the one in that link needs an account of its own.'],
  ])('says so when %s', async (_, answer, words) => {
    const said = jest.fn();
    const stop = api.onVenueClaimRefused(said);
    localStorage.setItem('flockToken', session(9));
    localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
    answers.accept = answer;
    await api.getVenueProfile();
    await api.getVenueProfile();
    expect(said.mock.calls).toEqual([[words]]);
    stop();
  });

  test('says nothing when it is taken up, or could not be tried', async () => {
    const said = jest.fn();
    const stop = api.onVenueClaimRefused(said);
    localStorage.setItem('flockToken', session(9));
    for (const answer of [() => json(200, { verified: true, opened: true }), () => json(500, { error: 'No' })]) {
      localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
      answers.accept = answer;
      await api.getVenueProfile();
    }
    expect(said).not.toHaveBeenCalled();
    stop();
  });

  test('the app shows it until the next tap', () => {
    expect(read('src', 'App.js')).toContain("useEffect(() => onVenueClaimRefused((message) => showToast(message, 'error')), [showToast]);");
  });

  test('is over after a day', async () => {
    localStorage.setItem('flockToken', session(9));
    localStorage.setItem('flock_venue_claim', `${Date.now() - 25 * 60 * 60 * 1000} ${TOKEN}`);
    await api.getVenueProfile();
    expect(accepts()).toEqual([]);
  });

  describe('while it waits on a confirmed email', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const waits = () => json(403, { error: 'Confirm your email first.', emailVerificationRequired: true });
    const later = (days) => jest.spyOn(Date, 'now').mockReturnValue(new Date().getTime() + days * DAY);

    test('lasts past the day, and is over after thirty', async () => {
      localStorage.setItem('flockToken', session(9));
      localStorage.setItem('flock_venue_claim', `${Date.now()} ${TOKEN}`);
      answers.accept = waits;
      await api.getVenueProfile();
      expect(kept()).toBe(TOKEN);
      later(5);
      answers.accept = () => json(200, { verified: false, opened: true });
      await api.getVenueProfile();
      expect([accepts().length, kept()]).toEqual([2, undefined]);

      Date.now.mockRestore();
      localStorage.setItem('flock_venue_claim', `${Date.now() - 31 * DAY} ${TOKEN} waiting`);
      await api.getVenueProfile();
      expect(accepts()).toHaveLength(2);
    });

    test('a sign-up at another address names the link and keeps it past the day, and the email asked for again does not', async () => {
      answers.signup = () => json(201, { token: session(9), refreshToken: 'r', user: { id: 9, role: 'user', email: 'lou@example.com' }, emailVerificationRequired: true, verificationSent: true });
      answers.accept = waits;
      openAt(`#${TOKEN}`);
      render(<ClaimVenuePage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Use another one' }));
      await screen.findByLabelText('Your name');
      fireEvent.change(document.getElementById('venue-name'), { target: { value: 'Lou' } });
      fireEvent.change(document.getElementById('venue-dob'), { target: { value: '1980' } });
      fireEvent.change(document.getElementById('venue-email'), { target: { value: 'lou@example.com' } });
      fireEvent.change(document.getElementById('venue-password'), { target: { value: 'Password1' } });
      fireEvent.submit(document.getElementById('venue-form'));
      fireEvent.click(await screen.findByRole('button', { name: 'Continue for now, confirm later' }));
      expect(signups()).toEqual([expect.objectContaining({ email: 'lou@example.com', venue: true, venue_claim: TOKEN })]);
      expect(signups()[0]).not.toHaveProperty('venue_invite');
      await waitFor(() => expect(assigned).toHaveLength(1));
      expect(localStorage.getItem('flock_venue_claim').split(' ').slice(1)).toEqual([TOKEN, 'waiting']);

      await api.resendVerificationEmail({ venue: true });
      expect(sentTo('/api/auth/resend-verification')).toEqual([{ venue: true }]);
    });

    test('keeps its mark when it is carried over a sign-out or opened again, and another link does not take it', () => {
      const intent = require('../services/venueIntent');
      const held = () => localStorage.getItem('flock_venue_claim').split(' ').slice(1);
      intent.keepVenueClaim(TOKEN);
      intent.venueClaimWaits();
      intent.carryVenueClaim(() => localStorage.clear());
      intent.keepVenueClaim(TOKEN);
      expect(held()).toEqual([TOKEN, 'waiting']);
      intent.keepVenueClaim(OTHER);
      expect(held()).toEqual([OTHER]);
    });
  });

  test('survives a password reset asked for on the way, which ends on the venue sign-in', async () => {
    const { PasswordResetPage } = require('../components/auth/PasswordReset');
    const VenueSignIn = require('../components/auth/ClaimSignIn').default;
    answers.invite = () => json(200, { ...LANES, state: 'account' });
    openAt(`#${TOKEN}`);
    const page = render(<ClaimVenuePage />);
    await screen.findByText('hello@testlanes.com already has a Flock account.');
    fireEvent.click(screen.getByRole('button', { name: /Forgot/ }));
    fireEvent.click(document.querySelector('.auth-primary'));
    await waitFor(() => expect(localStorage.getItem('flock_venue_intent')).toBe('1'));
    expect(sentTo('/api/auth/forgot-password')).toEqual([{ email: 'hello@testlanes.com' }]);
    page.unmount();

    answers.check = () => json(200, { valid: true, email: 'hello@testlanes.com' });
    localStorage.setItem('flockToken', 'ended');
    localStorage.setItem('flock_plan_draft', 'old');
    openAt(`#token=${'0a'.repeat(16)}.${'reset'.repeat(6)}`);
    window.location.pathname = '/reset-password';
    const reset = render(<PasswordResetPage />);
    const typed = () => [...document.querySelectorAll('input:not([readonly])')];
    await waitFor(() => expect(typed()).toHaveLength(2));
    typed().forEach((el) => fireEvent.change(el, { target: { value: 'Password2' } }));
    fireEvent.click(document.querySelector('.auth-primary'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(assigned).toEqual(['/app?venue=true']);
    expect([kept(), localStorage.getItem('flock_venue_intent'), localStorage.getItem('flock_plan_draft')]).toEqual([TOKEN, '1', null]);
    reset.unmount();

    render(<VenueSignIn />);
    expect(await screen.findByText('Password updated. Sign in with the new one.')).toBeInTheDocument();
    expect(field('Email')).toHaveValue('hello@testlanes.com');
  });

  test('makes the account an owner in the app that was already open', () => {
    expect(read('src', 'App.js')).toMatch(/getVenueProfile\(\)\.then\(p => \{\n\s*\/\/[^\n]*\n\s*if \(p && p\.business_name && authUser\?\.role === 'user'\) \{\n\s*patchSessionUser\(\{ role: 'venue_owner' \}\);/);
  });
});

describe('on the site', () => {
  test('/claim is a page of the website, never of the iPhone app, and has no bar over its button', () => {
    const index = read('src', 'index.js');
    expect(index).toMatch(/id: 'claim-venue',\n\s*test: \(p\) => p === '\/claim' && !isNativeShell,\n\s*load: \(\) => import\(\/\* webpackChunkName: "claimvenue" \*\/ '\.\/components\/auth\/ClaimVenuePage'\)/);
    expect(index).toContain("page.id !== 'claim-venue' && <ConsentBanner");
  });

  test('it is a file of its own that search engines leave out, with its first view in it', () => {
    expect(APP_ROUTES).toContain('/claim');
    expect(read('cloudflare', '_headers')).toMatch(/\n\/claim\n {2}X-Robots-Tag: noindex\n/);
    const opening = document.createElement('div');
    opening.innerHTML = OPENINGS['/claim'].html;
    expect(opening.querySelector('h1').textContent).toBe('Your venue on Flock');
    // For everybody, signed in or not, so nothing has to pick it.
    expect(opening.querySelector('[data-opening-for]')).toBeNull();
  });

  test('its token never reaches a report of an error or a page view', () => {
    expect(scrubUrlTokens(`https://www.flockcorp.com/claim#${TOKEN}`)).toBe('https://www.flockcorp.com/claim#:token');
    expect(scrubUrlTokens(`opened /claim/#${TOKEN} twice`)).toBe('opened /claim/#:token twice');
  });
});
