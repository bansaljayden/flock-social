/**
 * The guest page for a plan started on the website. The browser that started it is shown a band
 * with the link and a way to keep the plan; nobody else is offered a join the server would refuse.
 */

const React = require('react');
const { render, screen, fireEvent, waitFor, act } = require('@testing-library/react');

// Built, never written out.
const TOKEN = 'b'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const HOST = uuid('3');
const OTHER = uuid('6');
const KEY = `flock_guest_${TOKEN}`;
const LINK = `https://flockcorp.com/i/${TOKEN}`;
const WEB_LINK = `https://flockcorp.com/w/${TOKEN}`;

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

describe('the host of a plan whose page does not open', () => {
  const hoursAway = (n) => new Date(Date.now() + n * 60 * 60 * 1000).toISOString();
  const markedAsHost = (plan = { title: 'Dinner Friday', when: hoursAway(48) }) => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true, plan }));
  const dropped = () => Promise.reject(new TypeError('Failed to fetch'));

  test('a first read that drops is asked again, so a plan just made opens', async () => {
    markedAsHost();
    let reads = 0;
    mount({ '': () => { reads += 1; return reads === 1 ? dropped() : reply(200, WEB_PLAN); }, '/me': () => reply(200, me(true)) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' })).toBeInTheDocument();
    expect(reads).toBe(2);
  });

  test('has the link to send all the same, and a way to try again', async () => {
    markedAsHost();
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    let up = false;
    mount({ '': () => (up ? reply(200, WEB_PLAN) : dropped()), '/me': () => reply(200, me(true)) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Your plan is saved' })).toBeInTheDocument();
    expect(band().querySelector('.gi-host-link').textContent).toBe(`flockcorp.com/i/${TOKEN}`);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(band().querySelector('[role="status"]').textContent).toBe('Link copied. Paste it in your group chat.'));
    expect(writeText).toHaveBeenCalledWith(LINK);
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' })).toBeInTheDocument();
  });

  test.each([['called off, or in an account', undefined], ['over', { title: 'Dinner Friday', when: hoursAway(-12) }]])('has none to send for a plan that is %s', async (_, plan) => {
    markedAsHost(plan === undefined ? null : plan);
    mount({ '': dropped });
    expect(await screen.findByRole('heading', { level: 1, name: "We couldn't load this invite" })).toBeInTheDocument();
    expect(band()).toBeNull();
  });

  test('is told what to do about the wifi, as anybody is', async () => {
    markedAsHost();
    mount({ '': () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('<')) }) });
    await screen.findByRole('heading', { level: 1, name: 'Your plan is saved' });
    expect(document.querySelector('.gi-header').textContent).toMatch(/Open the sign-in page for this wifi/);
  });

  test('a friend whose page does not open is told so', async () => {
    mount({ '': dropped });
    expect(await screen.findByRole('heading', { level: 1, name: "We couldn't load this invite" })).toBeInTheDocument();
    expect(band()).toBeNull();
  });
});

describe('the host of a plan started on the website', () => {
  test('sees the band once /me says this browser is the host, in place of the join', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(band()).not.toBeNull());
    expect(calls.find((c) => c.route === '/me')).toMatchObject({ method: 'POST', body: { guestToken: HOST } });

    expect(band().querySelector('.gi-host-link').textContent).toBe(`flockcorp.com/i/${TOKEN}`);
    expect([...band().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link', 'Keep this plan with an account', 'Copy a link for my other phone']);
    // The button says what it does, so no line under the heading explains it.
    expect(band().querySelector('.gi-join-lead')).toBeNull();
    expect(band().querySelectorAll('p.gi-sub')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Make an account to keep this plan/);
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
    expect(screen.queryByRole('button', { name: 'Keep this plan with an account' })).toBeNull();
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to');
  });

  test('is not told what the host can see', async () => {
    asHost();
    let status = 'out';
    mount({
      '': () => reply(200, { ...WEB_PLAN, flock: { ...WEB_PLAN.flock, chosenVenue: 'Kome', status: 'confirmed' } }),
      '/me': () => reply(200, me(true)),
      '/rsvp': () => reply(200, { guestToken: HOST, status }),
    });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: "Can't make it" }));
    expect(await screen.findByText("Answered. You're down as out.")).toBeInTheDocument();
    status = 'in';
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    expect(await screen.findByText("You're in.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Sam can see/);
  });

  test('nor that the host can see they are still in', async () => {
    asHost();
    const reconfirm = { open: true, count: 0, total: 2, deadline: null };
    mount({
      '': () => reply(200, { ...WEB_PLAN, flock: { ...WEB_PLAN.flock, chosenVenue: 'Kome', status: 'confirmed' }, reconfirm }),
      '/me': () => reply(200, { ...me(true), reconfirm }),
      '/reconfirm': () => reply(200, { count: 1, total: 2, deadline: null }),
    });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: "I'm still in" }));
    expect(await screen.findByText('Counted.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Sam can see/);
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
    await waitFor(() => expect(band().querySelector('[role="status"]').textContent).toBe('Link copied. Paste it in your group chat.'));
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
    expect([...band().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link', 'Share', 'Keep this plan with an account', 'Copy a link for my other phone']);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share).toHaveBeenCalledWith({ title: 'Dinner Friday', text: "Dinner Friday. Say if you're in, no app needed.", url: LINK });
    // Back from the chat it went to, the host is told where friends' answers come in.
    await waitFor(() => expect(band().querySelector('[role="status"]').textContent).toBe('Answers show up on this page.'));
  });

  test.each([
    ['its one place, without the town', 'Dinner Friday', ['Kome, Allentown, PA'], 'Dinner Friday at Kome'],
    ['no place twice', 'Dinner at Kome', ['Kome, Allentown, PA'], 'Dinner at Kome'],
    ['none while there is a vote between two', 'Dinner Friday', ['Kome, Allentown, PA', 'Bolete, Bethlehem, PA'], 'Dinner Friday'],
  ])('the message Share starts says %s', async (_, name, places, said) => {
    asHost();
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    const plan = {
      ...WEB_PLAN,
      flock: { ...WEB_PLAN.flock, name, chosenVenue: places.length === 1 ? places[0] : null },
      venues: places.map((venue_name) => ({ venue_name, votes: 1 })),
    };
    mount({ '': () => reply(200, plan), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0].text).toBe(`${said}. Say if you're in, no app needed.`);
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

  test('Keep this plan with an account starts the sign-up handoff with the host\'s guest token on it', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Keep this plan with an account' }));
    expect(assign).toHaveBeenCalledWith('/signup');
    const stash = JSON.parse(window.localStorage.getItem('flock_pending_invite'));
    expect(stash).toMatchObject({ token: TOKEN, flockName: 'Dinner Friday', guestToken: HOST });
    // The sign-up form starts with the name the plan was started under.
    expect(JSON.parse(window.sessionStorage.getItem('flock_join_name'))).toEqual({ token: TOKEN, guestToken: HOST, name: 'Sam' });
  });

  test('the start form and the lists lead back to it while it stands, by the name it has now', async () => {
    const { startedPlansAhead } = require('../lib/guestLink');
    const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const plan = (flock, more) => () => reply(200, { ...WEB_PLAN, flock: { ...WEB_PLAN.flock, when: soon, ...flock }, ...more });
    for (const [answer, ahead] of [
      [plan({ name: 'Dinner Saturday' }), [{ token: TOKEN, title: 'Dinner Saturday', when: soon }]],
      [plan({ status: 'cancelled' }), []],
      [plan({}, { unclaimed: false }), []],
      [() => reply(404, {}), []],
    ]) {
      window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true, plan: { title: 'Dinner Friday', when: soon } }));
      const { unmount } = mount({ '': answer, '/me': () => reply(200, me(true)) });
      await waitFor(() => expect(startedPlansAhead()).toEqual(ahead));
      // And after everything the page asks has been answered and written down.
      await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
      expect(startedPlansAhead()).toEqual(ahead);
      unmount();
    }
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
    // No line under the heading: the field and the two answers say it.
    expect(document.body.textContent).not.toMatch(/Your name and answer show up here/);
    expect(document.querySelector('[aria-labelledby="gi-rsvp-h"]').querySelectorAll('p.gi-sub')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } });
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
    expect(screen.getByLabelText('Your first name')).toBeTruthy();
    expect(calls.map((c) => c.route)).toEqual(['']);
  });
});

describe('the roster of a plan nobody has kept', () => {
  const kinds = () => [...document.querySelectorAll('.gi-who-row')].map((row) => [
    row.querySelector('.gi-who-name').textContent,
    row.querySelector('.gi-who-kind') ? row.querySelector('.gi-who-kind').textContent : null,
  ]);

  test('the row of whoever started it reads Host, and nobody else is marked', async () => {
    const people = [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }, { name: 'Riley', rsvp: 'in', kind: 'guest' }];
    mount({ '': () => reply(200, { ...WEB_PLAN, going: 2, people }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(kinds()).toEqual([['Sam', 'Host'], ['Riley', null]]);
  });

  test('only the server\'s own true marks the host, and a guest is marked beside members', async () => {
    const people = [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: 'yes' }, { name: 'Maya', rsvp: 'in', kind: 'member' }];
    const { unmount } = mount({ '': () => reply(200, { ...WEB_PLAN, going: 2, people }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(kinds()).toEqual([['Sam', null], ['Maya', null]]);
    unmount();
    mount({ '': () => reply(200, { ...WEB_PLAN, unclaimed: false, going: 2, people }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(kinds()).toEqual([['Sam', 'Guest'], ['Maya', null]]);
  });
});

describe('the plan opened on its /w/ link', () => {
  beforeEach(() => {
    window.location = { href: WEB_LINK, origin: 'https://flockcorp.com', pathname: `/w/${TOKEN}`, search: '', hash: '', assign };
  });

  test('is the same guest page: the same plan read, and the identity kept under the token found', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(String(global.fetch.mock.calls[0][0]).endsWith(`/api/guest/${TOKEN}`)).toBe(true);
    await waitFor(() => expect(band()).not.toBeNull());
    expect(calls.find((c) => c.route === '/me')).toMatchObject({ method: 'POST', body: { guestToken: HOST } });
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Your plan');
    // One key for the token, whichever path it was opened on.
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('flock_guest_'))).toEqual([KEY]);
  });

  test('the band shows, copies and shares the /w/ link, never the /i/ one', async () => {
    asHost();
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    expect(band().querySelector('.gi-host-link').textContent).toBe(`flockcorp.com/w/${TOKEN}`);
    // On a phone it may break after the last slash.
    expect(band().querySelector('.gi-host-link').innerHTML).toBe(`flockcorp.com/w/<wbr>${TOKEN}`);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WEB_LINK));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0].url).toBe(WEB_LINK);
    expect(band().textContent).not.toContain('/i/');
  });

  test('a friend answers there as on /i/, under the same key', async () => {
    mount({
      '': () => reply(200, WEB_PLAN),
      '/rsvp': () => reply(200, { guestToken: OTHER, status: 'in' }),
      '/me': () => reply(200, me(false, 'Riley')),
    });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY) || 'null')).toMatchObject({ guestToken: OTHER, name: 'Riley' }));
    expect(band()).toBeNull();
  });
});

describe('the browser that started the plan, by the mark it kept', () => {
  const started = () => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));

  test('has the band as soon as the plan loads, and the server\'s answer then stands', async () => {
    started();
    let answer;
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => new Promise((resolve) => { answer = resolve; }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(band()).not.toBeNull();
    await waitFor(() => expect(typeof answer).toBe('function'));
    await act(async () => { answer({ ok: true, status: 200, json: () => Promise.resolve(me(false)) }); });
    await waitFor(() => expect(band()).toBeNull());
    const kept = JSON.parse(window.localStorage.getItem(KEY));
    expect(kept).toMatchObject({ guestToken: HOST, name: 'Sam', status: 'in' });
    expect(kept).not.toHaveProperty('host');
  });

  test('keeps the mark while the server says host, through a changed answer too', async () => {
    asHost();
    mount({
      '': () => reply(200, WEB_PLAN),
      '/me': () => reply(200, me(true)),
      '/rsvp': () => reply(200, { guestToken: HOST, status: 'out' }),
    });
    await waitFor(() => expect(band()).not.toBeNull());
    expect(JSON.parse(window.localStorage.getItem(KEY)).host).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: "Can't make it" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)).status).toBe('out'));
    expect(JSON.parse(window.localStorage.getItem(KEY)).host).toBe(true);
    expect(band()).not.toBeNull();
  });
});

describe('the page-view question on the guest page', () => {
  const ConsentBanner = require('../components/ConsentBanner').default;
  const { consentBarHeld } = require('../lib/consentBarHold');
  const question = () => screen.queryByRole('dialog', { name: 'Analytics choice' });
  const withBar = (routes) => {
    render(React.createElement(ConsentBanner));
    return mount(routes);
  };

  test('is not put to the plan\'s host, and no answer is recorded for them', async () => {
    asHost();
    withBar({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    await waitFor(() => expect(question()).toBeNull());
    expect(consentBarHeld()).toBe(true);
    expect(window.localStorage.getItem('flock_analytics_consent')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--cb-height')).toBe('');
  });

  test('is never on screen for the browser that started the plan, from the first paint', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
    const seen = [];
    const watch = new MutationObserver(() => { if (question()) seen.push(true); });
    watch.observe(document.body, { childList: true, subtree: true });
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    render(React.createElement(ConsentBanner));
    expect(question()).toBeNull();
    await waitFor(() => expect(band()).not.toBeNull());
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await act(async () => { await Promise.resolve(); });
    watch.disconnect();
    expect(seen).toEqual([]);
    expect(question()).toBeNull();
  });

  test('is put to a guest who has answered, and waits for one who has not', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
    const first = withBar({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(false, 'Riley')) });
    expect(question()).not.toBeNull();
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await screen.findByText('Riley');
    await act(async () => { await Promise.resolve(); });
    expect(question()).not.toBeNull();
    expect(consentBarHeld()).toBe(false);
    expect(question().querySelector('.cb-copy').textContent).toMatch(/^Can we count anonymous page views/);
    first.unmount();

    window.localStorage.clear();
    mount({ '': () => reply(200, WEB_PLAN) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    // Nobody has answered here yet, so the question stays off the answer buttons.
    expect(question()).toBeNull();
    expect(consentBarHeld()).toBe(true);
    expect(window.localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('waits through the visit a guest answers in, so it never lands on the vote', async () => {
    withBar({
      '': () => reply(200, WEB_PLAN),
      '/rsvp': () => reply(200, { guestToken: OTHER, status: 'in' }),
      '/me': () => reply(200, me(false, 'Riley')),
    });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(question()).toBeNull();
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)).guestToken).toBe(OTHER));
    await act(async () => { await Promise.resolve(); });
    expect(question()).toBeNull();
    expect(consentBarHeld()).toBe(true);
    expect(window.localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('is put to anybody once the plan is over, answered or not', async () => {
    withBar({ '': () => reply(200, { ...WEB_PLAN, flock: { ...WEB_PLAN.flock, status: 'cancelled' } }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(consentBarHeld()).toBe(false));
    await waitFor(() => expect(question()).not.toBeNull());
  });

  test('comes back once the server says this browser is not the host', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
    withBar({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(false)) });
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    await waitFor(() => expect(question()).not.toBeNull());
  });

  // The boot holds it for any link with a token (index.js), and the page lets it go.
  const { holdConsentBar } = require('../lib/consentBarHold');

  test('waits while the plan is still loading', async () => {
    holdConsentBar(true);
    withBar({ '': () => new Promise(() => {}) });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('status').textContent).toBe('Loading the plan.');
    expect(consentBarHeld()).toBe(true);
    expect(question()).toBeNull();
  });

  test.each([
    ['a link that has closed', () => reply(404, {}), 'This invite has closed'],
    ['a link the server cannot read', () => reply(400, {}), "That link isn't complete"],
    ['a plan that did not load', () => reply(500, {}), "We couldn't load this invite"],
    ['a network that is asking too often', () => reply(429, {}), 'Too many tries from here'],
  ])('is put to anybody on %s, where there is nothing to answer', async (_label, answer, title) => {
    holdConsentBar(true);
    withBar({ '': answer });
    await screen.findByRole('heading', { level: 1, name: title });
    await waitFor(() => expect(consentBarHeld()).toBe(false));
    await waitFor(() => expect(question()).not.toBeNull());
    expect(window.localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('is put to the browser that started the plan too, once its link has closed', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
    holdConsentBar(true);
    withBar({ '': () => reply(404, {}) });
    await screen.findByRole('heading', { level: 1, name: 'This invite has closed' });
    await waitFor(() => expect(question()).not.toBeNull());
  });

  test.each(['/i', '/i/', '/w', '/w/'])('is put to anybody on %s, a path with no token on it', async (at) => {
    window.location.pathname = at;
    withBar({});
    await screen.findByRole('heading', { level: 1, name: "That link isn't complete" });
    expect(consentBarHeld()).toBe(false);
    expect(question()).not.toBeNull();
    expect(calls).toEqual([]);
  });

  test('is put to a guest the plan has no room for, and still waits on a plan with room', async () => {
    const first = withBar({ '': () => reply(200, { ...WEB_PLAN, guestsFull: true }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    expect(screen.queryByRole('button', { name: "I'm in" })).toBeNull();
    await waitFor(() => expect(consentBarHeld()).toBe(false));
    await waitFor(() => expect(question()).not.toBeNull());
    first.unmount();

    mount({ '': () => reply(200, { ...WEB_PLAN, full: true }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    // No room for a new account is not the guest list: the answer buttons are still there.
    expect(screen.getByRole('button', { name: "I'm in" })).toBeTruthy();
    expect(consentBarHeld()).toBe(true);
    expect(question()).toBeNull();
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

describe('the handoff a button starts', () => {
  const stashed = () => JSON.parse(window.localStorage.getItem('flock_pending_invite'));

  test('is marked as a keep from the host\'s button', async () => {
    asHost();
    mount({ '': () => reply(200, WEB_PLAN), '/me': () => reply(200, me(true)) });
    await waitFor(() => expect(band()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Keep this plan with an account' }));
    expect(stashed().keep).toBe(true);
  });

  test('carries no such mark from an invited guest\'s Join or Sign in and join', async () => {
    const plan = { ...WEB_PLAN, host: 'Maya', unclaimed: false, people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }] };
    mount({ '': () => reply(200, plan) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    fireEvent.click(screen.getByRole('button', { name: 'Join "Dinner Friday"' }));
    expect(assign).toHaveBeenLastCalledWith('/signup');
    expect(Object.keys(stashed()).sort()).toEqual(['at', 'flockName', 'guestToken', 'token']);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in and join' }));
    expect(assign).toHaveBeenLastCalledWith('/app');
    expect(stashed()).not.toHaveProperty('keep');
  });
});

describe('a plan kept in the app, reopened on its /w/ link', () => {
  const KEPT = { ...WEB_PLAN, unclaimed: false, people: [{ name: 'Sam', rsvp: 'in', kind: 'member' }] };
  const NOTE = 'You joined this plan in the app, so your answer and the chat are there now.';
  const joinedInApp = () => reply(403, { code: 'JOINED_IN_APP', error: 'Joined.' });
  const said = () => document.body.textContent.split(NOTE).length - 1;
  const started = () => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
  const isTheStartersPage = () => {
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Your plan');
    expect(band()).toBeNull();
    expect(document.querySelector('.gi-join')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Get in the chat' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Or just answer' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Your answer' })).toBeNull();
    expect(screen.queryByLabelText('Your first name')).toBeNull();
    expect(said()).toBe(1);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sign in and open it']);
    expect(document.body.textContent).not.toMatch(/invited you to|Answer above first/);
  };
  const isEveryoneElsesPage = () => {
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to');
    expect(screen.getByRole('heading', { name: 'Get in the chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join "Dinner Friday"' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in and join' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Or just answer' })).toBeTruthy();
    expect(screen.getByLabelText('Your first name')).toBeTruthy();
    expect(screen.getByRole('button', { name: "I'm in" })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in and open it' })).toBeNull();
    expect(document.querySelector('.gi-notice')).toBeNull();
  };

  beforeEach(() => {
    window.location = { href: WEB_LINK, origin: 'https://flockcorp.com', pathname: `/w/${TOKEN}`, search: '', hash: '', assign };
  });

  test('the browser that started it reads Your plan, with no join, no name to give and the app to open', async () => {
    started();
    mount({ '': () => reply(200, KEPT), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    // The retired identity goes and the starter's mark stays.
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY))).toEqual({ host: true }));
    isTheStartersPage();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in and open it' }));
    expect(assign).toHaveBeenCalledWith('/app');
    const stash = JSON.parse(window.localStorage.getItem('flock_pending_invite'));
    expect(stash).toMatchObject({ token: TOKEN, flockName: 'Dinner Friday', guestToken: null });
    expect(stash).not.toHaveProperty('keep');
  });

  test('reads the same from the first paint, before /me has answered', async () => {
    started();
    mount({ '': () => reply(200, KEPT), '/me': () => new Promise(() => {}) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    isTheStartersPage();
  });

  test('reads the same on every later visit, by the mark alone and with nothing asked of /me', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ host: true }));
    mount({ '': () => reply(200, KEPT), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await act(async () => { await Promise.resolve(); });
    isTheStartersPage();
    expect(calls.map((c) => c.route)).toEqual(['']);
    expect(JSON.parse(window.localStorage.getItem(KEY))).toEqual({ host: true });
  });

  test('goes back to the ordinary page when the server says this browser is not the host', async () => {
    started();
    mount({ '': () => reply(200, KEPT), '/me': () => reply(200, me(false)) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to'));
    expect(screen.getByRole('heading', { name: 'Get in the chat' })).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(KEY))).not.toHaveProperty('host');
  });

  test('any other browser sees the page it always did', async () => {
    mount({ '': () => reply(200, KEPT) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    isEveryoneElsesPage();
    expect(said()).toBe(0);
    expect(calls.map((c) => c.route)).toEqual(['']);
  });

  test('a guest who joined in the app is told so with the app to open and no second way in, and is not marked as the starter', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
    mount({ '': () => reply(200, KEPT), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(said()).toBe(1));
    // Still somebody else's plan, and nothing left to join or answer here.
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to');
    expect(band()).toBeNull();
    expect(document.querySelector('.gi-join')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Get in the chat' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Or just answer' })).toBeNull();
    expect(screen.queryByLabelText('Your first name')).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sign in and open it']);
    expect(document.body.textContent).not.toMatch(/Answer above first/);
    expect(JSON.parse(window.localStorage.getItem(KEY))).toEqual({ guestToken: OTHER, name: 'Riley', status: 'in', joined: true });
  });

  test('that guest\'s next visit asks /me again and says the same', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: OTHER, name: 'Riley', status: 'in' }));
    const first = mount({ '': () => reply(200, KEPT), '/me': joinedInApp });
    await waitFor(() => expect(said()).toBe(1));
    first.unmount();
    mount({ '': () => reply(200, KEPT), '/me': joinedInApp });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await act(async () => { await Promise.resolve(); });
    expect(said()).toBe(1);
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Sam invited you to');
    expect(document.querySelector('.gi-join')).toBeNull();
    expect(document.querySelector('form')).toBeNull();
    expect(calls.map((c) => c.route)).toEqual(['', '/me']);
  });

  test('the starter keeps the starter\'s page when the server says that account has left', async () => {
    started();
    mount({ '': () => reply(200, KEPT), '/me': () => reply(403, { code: 'LEFT_IN_APP', error: 'Left.' }) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY))).toEqual({ host: true }));
    isTheStartersPage();
  });

  test('the page-view question is put to the starter again once the plan is kept', async () => {
    const ConsentBanner = require('../components/ConsentBanner').default;
    const { consentBarHeld } = require('../lib/consentBarHold');
    window.localStorage.setItem(KEY, JSON.stringify({ host: true }));
    render(React.createElement(ConsentBanner));
    mount({ '': () => reply(200, KEPT) });
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(consentBarHeld()).toBe(false));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Analytics choice' })).not.toBeNull());
  });

  test('a kept plan that is over says so and offers nothing', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ host: true }));
    mount({ '': () => reply(200, { ...KEPT, flock: { ...KEPT.flock, status: 'cancelled' } }) });
    await screen.findByText('This plan was called off.');
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Your plan');
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(said()).toBe(0);
  });
});
