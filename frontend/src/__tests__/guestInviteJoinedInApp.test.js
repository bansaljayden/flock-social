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
const leftInApp = () => reply(403, { code: 'LEFT_IN_APP', error: 'Left.' });

const realLocation = window.location;
let assign;
let calls;
let sent;

const GuestInvite = require('../website/GuestInvite').default;

const mount = (routes) => {
  calls = [];
  sent = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    calls.push(route);
    if (opts.body) sent.push({ route, body: JSON.parse(opts.body) });
    return routes[route] ? routes[route](calls.filter((c) => c === route).length) : reply(404, {});
  });
  return render(React.createElement(GuestInvite));
};
const answeredAs = (name) => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: GUEST, name, status: 'in' }));
const kept = () => JSON.parse(window.localStorage.getItem(KEY));
const cameBackJoined = () => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: GUEST, name: 'Dana', status: 'in', joined: true }));
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent).join('');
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
  expect(screen.queryByLabelText('Your first name')).toBeNull();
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
    expect(alerts()).toBe('');
    // The identity stays, marked, so the next visit can ask about it again.
    expect(kept()).toEqual({ guestToken: GUEST, name: 'Dana', status: 'in', joined: true });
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
    // Asked about once per return, in case they have left the plan since.
    expect(calls.filter((c) => c === '/me')).toHaveLength(2);
  });

  test('on a plan that was called off reads as everyone else does there', async () => {
    answeredAs('Dana');
    mount({ '': () => reply(200, { ...PLAN, flock: { ...PLAN.flock, status: 'cancelled' } }), '/me': joinedInApp });
    await screen.findByText('This plan was called off.');
    await waitFor(() => expect(kept().joined).toBe(true));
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
    expect(screen.getByLabelText('Your first name')).toBeTruthy();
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
    expect(screen.getByLabelText('Your first name')).toHaveValue('');
  });

});

describe('the same browser on a later visit', () => {
  test('still says they joined, and offers no form to answer a second time on', async () => {
    answeredAs('Dana');
    const first = mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    first.unmount();
    mount({ '': () => reply(200, PLAN), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await act(async () => { await Promise.resolve(); });
    expect(said()).toBe(1);
    offersNoWayIn();
    expect(calls).toEqual(['', '/me']);
    expect(sent).toEqual([{ route: '/me', body: { guestToken: GUEST } }]);
    expect(kept()).toMatchObject({ guestToken: GUEST, joined: true });
  });

  test('shows the joined page from the first paint, before /me has answered', async () => {
    cameBackJoined();
    mount({ '': () => reply(200, PLAN), '/me': () => new Promise(() => {}) });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    expect(said()).toBe(1);
    offersNoWayIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in and open it' }));
    expect(JSON.parse(window.localStorage.getItem('flock_pending_invite')).guestToken).toBeNull();
  });

  test.each([
    ['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a 500', () => reply(500, { error: 'x' })],
    ['a 429', () => reply(429, { error: 'x' })],
  ])('stays joined through %s on /me', async (_, fails) => {
    cameBackJoined();
    mount({ '': () => reply(200, PLAN), '/me': fails });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(calls).toContain('/me'));
    await act(async () => { await Promise.resolve(); });
    expect(said()).toBe(1);
    offersNoWayIn();
    expect(kept().joined).toBe(true);
  });

  test('once they have left the plan, is an ordinary first visit with no complaint, and their answer counts', async () => {
    cameBackJoined();
    const NEW = GUEST.replace(/^7/, '9');
    mount({ '': () => reply(200, PLAN), '/me': leftInApp, '/rsvp': () => reply(201, { guestToken: NEW, status: 'in' }) });
    await screen.findByRole('heading', { name: 'Or just answer' });
    offersBothWaysIn();
    expect(screen.getByLabelText('Your first name')).toHaveValue('');
    expect(alerts()).toBe('');
    expect(text()).not.toMatch(/Your earlier answer/);
    expect(window.localStorage.getItem(KEY)).toBeNull();

    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Dana' } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(kept()).toMatchObject({ guestToken: NEW, name: 'Dana', status: 'in' }));
    expect(kept()).not.toHaveProperty('joined');
    expect(sent.find((s) => s.route === '/rsvp').body.guestToken).not.toBe(GUEST);
  });

  test('left the plan while the tab was open: coming back to it brings the form, and the joined line goes', async () => {
    let now = 1800000000000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    answeredAs('Dana');
    mount({ '': () => reply(200, PLAN), '/me': (n) => (n === 1 ? joinedInApp() : leftInApp()) });
    await waitFor(() => expect(said()).toBe(1));
    now += 61000;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    await screen.findByRole('heading', { name: 'Or just answer' });
    offersBothWaysIn();
    expect(alerts()).toBe('');
  });

  test('takes the answer another tab gave after they left, and does not wipe it', async () => {
    cameBackJoined();
    const NEW = GUEST.replace(/^7/, '9');
    mount({
      '': () => reply(200, PLAN),
      '/me': (n) => {
        if (n > 1) return reply(200, { status: 'out' });
        window.localStorage.setItem(KEY, JSON.stringify({ guestToken: NEW, name: 'Dana', status: 'out' }));
        return leftInApp();
      },
    });
    await waitFor(() => expect(text()).toMatch(/Answering as Dana\./));
    expect(kept()).toMatchObject({ guestToken: NEW, status: 'out' });
  });

  test('reads as removed when the server says removed, whatever the browser kept', async () => {
    cameBackJoined();
    mount({ '': () => reply(200, PLAN), '/me': () => reply(403, { error: 'RSVP first' }) });
    await waitFor(() => expect(alerts()).toMatch(/Your earlier answer is not on this plan anymore/));
    offersBothWaysIn();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  test('gets its answer back when the server says it is live', async () => {
    cameBackJoined();
    mount({ '': () => reply(200, PLAN), '/me': () => reply(200, { name: 'Dana', status: 'in' }) });
    await waitFor(() => expect(text()).toMatch(/Answering as Dana\./));
    offersBothWaysIn();
    expect(kept()).toEqual({ guestToken: GUEST, name: 'Dana', status: 'in' });
  });
});

describe('a tab still showing the form', () => {
  test('sends the tap again as a new answer when that account has left the plan', async () => {
    answeredAs('Dana');
    const NEW = GUEST.replace(/^7/, '9');
    mount({
      '': () => reply(200, PLAN),
      '/me': () => reply(200, { status: 'in' }),
      '/rsvp': (n) => (n === 1 ? leftInApp() : reply(201, { guestToken: NEW, status: 'out' })),
    });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    fireEvent.click(screen.getByRole('button', { name: "Can't make it" }));
    await waitFor(() => expect(kept()).toMatchObject({ guestToken: NEW, name: 'Dana', status: 'out' }));
    const answers = sent.filter((s) => s.route === '/rsvp').map((s) => s.body);
    expect(answers).toHaveLength(2);
    expect(answers[0]).toEqual({ name: 'Dana', status: 'out', guestToken: GUEST });
    expect(answers[1]).toMatchObject({ name: 'Dana', status: 'out' });
    expect(answers[1].guestToken).not.toBe(GUEST);
    expect(alerts()).toBe('');
    expect(text()).toMatch(/Answering as Dana\./);
  });

  test.each([
    ['/vote', /Morning Ridge Coffee House/],
    ['/budget', 'Skip'],
    ['/reconfirm', "I'm still in"],
  ])('reads as joined when the server refuses %s for it', async (route, name) => {
    answeredAs('Dana');
    const asking = {
      ...PLAN,
      budget: { enabled: true, context: 'dinner', locked: false, submissionCount: 2, totalMembers: 4, isReady: false },
      reconfirm: { open: true, count: 1, total: 3, deadline: null },
    };
    mount({ '': () => reply(200, asking), '/me': () => reply(200, { status: 'in', reconfirm: asking.reconfirm }), [route]: joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(calls).toContain('/me'));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(calls).toContain(route));
    await waitFor(() => expect(said()).toBe(1));
    offersNoWayIn();
    expect(alerts()).toBe('');
    expect(kept()).toMatchObject({ guestToken: GUEST, joined: true });
  });

  test.each([["Can't make it"], [/Morning Ridge Coffee House/]])('sends nothing under an identity another tab learned was joined: %s', async (name) => {
    answeredAs('Dana');
    mount({ '': () => reply(200, PLAN), '/me': (n) => (n === 1 ? reply(200, { status: 'in' }) : joinedInApp()) });
    await screen.findByRole('heading', { level: 1, name: 'Sunday pizza' });
    await waitFor(() => expect(calls).toContain('/me'));
    // The first answer is on the page before the tap.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    cameBackJoined();
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(calls).toEqual(['', '/me', '/me']));
    await waitFor(() => expect(said()).toBe(1));
    offersNoWayIn();
    expect(kept()).toMatchObject({ guestToken: GUEST, joined: true });
  });
});
