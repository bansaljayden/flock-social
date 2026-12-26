/** An invite left open in a tab: coming back to it shows the plan as it is now. */
const React = require('react');
const { render, screen, fireEvent, waitFor, act } = require('@testing-library/react');

const TOKEN = 'AbCdEfGhJkLmNpQrStUvWxYz';
const KEY = `flock_guest_${TOKEN}`;
const ME = { guestToken: '11111111-2222-4333-8444-555555555555', name: 'Sam', status: 'in' };
const PLAN = {
  flock: { name: 'Friday Night Out', when: null, status: 'planning', chosenVenue: null },
  host: 'Maya',
  going: 1,
  people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }],
  venues: [{ venue_name: 'Kome', votes: 2 }],
  budget: null,
  reconfirm: null,
};
const MOVED = { ...PLAN, flock: { ...PLAN.flock, name: 'Saturday Night Out' } };
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

describe('GuestInvite: somebody coming back to the tab', () => {
  const GuestInvite = require('../website/GuestInvite').default;
  let now;
  let asked;

  const mount = (preview, me = () => reply(200, { status: 'in' })) => {
    window.history.pushState({}, '', `/i/${TOKEN}`);
    asked = { preview: 0, me: 0 };
    global.fetch = jest.fn((url) => {
      if (/\/me$/.test(url)) { asked.me += 1; return me(asked.me); }
      asked.preview += 1;
      return preview(asked.preview);
    });
    return render(React.createElement(GuestInvite));
  };
  const comeBackAfter = async (ms, how = () => document.dispatchEvent(new Event('visibilitychange'))) => {
    now += ms;
    await act(async () => { how(); await Promise.resolve(); });
  };
  const title = async (name) => {
    const heading = await screen.findByRole('heading', { level: 1, name });
    // The page listens for a return only once this render's effects have run.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return heading;
  };

  beforeEach(() => {
    window.localStorage.clear();
    now = 1800000000000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  test('after a minute away the plan is read again, and what moved is shown', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : MOVED));
    await title(/friday night out/i);
    await comeBackAfter(61000);
    await title(/saturday night out/i);
    expect(asked.preview).toBe(2);
  });

  test('what moved is shown on a page the browser translates too', async () => {
    // A translator puts its own element in place of every text on the page.
    const translate = () => {
      const walk = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
      const texts = [];
      while (walk.nextNode()) texts.push(walk.currentNode);
      texts.filter((t) => t.data.trim()).forEach((t) => {
        const font = document.createElement('font');
        font.textContent = `(${t.data})`;
        t.replaceWith(font);
      });
    };
    const at = (hour, votes) => ({ ...PLAN, flock: { ...PLAN.flock, when: new Date(2027, 0, 15, hour).toISOString() }, venues: [{ venue_name: 'Kome', votes }] });
    mount((n) => reply(200, n === 1 ? at(19, 1) : at(21, 2)));
    await title(/friday night out/i);
    translate();
    expect(document.querySelector('.gi-venue-count').textContent).toBe('(1 vote)');
    await comeBackAfter(61000);
    await waitFor(() => expect(document.querySelector('.gi-venue-count').textContent).toBe('2 votes'));
    expect(document.querySelector('.gi-facts').textContent).toMatch(/9:00/);
    expect(document.querySelector('.gi-facts').textContent).not.toMatch(/7:00/);
  });

  test('a page brought back whole by the Back button is read again too', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : MOVED));
    await title(/friday night out/i);
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    await comeBackAfter(61000, () => window.dispatchEvent(restored));
    await title(/saturday night out/i);
  });

  test('a glance at another app sends nothing', async () => {
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    await comeBackAfter(3000);
    expect(asked.preview).toBe(1);
  });

  test('their own answer is asked about again, since the budget may have settled meanwhile', async () => {
    window.localStorage.setItem(KEY, JSON.stringify(ME));
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    await waitFor(() => expect(asked.me).toBe(1));
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); }); // and that answer is in
    await comeBackAfter(61000);
    await waitFor(() => expect(asked.me).toBe(2));
  });

  test('a read that fails on the way back leaves the plan up', async () => {
    mount((n) => (n === 1 ? reply(200, PLAN) : reply(503, {})));
    await title(/friday night out/i);
    await comeBackAfter(61000);
    await waitFor(() => expect(asked.preview).toBe(2));
    expect(screen.getByRole('heading', { level: 1, name: /friday night out/i })).toBeInTheDocument();
  });

  describe('a plan whose time moved after they answered', () => {
    const OLD = '2027-02-06T23:00:00.000Z';
    const NEW = '2027-02-07T23:00:00.000Z';
    const at = (when) => ({ ...PLAN, flock: { ...PLAN.flock, when } });
    const stored = () => JSON.parse(window.localStorage.getItem(KEY));

    test('says the new time, and one tap answers to it', async () => {
      window.localStorage.setItem(KEY, JSON.stringify({ ...ME, when: OLD }));
      mount(() => reply(200, at(NEW)));
      await title(/friday night out/i);
      expect(screen.getByText(/^The time is now /)).toBeInTheDocument();
      const previews = global.fetch;
      global.fetch = jest.fn((url, opts) => (/\/rsvp$/.test(url)
        ? reply(200, { guestToken: ME.guestToken, status: JSON.parse(opts.body).status }) : previews(url, opts)));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'That works' })); });
      await waitFor(() => expect(screen.queryByText(/^The time is now /)).toBeNull());
      const sent = global.fetch.mock.calls.find(([url]) => /\/rsvp$/.test(url));
      expect(JSON.parse(sent[1].body)).toMatchObject({ name: 'Sam', status: 'in', guestToken: ME.guestToken });
      expect(stored().when).toBe(NEW);
    });

    test.each([
      ['the time they answered to', { ...ME, when: OLD }, OLD],
      ['the same moment written another way', { ...ME, when: '2027-02-06T18:00:00-05:00' }, OLD],
      ['an answer from before the time was kept', ME, NEW],
      ['a plan that never had a time', { ...ME, when: null }, null],
    ])('says nothing for %s', async (_, held, when) => {
      window.localStorage.setItem(KEY, JSON.stringify(held));
      mount(() => reply(200, at(when)));
      await title(/friday night out/i);
      expect(screen.queryByText(/^The time is now /)).toBeNull();
    });
  });

  test('a link closed while they were away says so', async () => {
    const { container } = mount((n) => (n === 1 ? reply(200, PLAN) : reply(404, {})));
    await title(/friday night out/i);
    await comeBackAfter(61000);
    await waitFor(() => expect(container.textContent).toMatch(/this invite has closed/i));
  });

  test('a page that could not load gets another try as soon as they are back', async () => {
    const { container } = mount((n) => (n === 1 ? reply(503, {}) : reply(200, PLAN)));
    await waitFor(() => expect(container.textContent).toMatch(/couldn't load this invite/i));
    await comeBackAfter(5000);
    await title(/friday night out/i);
  });

  test('a half-typed name survives the read', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : MOVED));
    await title(/friday night out/i);
    fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Jor' } });
    await comeBackAfter(61000);
    await title(/saturday night out/i);
    expect(screen.getByLabelText(/your first name/i)).toHaveValue('Jor');
  });
});

describe('GuestInvite: a page left open while the group answers and votes', () => {
  const GuestInvite = require('../website/GuestInvite').default;
  const LATER = {
    ...PLAN,
    going: 2,
    people: [...PLAN.people, { name: 'Priya', rsvp: 'in', kind: 'guest' }],
    venues: [{ venue_name: 'Kome', votes: 5 }, { venue_name: 'Bar Luca', votes: 1 }],
  };
  let now;
  let asked;
  let unmount;

  const mount = (preview, me = () => reply(200, { status: 'in' })) => {
    window.history.pushState({}, '', `/i/${TOKEN}`);
    asked = { preview: 0, me: 0 };
    global.fetch = jest.fn((url) => {
      if (/\/me$/.test(url)) { asked.me += 1; return me(asked.me); }
      asked.preview += 1;
      return preview(asked.preview);
    });
    const page = render(React.createElement(GuestInvite));
    unmount = page.unmount;
    return page;
  };
  const shown = () => document.dispatchEvent(new Event('visibilitychange'));
  const focused = () => window.dispatchEvent(new Event('focus'));
  const after = async (ms, ...events) => {
    now += ms;
    await act(async () => { events.forEach((fire) => fire()); await Promise.resolve(); });
  };
  const title = async (name) => {
    const heading = await screen.findByRole('heading', { level: 1, name });
    // The page listens for a return only once this render's effects have run.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return heading;
  };
  const text = () => document.body.textContent;

  beforeEach(() => {
    window.localStorage.clear();
    now = 1800000000000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  test('the tab shown again brings the new vote counts and who is going', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : LATER));
    await title(/friday night out/i);
    expect(text()).toMatch(/Kome2 votes/);
    expect(text()).not.toMatch(/Priya/);
    await after(16000, shown);
    await waitFor(() => expect(text()).toMatch(/Kome5 votes/));
    expect(text()).toMatch(/Bar Luca1 vote/);
    expect(screen.getByText('Priya')).toBeInTheDocument();
    expect(document.querySelector('.gi-tally-n').textContent).toBe('2');
    expect(asked.preview).toBe(2);
  });

  test('the window focused again does the same', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : LATER));
    await title(/friday night out/i);
    await after(16000, focused);
    await waitFor(() => expect(text()).toMatch(/Kome5 votes/));
    expect(asked.preview).toBe(2);
  });

  test('shown and focused in the same moment make one request', async () => {
    mount((n) => reply(200, n === 1 ? PLAN : LATER));
    await title(/friday night out/i);
    await after(16000, shown, focused, shown);
    await waitFor(() => expect(text()).toMatch(/Kome5 votes/));
    expect(asked.preview).toBe(2);
  });

  test('nothing is asked within four seconds of the last read, however they come back', async () => {
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    await after(3000, shown, focused);
    expect(asked.preview).toBe(1);
    await after(1500, focused);
    await waitFor(() => expect(asked.preview).toBe(2));
    // The four seconds run from that read now.
    await after(3000, shown, focused);
    expect(asked.preview).toBe(2);
  });

  test('what the last tap did is not said again of a plan that has moved on', async () => {
    window.localStorage.setItem(KEY, JSON.stringify(ME));
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    const reads = global.fetch;
    global.fetch = jest.fn((url, opts) => (/\/vote$/.test(url) ? reply(200, { venues: PLAN.venues }) : reads(url, opts)));
    fireEvent.click(screen.getByRole('button', { name: /^Kome/ }));
    await screen.findByText('Counted. You picked Kome.');
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    await after(16000, shown);
    await waitFor(() => expect(text()).not.toMatch(/Counted/));
  });

  test('an answer keeps its line, which is read off the plan as it is', async () => {
    mount((n) => reply(200, n < 3 ? PLAN : { ...PLAN, flock: { ...PLAN.flock, status: 'confirmed', chosenVenue: 'Kome' } }));
    await title(/friday night out/i);
    const reads = global.fetch;
    global.fetch = jest.fn((url, opts) => (/\/rsvp$/.test(url) ? reply(200, { guestToken: ME.guestToken, status: 'in' }) : reads(url, opts)));
    fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Sam' } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await screen.findByText("You're in. Now say where.");
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    await after(16000, shown);
    await screen.findByText("You're in. Maya can see it.");
  });

  test('a guest whose vote is already counted is not asked where again', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ ...ME, vote: 'Kome' }));
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    const reads = global.fetch;
    global.fetch = jest.fn((url, opts) => (/\/rsvp$/.test(url) ? reply(200, { guestToken: ME.guestToken, status: 'in' }) : reads(url, opts)));
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await screen.findByText("You're in. Maya can see it.");
    expect(text()).not.toMatch(/Now say where/);
  });

  test('a new date is asked about at once, not once the minute is over', async () => {
    window.localStorage.setItem(KEY, JSON.stringify(ME));
    const when = (day) => ({ ...PLAN, flock: { ...PLAN.flock, when: `2027-02-${day}T23:00:00.000Z` } });
    mount((n) => reply(200, when(n === 1 ? '06' : '13')));
    await title(/friday night out/i);
    await waitFor(() => expect(asked.me).toBe(1));
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    await after(16000, shown);
    await waitFor(() => expect(asked.me).toBe(2));
  });

  test('a read still on its way is the only one, however long it takes', async () => {
    let land;
    mount((n) => (n !== 2 ? reply(200, n === 1 ? PLAN : LATER) : new Promise((r) => { land = () => r({ ok: true, status: 200, json: () => Promise.resolve(LATER) }); })));
    await title(/friday night out/i);
    await after(16000, shown);
    expect(asked.preview).toBe(2);
    await after(16000, shown, focused);
    await after(16000, focused);
    expect(asked.preview).toBe(2);
    await act(async () => { land(); await Promise.resolve(); });
    await waitFor(() => expect(text()).toMatch(/Kome5 votes/));
    await after(16000, shown);
    await waitFor(() => expect(asked.preview).toBe(3));
  });

  test('the plan stays on screen while it is read, with the name as typed', async () => {
    let land;
    const { container } = mount((n) => (n === 1 ? reply(200, PLAN) : new Promise((r) => { land = () => r({ ok: true, status: 200, json: () => Promise.resolve(LATER) }); })));
    await title(/friday night out/i);
    const box = screen.getByLabelText(/your first name/i);
    fireEvent.change(box, { target: { value: 'Jor' } });
    box.focus();
    await after(16000, shown);
    expect(asked.preview).toBe(2);
    // No loading state in between: the same heading, the same box, still focused.
    expect(container.querySelector('.gi-skel')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: /friday night out/i })).toBeInTheDocument();
    await act(async () => { land(); await Promise.resolve(); });
    await waitFor(() => expect(text()).toMatch(/Kome5 votes/));
    expect(screen.getByLabelText(/your first name/i)).toBe(box);
    expect(box).toHaveValue('Jor');
    expect(document.activeElement).toBe(box);
  });

  test('a read that fails keeps the counts and the name that were there', async () => {
    const failures = [() => reply(503, {}), () => reply(429, {}), () => Promise.reject(new TypeError('Failed to fetch')), () => reply(200, {})];
    const { container } = mount((n) => (n === 1 ? reply(200, PLAN) : failures[n - 2]()));
    await title(/friday night out/i);
    fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Jor' } });
    for (let i = 0; i < failures.length; i += 1) {
      await after(16000, shown);
      await waitFor(() => expect(asked.preview).toBe(i + 2));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole('heading', { level: 1, name: /friday night out/i })).toBeInTheDocument();
      expect(text()).toMatch(/Kome2 votes/);
      expect(text()).not.toMatch(/couldn't load|too many tries|took too long/i);
      expect(container.querySelector('.gi-skel')).toBeNull();
      expect(screen.getByLabelText(/your first name/i)).toHaveValue('Jor');
    }
  });

  test('a place locked in while they were away shows as locked in', async () => {
    const locked = { ...LATER, flock: { ...PLAN.flock, status: 'locked', chosenVenue: 'Kome' } };
    mount((n) => reply(200, n === 1 ? PLAN : locked));
    await title(/friday night out/i);
    await after(16000, shown);
    await waitFor(() => expect(text()).toMatch(/Locked in/));
  });

  test('a plan called off while they were away says so and takes no answer', async () => {
    const off = { ...PLAN, flock: { ...PLAN.flock, status: 'cancelled' } };
    mount((n) => reply(200, n === 1 ? PLAN : off));
    await title(/friday night out/i);
    await after(16000, focused);
    await screen.findByText('This plan was called off.');
    expect(screen.queryByLabelText(/your first name/i)).toBeNull();
  });

  test('a link taken down while they were away says so', async () => {
    mount((n) => (n === 1 ? reply(200, PLAN) : reply(404, {})));
    await title(/friday night out/i);
    await after(16000, focused);
    await title(/this invite has closed/i);
  });

  test('their own answer is asked about once a minute at most', async () => {
    window.localStorage.setItem(KEY, JSON.stringify(ME));
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    await waitFor(() => expect(asked.me).toBe(1));
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    await after(16000, shown);
    await waitFor(() => expect(asked.preview).toBe(2));
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    expect(asked.me).toBe(1);
    await after(45000, shown);
    await waitFor(() => expect(asked.me).toBe(2));
  });

  test('an answer the server dropped meanwhile leaves the name they were changing', async () => {
    window.localStorage.setItem(KEY, JSON.stringify(ME));
    mount(() => reply(200, PLAN), (n) => (n === 1 ? reply(200, { status: 'in' }) : reply(403, { error: 'RSVP first' })));
    await title(/friday night out/i);
    await waitFor(() => expect(asked.me).toBe(1));
    await act(async () => { await new Promise((r) => { setTimeout(r, 30); }); });
    fireEvent.click(screen.getByRole('button', { name: 'Change name' }));
    fireEvent.change(screen.getByLabelText(/your first name/i), { target: { value: 'Samant' } });
    await after(61000, shown);
    await waitFor(() => expect(text()).toMatch(/Your earlier answer is not on this plan anymore/));
    expect(screen.getByLabelText(/your first name/i)).toHaveValue('Samant');
  });

  test('a page that is gone asks nothing', async () => {
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    unmount();
    await after(61000, shown, focused);
    expect(asked.preview).toBe(1);
  });

  test('a hidden tab asks nothing', async () => {
    mount(() => reply(200, PLAN));
    await title(/friday night out/i);
    const state = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await after(61000, shown, focused);
    expect(asked.preview).toBe(1);
    state.mockRestore();
  });

  describe('that nobody leaves', () => {
    const wait = async (ms) => {
      for (let gone = 0; gone < ms; gone += 30000) {
        now += 30000;
        // eslint-disable-next-line no-await-in-loop
        await act(async () => { jest.advanceTimersByTime(30000); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      }
    };
    const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); }); // eslint-disable-line no-await-in-loop
    beforeEach(() => { jest.useFakeTimers('legacy'); });
    // The page goes first: its interval belongs to the clock being put away.
    afterEach(() => { unmount(); jest.useRealTimers(); });

    test('is read again every half minute, for ten minutes after the last touch', async () => {
      mount((n) => reply(200, n === 1 ? PLAN : LATER));
      await settle();
      expect(text()).toMatch(/Kome2 votes/);
      await wait(30000);
      expect(asked.preview).toBe(2);
      expect(text()).toMatch(/Kome5 votes/);
      expect(screen.getByText('Priya')).toBeInTheDocument();
      await wait(20 * 60 * 1000);
      expect(asked.preview).toBe(21);
      fireEvent.scroll(window);
      await wait(30000);
      expect(asked.preview).toBe(22);
    });

    test('shows the group number once the budget is set, and asks again once it is started over', async () => {
      const budget = (locked) => ({ enabled: true, context: null, locked, submissionCount: locked ? 4 : 0, totalMembers: 4, isReady: locked });
      const mine = (locked, own) => ({
        name: 'Sam', status: 'in', isHost: false, reconfirmed: false, reconfirm: null,
        budget: { ...budget(locked), ceiling: locked ? 25 : null, userSubmitted: own, userAmount: own ? 30 : null, userSkipped: false },
      });
      window.localStorage.setItem(KEY, JSON.stringify(ME));
      mount(
        (n) => reply(200, { ...PLAN, budget: budget(n === 2) }),
        (n) => reply(200, mine(n === 2, n < 3)),
      );
      await settle();
      expect(text()).toMatch(/You said \$30\./);
      expect(text()).not.toMatch(/Group budget/);
      await wait(30000);
      await settle();
      expect(text()).toMatch(/Group budget: up to \$25 per person\./);
      expect(asked.me).toBe(2);
      await wait(30000);
      await settle();
      expect(text()).not.toMatch(/You said|Group budget/);
      expect(document.querySelector('#gi-budget')).not.toBeNull();
      await wait(30000);
      expect(asked.me).toBe(3);
    });

    test('keeps the places where they are, with the new counts on them', async () => {
      const venues = (a, b) => ({ ...PLAN, venues: [{ venue_name: 'Kome', votes: a }, { venue_name: 'Bolete', votes: b }].sort((x, y) => y.votes - x.votes) });
      mount((n) => reply(200, n === 1 ? venues(2, 1) : venues(2, 3)));
      await settle();
      const rows = () => [...document.querySelectorAll('.gi-venue-name')].map((v) => v.textContent);
      expect(rows()).toEqual(['Kome', 'Bolete']);
      await wait(30000);
      expect(text()).toMatch(/Bolete3 votes/);
      expect(rows()).toEqual(['Kome', 'Bolete']);
      // Somebody coming back sees the list in its own order.
      await after(16000, shown);
      await settle();
      expect(rows()).toEqual(['Bolete', 'Kome']);
    });

    test('a hidden one, and one whose plan is over, are left alone', async () => {
      const state = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      mount(() => reply(200, PLAN));
      await settle();
      await wait(60000);
      expect(asked.preview).toBe(1);
      state.mockRestore();
      unmount();
      mount(() => reply(200, { ...PLAN, flock: { ...PLAN.flock, status: 'cancelled' } }));
      await settle();
      await wait(60000);
      expect(asked.preview).toBe(1);
    });
  });
});
