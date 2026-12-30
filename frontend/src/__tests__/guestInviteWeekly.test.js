/**
 * The guest page of a plan that comes round every week, the same page once a plan is over, and the
 * way either one gets into a calendar.
 */

const React = require('react');
const { render, cleanup, screen, fireEvent, waitFor, within, act } = require('@testing-library/react');

// Built, never written out.
const TOKEN = 'c'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const HOST = uuid('3');
const RILEY = uuid('6');
const KEY = `flock_guest_${TOKEN}`;
const LINK = `https://flockcorp.com/w/${TOKEN}`;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const daysAway = (n, hour = 19) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const label = (d) => d.toLocaleDateString('en-US', {
  weekday: 'long', month: 'short', day: 'numeric',
  ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
});
const everyWeek = (d) => ({ day: d.getDay(), time: '19:00' });

// The page offers no repeat for New Year's Eve.
const SOON = daysAway(5).getMonth() === 11 && daysAway(5).getDate() === 31 ? 4 : 5;
const COMING = daysAway(SOON);
const LAST = daysAway(daysAway(-2).getMonth() === 11 && daysAway(-2).getDate() === 31 ? -3 : -2);
const THIS = daysAway(SOON);

const page = (flock = {}, over = {}) => ({
  flock: { name: 'Trivia team', when: COMING.toISOString(), status: 'planning', chosenVenue: null, weekly: null, ...flock },
  host: 'Sam',
  unclaimed: true,
  going: 1,
  full: false,
  guestsFull: false,
  people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }],
  venues: [],
  budget: null,
  reconfirm: null,
  ...over,
});
const me = (isHost, name, status = 'in') => ({ name, status, isHost, reconfirmed: false, reconfirm: null, budget: null });
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

const realLocation = window.location;
const realShare = Object.getOwnPropertyDescriptor(window.navigator, 'share');
const realAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent');
let calls;

const GuestInvite = require('../website/GuestInvite').default;

const mount = (routes) => {
  calls = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    calls.push({ route, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return routes[route] ? routes[route]() : reply(404, {});
  });
  return render(React.createElement(GuestInvite));
};
const sent = (route) => calls.filter((c) => c.route === route).map((c) => c.body);
const stored = () => JSON.parse(window.localStorage.getItem(KEY));
const asHost = () => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: HOST, name: 'Sam', status: 'in', host: true }));
const asRiley = (over = {}) => window.localStorage.setItem(KEY, JSON.stringify({ guestToken: RILEY, name: 'Riley', status: 'in', ...over }));
const band = () => screen.queryByRole('region', { name: 'Send this link to your group' });
const repeat = () => screen.queryByRole('switch');
const calendar = () => screen.queryByRole('link', { name: 'Add to calendar' });
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Trivia team' });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete window.location;
  window.location = { href: LINK, origin: 'https://flockcorp.com', pathname: `/w/${TOKEN}`, search: '', hash: '', assign: jest.fn() };
  delete window.navigator.share;
});

afterEach(() => {
  window.location = realLocation;
  if (realShare) Object.defineProperty(window.navigator, 'share', realShare); else delete window.navigator.share;
  if (realAgent) Object.defineProperty(window.navigator, 'userAgent', realAgent); else delete window.navigator.userAgent;
});

describe('the host says a plan is on every week', () => {
  test('one switch in the host band, named for the day the plan is on', async () => {
    asHost();
    mount({ '': () => reply(200, page()), '/me': () => reply(200, me(true, 'Sam')) });
    await loaded();
    expect(repeat()).toHaveAccessibleName(`Repeat every ${DAYS[COMING.getDay()]}`);
    expect(repeat()).toHaveAttribute('aria-checked', 'false');
    expect(band()).toContainElement(repeat());
  });

  test('switching it on saves the zone this browser is on, and the page then speaks of every week', async () => {
    asHost();
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    let weekly = null;
    mount({
      '': () => reply(200, page({ weekly })),
      '/me': () => reply(200, me(true, 'Sam')),
      '/weekly': () => { weekly = everyWeek(COMING); return reply(200, { weekly }); },
    });
    await loaded();
    fireEvent.click(repeat());
    expect(repeat()).toHaveAttribute('aria-checked', 'true');
    await screen.findByText(`This link is good for every ${DAYS[COMING.getDay()]} now. Everybody answers again each week.`);
    expect(sent('/weekly')).toEqual([{ guestToken: HOST, weekly: true, zone: ZONE }]);
    expect(repeat()).toHaveAttribute('aria-checked', 'true');
    expect(document.querySelector('.gi-facts').textContent).toMatch(/, every\sweek/);
    // An account keeps one date.
    expect(screen.queryByRole('button', { name: 'Keep this plan with an account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(share).toHaveBeenCalledWith({
      title: 'Trivia team',
      text: `Trivia team, every ${DAYS[COMING.getDay()]} at 7 PM. Say if you're in, no app needed.`,
      url: LINK,
    });
  });

  test('at midnight it is on the day that ends, on the switch, in its line and in what is shared', async () => {
    asHost();
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    // The midnight that ends a day is 0:00 of the next, and the server's clock says that day.
    const end = daysAway(SOON + 1, 0);
    const day = DAYS[daysAway(SOON).getDay()];
    let weekly = null;
    mount({
      '': () => reply(200, page({ when: end.toISOString(), weekly })),
      '/me': () => reply(200, me(true, 'Sam')),
      '/weekly': () => { weekly = { day: end.getDay(), time: '00:00' }; return reply(200, { weekly }); },
    });
    await loaded();
    expect(document.querySelector('.gi-facts').textContent).toContain(`${label(daysAway(SOON))}\u00a0\u00b7 Midnight`);
    expect(repeat()).toHaveAccessibleName(`Repeat every ${day}`);
    fireEvent.click(repeat());
    await screen.findByText(`This link is good for every ${day} now. Everybody answers again each week.`);
    expect(repeat()).toHaveAccessibleName(`Repeat every ${day}`);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(share.mock.calls[0][0].text).toBe(`Trivia team, every ${day} at midnight. Say if you're in, no app needed.`);
  });

  test('switching it off says which date the plan is on, and offers the account again', async () => {
    asHost();
    let weekly = everyWeek(COMING);
    mount({
      '': () => reply(200, page({ weekly })),
      '/me': () => reply(200, me(true, 'Sam')),
      '/weekly': () => { weekly = null; return reply(200, { weekly }); },
    });
    await loaded();
    expect(repeat()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(repeat());
    await screen.findByText(`On ${label(COMING)} only.`);
    expect(sent('/weekly')).toEqual([{ guestToken: HOST, weekly: false }]);
    expect(repeat()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Keep this plan with an account' })).toBeInTheDocument();
    expect(document.querySelector('.gi-facts').textContent).not.toMatch(/every\sweek/);
  });

  test('a save that failed puts the switch back and says so', async () => {
    asHost();
    mount({
      '': () => reply(200, page()),
      '/me': () => reply(200, me(true, 'Sam')),
      '/weekly': () => reply(500, {}),
    });
    await loaded();
    fireEvent.click(repeat());
    await waitFor(() => expect(within(band()).getByRole('alert').textContent).not.toBe(''));
    expect(repeat()).toHaveAttribute('aria-checked', 'false');
  });

  test('a second tap while the first is still saving sends nothing', async () => {
    asHost();
    let answer;
    let weekly = null;
    mount({
      '': () => reply(200, page({ weekly })),
      '/me': () => reply(200, me(true, 'Sam')),
      '/weekly': () => new Promise((resolve) => { answer = resolve; }),
    });
    await loaded();
    fireEvent.click(repeat());
    fireEvent.click(repeat());
    expect(sent('/weekly')).toHaveLength(1);
    weekly = everyWeek(COMING);
    await act(async () => { answer({ ok: true, status: 200, json: () => Promise.resolve({ weekly }) }); });
    expect(repeat()).toHaveAttribute('aria-checked', 'true');
  });

  test('no switch for a guest, for a plan with no time, or from a server that does not know of it', async () => {
    asRiley({ when: COMING.toISOString() });
    const { unmount } = mount({ '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(repeat()).toBeNull();
    unmount();

    for (const flock of [{ when: null }, { weekly: undefined }]) {
      asHost();
      const view = mount({ '': () => reply(200, page(flock)), '/me': () => reply(200, me(true, 'Sam')) });
      await loaded();
      expect(band()).toBeInTheDocument();
      expect(repeat()).toBeNull();
      view.unmount();
    }
  });
});

describe('somebody back for the next week', () => {
  test('is asked about the new date in one tap, with last week\'s answer and vote put away', async () => {
    asRiley({ when: LAST.toISOString(), vote: 'The Vault' });
    let status = 'none';
    mount({
      '': () => reply(200, page(
        { when: THIS.toISOString(), weekly: everyWeek(THIS) },
        { venues: [{ name: 'The Vault', votes: 0 }, { name: 'Bolete', votes: 0 }], people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }, { name: 'Riley', rsvp: status, kind: 'guest' }] },
      )),
      '/me': () => reply(200, me(false, 'Riley', status)),
      '/rsvp': () => { status = 'in'; return reply(200, { guestToken: RILEY, status: 'in' }); },
    });
    await loaded();
    const question = await screen.findByText(`Are you in for ${label(THIS)}?`);
    expect(document.body.textContent).not.toMatch(/The time is now/);
    const box = question.closest('.gi-notice');
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(["I'm in", "Can't make it"]);
    await waitFor(() => expect(stored()).not.toHaveProperty('vote'));
    expect(stored()).not.toHaveProperty('status');

    fireEvent.click(box.querySelector('button'));
    await waitFor(() => expect(screen.queryByText(`Are you in for ${label(THIS)}?`)).toBeNull());
    expect(sent('/rsvp')).toEqual([expect.objectContaining({ guestToken: RILEY, name: 'Riley', status: 'in' })]);
    await waitFor(() => expect(stored()).toMatchObject({ guestToken: RILEY, status: 'in', when: THIS.toISOString() }));
    expect(stored()).not.toHaveProperty('vote');
  });

  test('asks before the server has said anything, from the date kept with the answer', async () => {
    asRiley({ when: LAST.toISOString() });
    mount({ '': () => reply(200, page({ when: THIS.toISOString(), weekly: everyWeek(THIS) })), '/me': () => new Promise(() => {}) });
    await loaded();
    expect(screen.getByText(`Are you in for ${label(THIS)}?`)).toBeInTheDocument();
  });

  test('is not put the page-view question on that visit: not while it loads, and not over the vote', async () => {
    const ConsentBanner = require('../components/ConsentBanner').default;
    const question = () => screen.queryByRole('dialog', { name: 'Analytics choice' });
    asRiley({ when: LAST.toISOString() });
    let status = 'none';
    render(React.createElement(ConsentBanner));
    mount({
      '': () => reply(200, page({ when: THIS.toISOString(), weekly: everyWeek(THIS) })),
      '/me': () => reply(200, me(false, 'Riley', status)),
      '/rsvp': () => { status = 'in'; return reply(200, { guestToken: RILEY, status: 'in' }); },
    });
    expect(question()).toBeNull();
    fireEvent.click(within((await screen.findByText(/^Are you in for/)).closest('.gi-notice')).getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(stored()).toMatchObject({ status: 'in', when: THIS.toISOString() }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/^Are you in for/)).toBeNull();
    expect(question()).toBeNull();
  });

  test('a plan that is on once and was moved still says the new time', async () => {
    asRiley({ when: LAST.toISOString() });
    mount({ '': () => reply(200, page({ when: THIS.toISOString() })), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(screen.getByText(new RegExp(`^The time is now ${label(THIS)}`))).toBeInTheDocument();
    expect(screen.queryByText(/^Are you in for/)).toBeNull();
  });

  test('an answer already given for this week is not asked for again', async () => {
    asRiley({ when: THIS.toISOString() });
    mount({ '': () => reply(200, page({ when: THIS.toISOString(), weekly: everyWeek(THIS) })), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    await waitFor(() => expect(sent('/me')).toHaveLength(1));
    expect(screen.queryByText(/^Are you in for/)).toBeNull();
  });
});

describe('a plan whose time has gone', () => {
  const next = (when, where) => `/start#${new URLSearchParams({
    plan: 'Trivia team', on: DAYS[when.getDay()].slice(0, 3).toLowerCase(), at: '19:00', ...(where ? { where } : {}),
  })}`;
  const again = () => screen.queryByRole('link', { name: 'Plan the next one' });

  test('one nobody locked in is over, not called off, and the same plan again is one tap', async () => {
    mount({ '': () => reply(200, page({ when: LAST.toISOString(), status: 'cancelled', chosenVenue: 'Bolete' })) });
    await loaded();
    expect(screen.getByText('This plan is over.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/called off/);
    expect(again()).toHaveAttribute('href', next(LAST, 'Bolete'));
  });

  test('one that was locked in already happened', async () => {
    mount({ '': () => reply(200, page({ when: LAST.toISOString(), status: 'completed' })) });
    await loaded();
    expect(screen.getByText('This one already happened.')).toBeInTheDocument();
    expect(again()).toHaveAttribute('href', next(LAST));
  });

  test('one cancelled ahead of its time was called off, and is not offered again', async () => {
    mount({ '': () => reply(200, page({ status: 'cancelled' })) });
    await loaded();
    expect(screen.getByText('This plan was called off.')).toBeInTheDocument();
    expect(again()).toBeNull();
  });

  test('one its host cancels just after its start was called off too', async () => {
    mount({ '': () => reply(200, page({ when: new Date(Date.now() - 15 * 60 * 1000).toISOString(), status: 'cancelled' })) });
    await loaded();
    expect(screen.getByText('This plan was called off.')).toBeInTheDocument();
    expect(again()).toBeNull();
  });

  test('one for New Year\'s Eve is not offered again for the next week', async () => {
    const eve = new Date(new Date().getFullYear() - 1, 11, 31, 20);
    mount({ '': () => reply(200, page({ name: "New Year's Eve", when: eve.toISOString(), status: 'completed' })) });
    await screen.findByText('This one already happened.');
    expect(again()).toBeNull();
    expect(screen.getByText('Got a plan of your own?')).toBeInTheDocument();
  });

  test('one that starts early on New Year\'s Eve is open past midnight, and over by the morning', async () => {
    jest.useFakeTimers('modern');
    try {
      const at = async (now, start) => {
        jest.setSystemTime(now);
        mount({ '': () => reply(200, page({ when: start.toISOString() })) });
        await loaded();
        const over = !!screen.queryByText('This plan is over.');
        cleanup();
        return over;
      };
      const dinner = new Date(2026, 11, 31, 17);
      expect(await at(new Date(2027, 0, 1, 0, 30), dinner)).toBe(false);
      expect(await at(new Date(2027, 0, 1, 3, 30), dinner)).toBe(true);
      // Some parties go on from noon to midnight.
      expect(await at(new Date(2026, 11, 31, 23, 30), new Date(2026, 11, 31, 12))).toBe(false);
      // Any other night, and a brunch that day, last six hours.
      expect(await at(new Date(2026, 11, 30, 23, 30), new Date(2026, 11, 30, 17))).toBe(true);
      expect(await at(new Date(2026, 11, 31, 20), new Date(2026, 11, 31, 11))).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a plan still ahead has no such offer', async () => {
    mount({ '': () => reply(200, page()) });
    await loaded();
    expect(again()).toBeNull();
  });
});

describe('Add to calendar', () => {
  test('is there for the host and for a guest who is in', async () => {
    asHost();
    const { unmount } = mount({ '': () => reply(200, page()), '/me': () => reply(200, me(true, 'Sam')) });
    await loaded();
    expect(calendar().getAttribute('href')).toMatch(new RegExp(`/api/guest/${TOKEN}/calendar$`));
    unmount();

    asRiley({ when: COMING.toISOString() });
    mount({ '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(calendar()).not.toBeNull();
  });

  test('is not there before an answer, after a no, with no time set, or once the plan is over', async () => {
    const { unmount } = mount({ '': () => reply(200, page()) });
    await loaded();
    expect(calendar()).toBeNull();
    unmount();

    for (const [kept, flock] of [
      [{ status: 'out', when: COMING.toISOString() }, {}],
      [{ when: null }, { when: null }],
      [{ when: LAST.toISOString() }, { when: LAST.toISOString(), status: 'cancelled' }],
    ]) {
      asRiley(kept);
      const view = mount({ '': () => reply(200, page(flock)), '/me': () => reply(200, me(false, 'Riley', kept.status || 'in')) });
      await loaded();
      expect(calendar()).toBeNull();
      view.unmount();
    }
  });

  test('is not there inside an app whose browser cannot hand a file to the phone', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 400.0.0.0',
    });
    asRiley({ when: COMING.toISOString() });
    mount({ '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(calendar()).toBeNull();
  });
});

describe('the card a chat app shows for the link', () => {
  const { describe: card } = require('../../api/invite-preview');

  test('a weekly plan is named by its day and hour, never by one date', () => {
    const copy = card(page({ weekly: { day: 2, time: '19:30' }, chosenVenue: 'Bolete' }));
    expect(copy.title).toBe('Sam invited you to Trivia team at Bolete');
    expect(copy.description).toMatch(/^Every Tuesday at 7:30 PM/);
    expect(copy.card.when).toBe('Every Tuesday at 7:30 PM');
  });

  test('noon and midnight are said as words, and midnight ends the day before it', () => {
    const when = (flock) => card(page(flock)).card.when;
    expect(when({ weekly: { day: 5, time: '00:00' } })).toBe('Every Thursday at midnight');
    expect(when({ weekly: { day: 0, time: '00:00' } })).toBe('Every Saturday at midnight');
    expect(when({ weekly: { day: 6, time: '12:00' } })).toBe('Every Saturday at noon');
    jest.useFakeTimers('modern');
    try {
      jest.setSystemTime(new Date('2026-12-25T15:00:00Z'));
      expect(when({ when: '2027-01-01T05:00:00Z', weekly: null })).toBe('Thu, Dec 31 at midnight EST');
      expect(when({ when: '2026-12-31T17:00:00Z', weekly: null })).toBe('Thu, Dec 31 at noon EST');
      // That evening is the next day, and the next year, in London.
      expect(when({ when: '2027-01-01T01:00:00Z', weekly: null })).toBe('Thu, Dec 31 at 8:00 PM EST');
      expect(when({ when: '2027-01-01T06:00:00Z', weekly: null })).toBe('Fri, Jan 1, 2027 at 1:00 AM EST');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a broken weekly field falls back to the date', () => {
    for (const weekly of [{ day: 9, time: '19:30' }, { day: 2, time: '25:00' }, { day: 2 }, 'tuesday']) {
      expect(card(page({ weekly })).card.when).not.toMatch(/^Every/);
    }
  });

  test('past its time a plan nobody locked in is over, and ahead of it one is called off', () => {
    const over = card(page({ when: LAST.toISOString(), status: 'cancelled' }));
    expect(over.title).toBe('Trivia team is over');
    expect(over.description).toMatch(/^It was .+\. Answers and votes are closed\.$/);
    expect(card(page({ status: 'cancelled' })).title).toBe('Trivia team was called off');
    const justNow = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    expect(card(page({ when: justNow, status: 'cancelled' })).title).toBe('Trivia team was called off');
    expect(card(page({ when: LAST.toISOString(), status: 'completed' })).title).toBe('Trivia team already happened');
  });
});
