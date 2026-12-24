/** A venue's own link: /claim#<token>, and the sign-up it makes. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fs = require('fs');
const path = require('path');

const ClaimVenuePage = require('../components/auth/ClaimVenuePage').default;
const { scrubUrlTokens } = require('../lib/scrubUrlTokens');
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
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  answers = { invite: () => json(200, LANES), signup: () => json(201, { token: session(9), refreshToken: 'r', user: { id: 9, role: 'venue_owner', email: LANES.email }, emailVerificationRequired: false }) };
  global.fetch = jest.fn(async (url, options = {}) => {
    const at = String(url).replace(/^https?:\/\/[^/]+/, '');
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push([at, body]);
    if (at === '/api/auth/venue-invite') return answers.invite(body);
    if (at === '/api/auth/signup') return answers.signup(body);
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
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Put us on Flock' }));
const signups = () => calls.filter(([at]) => at === '/api/auth/signup').map(([, body]) => body);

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
  for (const [words, said] of steps) {
    fill(words);
    send();
    expect(screen.getByRole('alert')).toHaveTextContent(said);
  }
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
});

test('another address goes to the usual set-up with the venue looked up', async () => {
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  const other = await screen.findByRole('link', { name: 'Use another one' });
  expect(other).toHaveAttribute('href', '/app?venue=true&setup=1&find=Test%20Lanes%20Allentown');
});

test.each([
  ['account', 'hello@testlanes.com already has a Flock account.', 'Sign in', '/app?venue=true&find=Test%20Lanes%20Allentown'],
  ['taken', /^Test Lanes is already on Flock under another account\. If it is yours, email social@flockcorp\.com/, 'Sign in', '/app?venue=true'],
])('a link whose venue is %s offers the way on', async (state, said, button, to) => {
  answers.invite = () => json(200, { ...LANES, state });
  openAt(`#${TOKEN}`);
  render(<ClaimVenuePage />);
  const line = await screen.findByRole('status');
  await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeInTheDocument());
  expect(line.isConnected ? line : screen.getByRole('status')).toHaveTextContent(said);
  fireEvent.click(screen.getByRole('button', { name: button }));
  expect(assigned).toEqual([to]);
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
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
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
