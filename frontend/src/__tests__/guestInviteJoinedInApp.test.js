/**
 * A guest who answered on the link, then made an account and joined the plan, opens the link
 * again: the page says where their answer went and offers the app, not a second way in.
 */

const React = require('react');
const { render, screen, fireEvent, waitFor, act } = require('@testing-library/react');

const TOKEN = 'c'.repeat(24);
const KEY = `flock_guest_${TOKEN}`;
const GUEST = ['7'.repeat(8), '7'.repeat(4), `4${'7'.repeat(3)}`, `8${'7'.repeat(3)}`, '7'.repeat(12)].join('-');
const NOTE = 'You joined this plan in the app, so your answer and the chat are there now.';

const PLAN = {
  flock: { name: 'Sunday pizza', when: '2031-03-09T01:00:00.000Z', status: 'planning', chosenVenue: 'Hearthstone Slice Co.' },
  host: 'Riley',
  going: 4,
  full: false,
  guestsFull: false,
  people: [
    { name: 'Riley', rsvp: 'in', kind: 'member' },
    { name: 'Dana', rsvp: 'in', kind: 'member' },
    { name: 'Leo', rsvp: 'in', kind: 'guest' },
    { name: 'Priya', rsvp: 'in', kind: 'guest' },
  ],
  venues: [{ venue_name: 'Morning Ridge Coffee House', votes: 3 }, { venue_name: 'Hearthstone Slice Co.', votes: 1 }],
  budget: null,
  reconfirm: null,
};
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const joinedInApp = () => reply(403, { code: 'JOINED_IN_APP', error: 'Joined.' });

const realLocation = window.location;
let assign;
let calls;

const GuestInvite = require('../website/GuestInvite').default;

const mount = (routes) => {
  calls = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    calls.push(route);
    return routes[route] ? routes[route](calls.filter((c) => c === route).length) : reply(404, {});
  });
  return render(React.createElement(GuestInvite));
};
const answeredAs = (name) => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: GUEST, name, status: 'in' }));
const text = () => document.body.textContent;
const said = () => text().split(NOTE).length - 1;
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent);
const planFacts = () => {
  expect(screen.getByRole('heading', { level: 1, name: 'Sunday pizza' })).toBeTruthy();
  expect(document.querySelector('.gi-eyebrow').textContent).toBe('Riley invited you to');
  expect(text()).toMatch(/When.*Mar \d+, 2031/);
  expect(text()).toMatch(/Hearthstone Slice Co\. for now\. Morning Ridge Coffee House has more votes\./);
  expect(screen.getByRole('heading', { name: 'Who is coming' })).toBeTruthy();
  expect([...document.querySelectorAll('.gi-tally-n')].map((n) => n.textContent)).toEqual(['4', '0', '0']);
  expect([...document.querySelectorAll('.gi-who-name')].map((n) => n.textContent)).toEqual(['Riley', 'Dana', 'Leo', 'Priya']);
  expect(text()).toMatch(/Morning Ridge Coffee House3 votes/);
  expect(text()).toMatch(/Hearthstone Slice Co\.1 vote/);
};
const offersNoWayIn = () => {
  expect(document.querySelector('.gi-join')).toBeNull();
  expect(screen.queryByRole('heading', { name: /Get in the chat|This plan is full/ })).toBeNull();
  expect(screen.queryByRole('heading', { name: /Or just answer|Your answer/ })).toBeNull();
  expect(screen.queryByLabelText('Your name')).toBeNull();
  expect(document.querySelector('form')).toBeNull();
  expect(document.querySelector('.gi-venue-btn')).toBeNull();
  expect(text()).not.toMatch(/Answer above first|Say I'm in below first|Answering as|Your vote/);
};
const offersBothWaysIn = () => {
  expect(screen.getByRole('heading', { name: 'Get in the chat' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Join "Sunday pizza"' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sign in and join' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Or just answer' })).toBeTruthy();
  expect(screen.getByRole('button', { name: "I'm in" })).toBeTruthy();
  expect(screen.getByRole('button', { name: "Can't make it" })).toBeTruthy();
  expect(document.querySelector('.gi-notice')).toBeNull();
  expect(said()).toBe(0);
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  assign = jest.fn();
  delete window.location;
  window.location = { href: `https://flockcorp.com/i/${TOKEN}`, origin: 'https://flockcorp.com', pathname: `/i/${TOKEN}`, search: '', hash: '', assign };
});

afterEach(() => {
  window.location = realLocation;
  jest.restoreAllMocks();
});

describe('a guest who has since joined in the app, back on their old invite link', () => {
  test('is told so, with the app to open and no join, name box or answer buttons', async () => {
    answeredAs('Dana');
    mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(said()).toBe(1));
    offersNoWayIn();
    planFacts();
    expect(buttons()).toEqual(['Sign in and open it']);
    // A plain line, not a complaint.
    expect([...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent).join('')).toBe('');
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  test('opens the app from the one button, as a sign-in and not a join under their old answer', async () => {
    answeredAs('Dana');
    mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in and open it' }));
    expect(assign).toHaveBeenCalledWith('/app');
    const stash = JSON.parse(window.localStorage.getItem('flock_pending_invite'));
    expect(stash).toMatchObject({ token: TOKEN, flockName: 'Sunday pizza', guestToken: null });
    expect(stash).not.toHaveProperty('keep');
  });

  test('is not asked to answer first under the budget or the still-in question, which keep their counts', async () => {
    answeredAs('Dana');
    const asking = {
      ...PLAN,
      budget: { enabled: true, context: 'dinner', locked: false, submissionCount: 2, totalMembers: 4, isReady: false },
      reconfirm: { open: true, count: 1, total: 3, deadline: null },
    };
    mount({ '': () => reply(200, asking), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    offersNoWayIn();
    planFacts();
    expect(text()).toMatch(/1 of 3 have said so\./);
    expect(text()).toMatch(/2 of 4 answered\./);
    expect(document.querySelector('#gi-budget')).toBeNull();
    expect(buttons()).toEqual(['Sign in and open it']);
  });

  test('learns it from an answer the server refuses, and focus goes to the line that says so', async () => {
    answeredAs('Dana');
    mount({ '': () => reply(200, PLAN), '/me': () => reply(200, { status: 'in' }), '/rsvp': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    expect(text()).toMatch(/Answering as Dana\./);
    const out = screen.getByRole('button', { name: "Can't make it" });
    out.focus();
    fireEvent.click(out);
    await waitFor(() => expect(said()).toBe(1));
    offersNoWayIn();
    planFacts();
    expect(buttons()).toEqual(['Sign in and open it']);
    await waitFor(() => expect(document.activeElement.textContent).toBe(NOTE));
  });

  test('stays that way when the tab is come back to, with the counts as they are now', async () => {
    let now = 1800000000000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    answeredAs('Dana');
    const later = { ...PLAN, venues: [{ venue_name: 'Morning Ridge Coffee House', votes: 4 }, { venue_name: 'Hearthstone Slice Co.', votes: 1 }] };
    mount({ '': (n) => reply(200, n === 1 ? PLAN : later), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    now += 61000;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    await waitFor(() => expect(text()).toMatch(/Morning Ridge Coffee House4 votes/));
    expect(said()).toBe(1);
    offersNoWayIn();
    expect(buttons()).toEqual(['Sign in and open it']);
    // The retired answer is not asked about again.
    expect(calls.filter((c) => c === '/me')).toHaveLength(1);
  });

  test('on a plan that was called off reads as everyone else does there', async () => {
    answeredAs('Dana');
    mount({ '': () => reply(200, { ...PLAN, flock: { ...PLAN.flock, status: 'cancelled' } }), '/me': joinedInApp });
    await screen.findByText('This plan was called off.');
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBeNull());
    expect(buttons()).toEqual([]);
    expect(said()).toBe(0);
    expect(screen.getByRole('heading', { name: 'Who was coming' })).toBeTruthy();
  });
});

describe('everyone else on the same link', () => {
  test('a first-time guest gets the join and the answer form', async () => {
    mount({ '': () => reply(200, PLAN) });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await act(async () => { await Promise.resolve(); });
    offersBothWaysIn();
    planFacts();
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(text()).toMatch(/Answer above first, then you can vote\./);
    expect(calls).toEqual(['']);
  });

  test('a guest who answered and has not joined keeps the join, their answer and their vote', async () => {
    answeredAs('Leo');
    mount({ '': () => reply(200, PLAN), '/me': () => reply(200, { status: 'in' }) });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(calls).toContain('/me'));
    await act(async () => { await Promise.resolve(); });
    offersBothWaysIn();
    planFacts();
    expect(text()).toMatch(/Answering as Leo\./);
    expect(screen.getByRole('button', { name: 'Change name' })).toBeTruthy();
    expect(document.querySelectorAll('.gi-venue-btn')).toHaveLength(2);
    expect(JSON.parse(window.localStorage.getItem(KEY)).guestToken).toBe(GUEST);
  });

  test('a guest whose answer was removed, not joined, is asked to answer again', async () => {
    answeredAs('Leo');
    mount({ '': () => reply(200, PLAN), '/me': () => reply(403, { error: 'RSVP first' }) });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(text()).toMatch(/Your earlier answer is not on this plan anymore/));
    offersBothWaysIn();
    expect(screen.getByLabelText('Your name')).toHaveValue('');
  });

  test('the same browser on a later visit, with the old answer gone, reads as a first-time guest', async () => {
    answeredAs('Dana');
    const first = mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    first.unmount();
    mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await act(async () => { await Promise.resolve(); });
    offersBothWaysIn();
    expect(calls).toEqual(['']);
  });
});
