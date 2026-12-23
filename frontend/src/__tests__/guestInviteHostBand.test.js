/**
 * The guest page for a plan started on the website. The browser that started it is shown a band
 * with the link and a way to keep the plan; nobody else is offered a join the server would refuse.
 */

const React = require('react');
const { render, screen, fireEvent, waitFor } = require('@testing-library/react');

// Built, never written out.
const TOKEN = 'b'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const HOST = uuid('3');
const OTHER = uuid('6');
const KEY = `flock_guest_${TOKEN}`;
const LINK = `https://flockcorp.com/i/${TOKEN}`;

const WEB_PLAN = {
  flock: { name: 'Dinner Friday', when: null, status: 'planning', chosenVenue: null },
  host: 'Sam',
  unclaimed: true,
  going: 1,
  full: false,
  guestsFull: false,
  people: [{ name: 'Sam', rsvp: 'in', kind: 'guest' }],
  venues: [],
  budget: null,
  reconfirm: null,
};
const me = (isHost, name = 'Sam') => ({ name, status: 'in', isHost, reconfirmed: false, reconfirm: null, budget: null });
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

const realLocation = window.location;
const realShare = Object.getOwnPropertyDescriptor(window.navigator, 'share');
const realClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
let assign;
let calls;

const GuestInvite = require('../website/GuestInvite').default;

const mount = (routes) => {
  calls = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    const auth = opts.headers && opts.headers.Authorization;
    calls.push({ route, method: opts.method || 'GET', auth: auth || null, body: opts.body ? JSON.parse(opts.body) : null });
    return routes[route] ? routes[route]() : reply(404, {});
  });
  return render(React.createElement(GuestInvite));
};
const asHost = () => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in' }));
const band = () => screen.queryByRole('region', { name: 'Send this link to your group' });
const joins = () => screen.queryAllByRole('button').filter((b) => /join|sign in/i.test(b.textContent));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  assign = jest.fn();
  delete window.location;
  window.location = { href: LINK, origin: 'https://flockcorp.com', pathname: `/i/${TOKEN}`, search: '', hash: '', assign };
  delete window.navigator.share;
});

afterEach(() => {
  window.location = realLocation;
  if (realShare) Object.defineProperty(window.navigator, 'share', realShare); else delete window.navigator.share;
  if (realClipboard) Object.defineProperty(window.navigator, 'clipboard', realClipboard); else delete window.navigator.clipboard;
});

describe('the host of a plan started on the website', () => {
  test('sees the band once /me says this browser is the host, in place of the join', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(band()).not.toBeNull());
    expect(calls.find((c) => c.route === '/me')).toMatchObject({ method: 'POST', body: { guestToken: HOST } });

    expect(band().querySelector('.gi-host-link').textContent).toBe(`flockcorp.com/i/${TOKEN}`);
    expect([...band().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link', 'Keep this plan']);
    expect(band().querySelector('.gi-join-lead').textContent).toBe('Make an account to keep this plan in the app.');
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Your plan');
    expect(joins()).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Get in the chat' })).toBeNull();
    // Who is in so far is the page's own roster.
    expect(document.querySelector('.gi-who').textContent).toMatch(/Sam/);
  });

  test('is not shown the band before /me answers, or when it says someone else is the host', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(false, 'Riley')) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(band()).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await screen.findByText('Riley');
    expect(band()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep this plan' })).toBeNull();
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to');
  });

  test('loses the band with the identity, when the server no longer knows it', async () => {
    asHost();
    let asked = 0;
    mount({
      '': () => reply(200, WEB_PLAN),
      '/me': () => { asked += 1; return reply(200, me(true)); },
      '/rsvp': () => reply(403, { error: 'Your answer was removed from this plan.' }),
    });
    await waitFor(() => expect(band()).not.toBeNull());
    expect(asked).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: "Can't make it" }));
    await waitFor(() => expect(band()).toBeNull());
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  test('Copy link copies the page\'s link and says so', async () => {
    asHost();
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(band().querySelector('[role="status"]').textContent).toBe('Link copied.'));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(LINK);
  });

  test('a copy the browser refuses says how to take the link by hand', async () => {
    asHost();
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(band().querySelector('[role="alert"]').textContent).toBe('That did not copy. Select the link above and copy it.'));
  });

  test('a browser with a share sheet gets Share, which hands it the same link', async () => {
    asHost();
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    expect([...band().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link', 'Share', 'Keep this plan']);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share).toHaveBeenCalledWith({ title: 'Dinner Friday', text: "Dinner Friday. Say if you're in, no app needed.", url: LINK });
  });

  test('a share sheet closed says nothing, and one that fails falls back to the copy', async () => {
    asHost();
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    const closed = Object.assign(new Error('closed'), { name: 'AbortError' });
    const share = jest.fn().mockRejectedValueOnce(closed).mockRejectedValueOnce(new Error('no target'));
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
  });

  test('Keep this plan starts the sign-up handoff with the host\'s guest token on it', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Keep this plan' }));
    expect(assign).toHaveBeenCalledWith('/signup');
    const stash = JSON.parse(window.localStorage.getItem('flock_pending_invite'));
    expect(stash).toMatchObject({ token: TOKEN, flockName: 'Dinner Friday', guestToken: HOST });
    // The sign-up form starts with the name the plan was started under.
    expect(JSON.parse(window.sessionStorage.getItem('flock_join_name'))).toEqual({ token: TOKEN, guestToken: HOST, name: 'Sam' });
  });

  test('has no band on a plan that is over', async () => {
    asHost();
    mount({ '': () => reply(200, { ...WEB_PLAN, flock: { ...WEB_PLAN.flock, status: 'cancelled' } }), '/me': () => reply(200, me(true)) });
    await screen.findByText('This plan was called off.');
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await Promise.resolve();
    expect(band()).toBeNull();
  });
});

describe('anyone else on a plan nobody has kept', () => {
  test('a signed-in viewer is offered the answer by name and no join in the app', async () => {
    window.localStorage.setItem('flockToken', 'session-abc');
    mount({
      '': () => reply(200, WEB_PLAN),
      '/rsvp': () => reply(200, { guestToken: OTHER, status: 'in' }),
      '/me': () => reply(200, me(false, 'Riley')),
    });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(calls[0]).toMatchObject({ route: '', auth: 'Bearer session-abc' });
    expect(joins()).toEqual([]);
    expect(band()).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Get in the chat' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Your answer' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/in their app|put you in the chat/);

    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Riley' } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY) || 'null')).toMatchObject({ guestToken: OTHER, name: 'Riley' }));
    expect(calls.find((c) => c.route === '/rsvp').body).toMatchObject({ name: 'Riley', status: 'in' });
    expect(assign).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('flock_pending_invite')).toBeNull();
    expect(joins()).toEqual([]);
  });

  test('a stranger with no session sees the same page', async () => {
    mount({ '': () => reply(200, WEB_PLAN) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(joins()).toEqual([]);
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(calls.map((c) => c.route)).toEqual(['']);
  });
});

describe('a plan with a creator', () => {
  const KEPT = { ...WEB_PLAN, host: 'Maya', unclaimed: false, people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }] };

  test('is the page it always was, whatever /me says', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
    mount({ '': () => reply(200, KEPT), '/me': () => reply(200, me(true, 'Riley')) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await Promise.resolve();
    expect(band()).toBeNull();
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Maya invited you to');
    expect(screen.getByRole('heading', { name: 'Get in the chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join "Dinner Friday"' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in and join' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Or just answer' })).toBeTruthy();
    expect(document.body.textContent).toMatch(/Your name and answer show up here and in their app\. Answering does not put you in the chat\./);
  });

  test('a page from a server that says nothing about it reads as one', async () => {
    const { unclaimed, ...old } = KEPT;
    expect(unclaimed).toBe(false);
    mount({ '': () => reply(200, old) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(screen.getByRole('button', { name: 'Join "Dinner Friday"' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Or just answer' })).toBeTruthy();
  });
});
