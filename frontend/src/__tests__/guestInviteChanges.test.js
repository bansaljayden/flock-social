/**
 * What the host of a plan started on the website changes from its link: the day, the time and the
 * place, a week that is off, and the plan itself. And what everybody else then sees.
 */

const React = require('react');
const { render, screen, fireEvent, waitFor, within, act } = require('@testing-library/react');

// Built, never written out.
const TOKEN = 'c'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const HOST = uuid('3');
const RILEY = uuid('6');
const KEY = `flock_guest_${TOKEN}`;
const LINK = `https://flockcorp.com/w/${TOKEN}`;
const SEND_AGAIN = 'Send the link again so your group sees it.';

const daysAway = (n, hour = 19) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const label = (d) => d.toLocaleDateString('en-US', {
  weekday: 'long', month: 'short', day: 'numeric',
  ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
});
const everyWeek = (d) => ({ day: d.getDay(), time: `${two(d.getHours())}:00` });

const COMING = daysAway(5);
const THREE = [{ venue_name: 'Bolete', votes: 2 }, { venue_name: 'Kome', votes: 2 }, { venue_name: 'Tulum', votes: 0 }];

const page = (flock = {}, over = {}) => ({
  flock: { name: 'Friday dinner', when: COMING.toISOString(), status: 'planning', chosenVenue: null, weekly: null, ...flock },
  host: 'Sam',
  unclaimed: true,
  going: 2,
  full: false,
  guestsFull: false,
  people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }, { name: 'Riley', rsvp: 'in', kind: 'guest' }],
  venues: THREE,
  budget: null,
  reconfirm: null,
  ...over,
});
const me = (isHost, name, status = 'in') => ({ name, status, isHost, reconfirmed: false, reconfirm: null, budget: null });
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

const realLocation = window.location;
let calls;

const GuestInvite = require('../website/GuestInvite').default;

const stored = () => JSON.parse(window.localStorage.getItem(KEY));
const mount = (routes) => {
  calls = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    calls.push({ route, body: opts.body ? JSON.parse(opts.body) : null });
    return routes[route] ? routes[route]() : reply(404, {});
  });
  return render(React.createElement(GuestInvite));
};
// A server that keeps what it is told, so a read after a change is the plan as changed. `change` gives
// what differs of the plan, and of the places up and the host's vote.
const served = (first, over = {}, change = (flock) => flock) => {
  let { flock, venues } = page(first, over);
  let vote = stored().vote || null;
  return {
    '': () => reply(200, page(flock, { ...over, venues })),
    '/me': () => reply(200, { ...me(true, 'Sam'), vote }),
    '/plan': () => {
      const { venues: up = venues, vote: mine = vote, ...plan } = change(flock, calls[calls.length - 1].body);
      [flock, venues, vote] = [{ ...flock, ...plan }, up, mine];
      const { when, chosenVenue, status, weekly } = flock;
      return reply(200, { flock: { when, chosenVenue, status, weekly }, venues, vote });
    },
  };
};
const sent = () => calls.filter((c) => c.route === '/plan').map((c) => c.body);
const keep = (entry) => window.localStorage.setItem(KEY, JSON.stringify(entry));
const asHost = (over = {}) => keep({ guestToken: HOST, name: 'Sam', status: 'in', host: true, when: COMING.toISOString(), ...over });
const asRiley = (over = {}) => keep({ guestToken: RILEY, name: 'Riley', status: 'in', when: COMING.toISOString(), ...over });
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Friday dinner' });
const button = (name) => screen.queryByRole('button', { name });
const form = () => screen.queryByRole('form', { name: 'Change the plan' });
const open = async () => { await loaded(); fireEvent.click(button('Change')); return form(); };
const facts = () => document.querySelector('.gi-facts').textContent;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete window.location;
  window.location = { href: LINK, origin: 'https://flockcorp.com', pathname: `/w/${TOKEN}`, search: '', hash: '', assign: jest.fn() };
});
afterEach(() => { window.location = realLocation; });

describe('the host changes the plan', () => {
  test('the form starts at the plan as it is, and only what differs is sent', async () => {
    asHost();
    const to = daysAway(6, 20);
    mount(served({}, {}, (flock, body) => ({ when: body.eventTime })));
    const box = await open();
    expect(screen.getByLabelText('Day')).toHaveValue(dayOf(COMING));
    expect(screen.getByLabelText('Time')).toHaveValue('19:00');
    expect(screen.getByLabelText('Where')).toHaveValue('');
    expect([...screen.getByLabelText('Where').options].map((o) => o.textContent))
      .toEqual(['Still voting', 'Bolete', 'Kome', 'Tulum', 'Somewhere else']);

    fireEvent.change(screen.getByLabelText('Day'), { target: { value: dayOf(to) } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '20:00' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    await screen.findByText(`Saved. ${SEND_AGAIN}`);
    expect(sent()).toEqual([{ guestToken: HOST, eventTime: to.toISOString() }]);
    expect(form()).toBeNull();
    expect(button('Change')).toHaveFocus();
    expect(facts()).toContain(label(to));
    // Their own answer goes with the plan.
    expect(stored()).toMatchObject({ status: 'in', when: to.toISOString() });
  });

  test('a save with nothing changed closes the form and sends nothing', async () => {
    asHost();
    mount(served());
    fireEvent.click(within(await open()).getByRole('button', { name: 'Save' }));
    expect(form()).toBeNull();
    expect(sent()).toEqual([]);
  });

  test('a time that has gone, a day too far off and an empty field are said without asking the server', async () => {
    asHost();
    mount(served());
    const box = await open();
    const save = () => fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    const alert = () => box.querySelector('[role="alert"]').textContent;
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: dayOf(daysAway(-1)) } });
    save();
    expect(alert()).toBe('That time has already passed. Pick a later one.');
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: dayOf(daysAway(120)) } });
    save();
    expect(alert()).toMatch(/^Pick a day by \w+, \w+ \d+\.$/);
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '' } });
    save();
    expect(alert()).toBe('Pick a day and a time.');
    expect(sent()).toEqual([]);
  });

  test('any of the places can be locked in from it, or the vote opened again', async () => {
    asHost();
    mount(served({ status: 'confirmed', chosenVenue: 'Kome' }, {}, (flock, body) => ({
      chosenVenue: body.place, status: body.place ? 'confirmed' : 'planning',
    })));
    await open();
    expect(screen.getByLabelText('Where')).toHaveValue('Kome');
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Tulum' } });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(facts()).toContain('Tulum'));
    fireEvent.click(button('Change'));
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: '' } });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(facts()).toContain('Up for a voteBolete, 2 votesKome, 2 votesTulumChange'));
    expect(sent()).toEqual([{ guestToken: HOST, place: 'Tulum' }, { guestToken: HOST, place: null }]);
  });

  test('somewhere that is not on the list is typed, and locked in with the votes as they were', async () => {
    asHost({ vote: 'Bolete' });
    mount(served({}, {}, (flock, body) => ({
      chosenVenue: body.newPlace, status: 'confirmed', vote: body.newPlace, venues: [...THREE, { venue_name: body.newPlace, votes: 1 }],
    })));
    const box = await open();
    expect(screen.queryByLabelText('Name of the place')).toBeNull();
    screen.getByLabelText('Where').focus();
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: ' ' } });
    expect(screen.getByLabelText('Where')).toHaveFocus();
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    expect(box.querySelector('[role="alert"]').textContent).toBe('Type the place, or pick another.');
    expect(screen.getByLabelText('Name of the place')).toHaveFocus();
    expect(sent()).toEqual([]);

    fireEvent.change(screen.getByLabelText('Name of the place'), { target: { value: ' Bonn Place ' } });
    fireEvent.click(button('Save'));
    await screen.findByText(`Saved. ${SEND_AGAIN}`);
    expect(sent()).toEqual([{ guestToken: HOST, newPlace: 'Bonn Place' }]);
    expect(facts()).toMatch(/WhereBonn PlaceChange$/);
    expect(document.querySelectorAll('.gi-venues li')).toHaveLength(4);
    expect(stored().vote).toBe('Bonn Place');
  });

  test('a place refused because it is gone from the list is not offered again', async () => {
    asHost();
    let venues = THREE;
    const plan = served();
    mount({
      ...plan,
      '': () => reply(200, page({}, { venues })),
      '/plan': () => { venues = THREE.slice(0, 2); return reply(400, { error: 'That place is not up on this plan' }); },
    });
    const box = await open();
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Tulum' } });
    fireEvent.click(button('Save'));
    await within(box).findByText('That place is not up on this plan');
    await waitFor(() => expect(within(box).queryByRole('option', { name: 'Tulum' })).toBeNull());
    expect(screen.getByLabelText('Where')).toHaveValue('');
  });

  test('a save that failed keeps the form as it was typed, and says so', async () => {
    asHost();
    mount({ ...served(), '/plan': () => reply(500, {}) });
    const box = await open();
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '20:30' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    await within(box).findByText('Flock is having a problem on our end. Try that again in a second.');
    expect(screen.getByLabelText('Time')).toHaveValue('20:30');
    expect(facts()).toContain('7:00 PM');
  });

  test('while a save is on its way the form stays, so one that fails is said', async () => {
    asHost();
    let answer;
    mount({ ...served(), '/plan': () => new Promise((done) => { answer = done; }) });
    const box = await open();
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '20:30' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Close' }));
    fireEvent.click(button('Change'));
    expect(form()).toBe(box);
    await act(async () => { answer(await reply(500, {})); });
    await within(box).findByText('Flock is having a problem on our end. Try that again in a second.');
    fireEvent.click(within(box).getByRole('button', { name: 'Close' }));
    expect(form()).toBeNull();
  });

  test('a plan being cancelled is past keeping', async () => {
    asHost();
    let answer;
    mount({ ...served(), '/plan': () => new Promise((done) => { answer = done; }) });
    const box = await open();
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel plan' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel plan' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Keep it' }));
    expect(within(box).getByText("Cancel this plan? You can't undo it.")).toBeInTheDocument();
    await act(async () => { answer(await reply(500, {})); });
    fireEvent.click(within(box).getByRole('button', { name: 'Keep it' }));
    expect(within(box).queryByText("Cancel this plan? You can't undo it.")).toBeNull();
  });

  test('a server that does not know of it yet is not a closed link, and a closed one is', async () => {
    asHost();
    let gone = false;
    const plan = served();
    mount({ ...plan, '': () => (gone ? reply(404, {}) : plan['']()), '/plan': () => reply(404, {}) });
    fireEvent.change(within(await open()).getByLabelText('Time'), { target: { value: '20:00' } });
    fireEvent.click(button('Save'));
    await screen.findByText('That did not save. Try again.');
    expect(screen.queryByText('This invite has closed')).toBeNull();
    gone = true;
    fireEvent.click(button('Save'));
    await screen.findByRole('heading', { level: 1, name: 'This invite has closed' });
  });

  test('nobody else is offered any of it', async () => {
    const guest = { '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')) };
    asRiley();
    const { unmount } = mount(guest);
    await loaded();
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    expect(button('Change')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Lock in/ })).toBeNull();
    unmount();
    // Nor the host of a plan an account has kept, or of one that is over.
    asHost();
    mount({ ...served(), '': () => reply(200, page({}, { unclaimed: false })) });
    await loaded();
    expect(button('Change')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Remove|Change)/ })).toBeNull();
  });
});

describe('the host takes a place off the vote', () => {
  const remove = (flock, { remove: gone }) => ({ venues: THREE.filter((v) => v.venue_name !== gone) });

  test('after being asked once, with the votes for it', async () => {
    asHost();
    mount(served({}, {}, remove));
    await loaded();
    expect(screen.getAllByRole('button', { name: /^Remove/ }).map((b) => [b.textContent, b.getAttribute('aria-label')]))
      .toEqual([['Remove', 'Remove Bolete'], ['Remove', 'Remove Kome'], ['Remove', 'Remove Tulum']]);

    fireEvent.click(button('Remove Kome'));
    const question = screen.getByRole('group', { name: 'Remove Kome? Its 2 votes go too.' });
    expect(within(question).getByRole('button', { name: 'Keep it' })).toHaveFocus();
    fireEvent.click(within(question).getByRole('button', { name: 'Keep it' }));
    expect(button('Remove Kome')).toHaveFocus();
    expect(sent()).toEqual([]);

    fireEvent.click(button('Remove Kome'));
    fireEvent.click(within(screen.getByRole('group', { name: /^Remove Kome/ })).getByRole('button', { name: 'Remove' }));
    await screen.findByText(`Kome is off the list. ${SEND_AGAIN}`);
    expect(sent()).toEqual([{ guestToken: HOST, remove: 'Kome' }]);
    expect([...document.querySelectorAll('.gi-venue-name')].map((el) => el.textContent)).toEqual(['Bolete', 'Tulum']);
    expect(screen.getByRole('heading', { level: 2, name: 'Where should it be?' })).toHaveFocus();
    fireEvent.click(button('Remove Tulum'));
    expect(screen.getByRole('group', { name: 'Remove Tulum?' })).toBeInTheDocument();
  });

  test('with nobody else on the plan there is nobody to send it to', async () => {
    asHost();
    mount(served({}, { people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }] }, remove));
    await loaded();
    fireEvent.click(button('Remove Kome'));
    fireEvent.click(within(screen.getByRole('group', { name: /^Remove Kome/ })).getByRole('button', { name: 'Remove' }));
    await screen.findByText('Kome is off the list.');
  });

  const gone = () => screen.queryByText(/was taken off the list/);
  const without = (name) => page({}, { venues: THREE.filter((v) => v.venue_name !== name) });
  const asGuest = (plan, vote, more = {}) => mount({
    '': () => reply(200, plan), '/me': () => reply(200, { ...me(false, 'Riley'), ...(vote === undefined ? {} : { vote }) }), ...more,
  });

  test('whoever had picked it is told, until they pick another', async () => {
    asRiley({ vote: 'Kome' });
    const plan = without('Kome');
    const first = asGuest(plan, null);
    await loaded();
    expect(gone().textContent).toBe('Kome was taken off the list. Pick another.');
    await waitFor(() => expect(stored()).toMatchObject({ lost: 'Kome' }));
    expect(stored().vote).toBeUndefined();
    first.unmount();
    // On the next visit too, when the vote itself is long gone.
    asGuest(plan, null, { '/vote': () => reply(201, { venues: plan.venues, venueName: 'Tulum' }) });
    await loaded();
    expect(gone()).not.toBeNull();
    fireEvent.click(button('See the places'));
    expect(screen.getByRole('heading', { level: 2, name: 'Where should it be?' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /^Tulum/ }));
    await screen.findByText('Counted. You picked Tulum.');
    expect(gone()).toBeNull();
    expect(stored()).toMatchObject({ vote: 'Tulum' });
    expect(stored().lost).toBeUndefined();
  });

  test('every place that takes a vote says so, but for their own', async () => {
    const tags = () => [...document.querySelectorAll('.gi-venues li')].map((li) => [...li.querySelectorAll('.gi-tag')].map((t) => t.textContent).join());
    asRiley({ vote: 'Kome' });
    const first = asGuest(page(), 'Kome');
    await loaded();
    expect(tags()).toEqual(['Vote', 'Your vote', 'Vote']);
    first.unmount();
    // Not before they say they are in, nor once it is settled.
    window.localStorage.clear();
    const stranger = mount({ '': () => reply(200, page()) });
    await loaded();
    expect(tags()).toEqual(['', '', '']);
    stranger.unmount();
    asRiley({ vote: 'Kome' });
    asGuest(page({ status: 'confirmed', chosenVenue: 'Bolete' }), 'Kome');
    await loaded();
    expect(tags()).toEqual(['Locked in', 'Your vote', '']);
  });

  describe('the places come up under the answer that asks for one', () => {
    let seen;
    beforeEach(() => {
      seen = [];
      Element.prototype.scrollIntoView = function scrolled() { seen.push(this.id); };
      // Below the fold: jsdom gives every box no height at the top.
      jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 900, bottom: 1400, left: 0, right: 0, width: 0, height: 500 });
    });
    afterEach(() => { delete Element.prototype.scrollIntoView; jest.restoreAllMocks(); });
    const say = async (plan, answer) => {
      const view = mount({ '': () => reply(200, plan), '/rsvp': () => reply(201, { guestToken: RILEY, status: 'in' }), '/me': () => reply(200, me(false, 'Riley')) });
      await loaded();
      fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } });
      fireEvent.click(button(answer));
      await waitFor(() => expect(stored()).not.toBeNull());
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      view.unmount();
      window.localStorage.clear();
      return seen;
    };

    test('after an answer that they are in', async () => {
      expect(await say(page(), "I'm in")).toEqual(['gi-vote-h']);
    });

    test('and not where there is nothing to say, or they are not coming', async () => {
      expect(await say(page({ status: 'confirmed', chosenVenue: 'Kome' }), "I'm in")).toEqual([]);
      expect(await say(page({ chosenVenue: 'Bolete' }, { venues: [{ venue_name: 'Bolete', votes: 1 }] }), "I'm in")).toEqual([]);
      expect(await say(page(), "Can't make it")).toEqual([]);
    });

    test('and not under a name being changed', async () => {
      asRiley();
      mount({ '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')), '/rsvp': () => reply(200, { guestToken: RILEY, status: 'in' }) });
      await loaded();
      fireEvent.click(button('Change name'));
      fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley P' } });
      fireEvent.click(button('Save'));
      await waitFor(() => expect(stored().name).toBe('Riley P'));
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      expect(seen).toEqual([]);
    });
  });

  test('nobody else is, nor once there is nothing left to pick', async () => {
    // A vote for a place that is up, under another spelling of its name.
    asRiley({ vote: 'kome' });
    const spelled = asGuest(page(), 'kome');
    await loaded();
    expect(gone()).toBeNull();
    spelled.unmount();
    asRiley();
    const none = asGuest(without('Kome'), null);
    await loaded();
    expect(gone()).toBeNull();
    none.unmount();
    asRiley({ vote: 'Kome' });
    const settled = asGuest({ ...without('Kome'), flock: { ...page().flock, status: 'confirmed', chosenVenue: 'Tulum' } }, null);
    await loaded();
    expect(gone()).toBeNull();
    settled.unmount();
    // The server names twelve places, and a thirteenth may still be up.
    asRiley({ vote: 'Kome' });
    asGuest(page({}, { venues: Array.from({ length: 12 }, (_, i) => ({ venue_name: `Place ${i}`, votes: 1 })) }), 'Kome');
    await loaded();
    expect(gone()).toBeNull();
  });

  test('not once a place is locked in, and nobody else does', async () => {
    asHost();
    const { unmount } = mount(served({ status: 'confirmed', chosenVenue: 'Kome' }));
    await loaded();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    unmount();
    asRiley();
    mount({ '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  });

  test('one that did not go stays, and says so', async () => {
    asHost();
    mount({ ...served(), '/plan': () => reply(500, {}) });
    await loaded();
    fireEvent.click(button('Remove Kome'));
    fireEvent.click(within(screen.getByRole('group', { name: /^Remove Kome/ })).getByRole('button', { name: 'Remove' }));
    await screen.findByText('Flock is having a problem on our end. Try that again in a second.');
    expect(document.querySelectorAll('.gi-venues li')).toHaveLength(3);
  });
});

describe('the host locks a place in from the vote', () => {
  test('the place in the lead, their own vote first among equals', async () => {
    asHost({ vote: 'Kome' });
    mount(served({}, {}, (flock, body) => ({ chosenVenue: body.place, status: body.place ? 'confirmed' : 'planning' })));
    await loaded();
    // Two in the lead: either can be, and never one behind them.
    expect(screen.getAllByRole('button', { name: /^Lock in/ }).map((b) => b.textContent)).toEqual(['Lock in Kome', 'Lock in Bolete']);
    fireEvent.click(button('Lock in Kome'));
    await screen.findByText(`Locked in. ${SEND_AGAIN}`);
    expect(screen.getByText('Locked in')).toBeInTheDocument();
    expect(facts()).toMatch(/WhereKomeChange$/);
    fireEvent.click(button('Open the vote again'));
    await screen.findByText(`The vote is open again. ${SEND_AGAIN}`);
    expect(button('Lock in Kome')).toBeInTheDocument();
    expect(sent()).toEqual([{ guestToken: HOST, place: 'Kome' }, { guestToken: HOST, place: null }]);
    fireEvent.click(button('Lock in Bolete'));
    await screen.findByText(`Locked in. ${SEND_AGAIN}`);
    expect(facts()).toMatch(/WhereBoleteChange$/);
    expect(button('Open the vote again')).toHaveFocus();
  });

  test('opening the vote again leaves the focus at the vote, where nobody has voted and no place is offered', async () => {
    asHost();
    const none = THREE.map((v) => ({ ...v, votes: 0 }));
    mount(served({ chosenVenue: 'Kome', status: 'confirmed' }, { venues: none }, () => ({ chosenVenue: null, status: 'planning' })));
    await loaded();
    fireEvent.click(button('Open the vote again'));
    await screen.findByText(`The vote is open again. ${SEND_AGAIN}`);
    expect(screen.queryByRole('button', { name: /^Lock in/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Where should it be?' })).toHaveFocus();
  });

  test('not among several nobody has voted for, and the only one there is', async () => {
    asHost();
    const none = THREE.map((v) => ({ ...v, votes: 0 }));
    const { unmount } = mount(served({}, { venues: none }));
    await loaded();
    expect(screen.queryByRole('button', { name: /^Lock in/ })).toBeNull();
    unmount();
    mount(served({ chosenVenue: 'Bolete' }, { venues: none.slice(0, 1) }));
    await loaded();
    expect(button('Lock in Bolete')).toBeInTheDocument();
  });
});

describe('a plan with one place on it', () => {
  const ONE = [{ venue_name: 'Bolete', votes: 1 }];
  const at = (flock = {}, over = {}) => page({ chosenVenue: 'Bolete', ...flock }, { venues: ONE, ...over });
  const heading = (name) => screen.queryByRole('heading', { level: 2, name });

  test('is at that place, with nothing to vote between', async () => {
    mount({ '': () => reply(200, at()) });
    await loaded();
    expect(facts()).toMatch(/WhereBolete$/);
    expect(heading('Where should it be?')).toBeNull();
    expect(heading('Somewhere else?')).toBeNull();
  });

  test('whoever is in can put another up, and then there is a vote', async () => {
    const two = [...ONE, { venue_name: 'Kome', votes: 1 }];
    let venues = ONE;
    asRiley();
    mount({
      '': () => reply(200, at({}, { venues })),
      '/me': () => reply(200, me(false, 'Riley')),
      '/vote': () => { venues = two; return reply(201, { venues, venueName: 'Kome' }); },
    });
    await loaded();
    expect(heading('Somewhere else?')).toBeInTheDocument();
    expect(document.querySelector('.gi-venues')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Lock in/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Put another place to a vote'), { target: { value: 'Kome' } });
    button('Add').focus();
    fireEvent.click(button('Add'));
    await screen.findByText('Counted. You picked Kome.');
    expect(calls.find((c) => c.route === '/vote').body).toEqual({ guestToken: RILEY, place: 'Kome' });
    expect(heading('Somewhere else?')).toBeNull();
    expect(heading('Where should it be?')).toBeInTheDocument();
    expect(document.querySelectorAll('.gi-venues li')).toHaveLength(2);
    expect(facts()).toContain('Bolete, if the vote holds');
    expect(button('Add')).toHaveFocus();
  });

  test('an answer to it is not asked where', async () => {
    mount({ '': () => reply(200, at()), '/rsvp': () => reply(201, { guestToken: RILEY, status: 'in' }), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } });
    fireEvent.click(button("I'm in"));
    expect(await screen.findByText("You're in. Sam can see it.")).toBeInTheDocument();
  });

  test('its host locks it in, or puts another up', async () => {
    asHost({ vote: 'Bolete' });
    mount(served({ chosenVenue: 'Bolete' }, { venues: ONE }, (flock, body) => ({ chosenVenue: body.place, status: 'confirmed' })));
    await open();
    expect(screen.getByLabelText('Put another place to a vote')).toBeInTheDocument();
    button('Lock in Bolete').focus();
    fireEvent.click(button('Lock in Bolete'));
    await screen.findByText(`Locked in. ${SEND_AGAIN}`);
    expect(button('Open the vote again')).toHaveFocus();
    expect(screen.getByLabelText('Where')).toHaveValue('Bolete');
  });

  const typedOver = (flock, { newPlace }) => ({
    chosenVenue: newPlace, vote: newPlace, venues: [{ venue_name: newPlace, votes: 1 }],
  });

  test('its host types the next one over it, from the place itself', async () => {
    asHost({ vote: 'Bolete' });
    mount(served({ chosenVenue: 'Bolete' }, { venues: ONE }, typedOver));
    await loaded();
    fireEvent.click(button('Change the place'));
    expect(button('Change the place')).toHaveAttribute('aria-expanded', 'true');
    const where = screen.getByLabelText('Where');
    expect(where).toHaveFocus();
    expect(where).toHaveValue('Bolete');
    fireEvent.change(where, { target: { value: ' Kome ' } });
    fireEvent.click(button('Save'));
    await screen.findByText(`Saved. ${SEND_AGAIN}`);
    expect(sent()).toEqual([{ guestToken: HOST, newPlace: 'Kome' }]);
    expect(facts()).toMatch(/WhereKomeChange$/);
    expect(form()).toBeNull();
    expect(button('Change the place')).toHaveFocus();
    expect(stored().vote).toBe('Kome');
  });

  test('the two buttons open one form, and each goes to its own part of it', async () => {
    asHost();
    mount(served({ chosenVenue: 'Bolete' }, { venues: ONE }));
    const box = await open();
    expect(button('Change')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button('Change the place'));
    expect(form()).toBe(box);
    expect(screen.getByLabelText('Where')).toHaveFocus();
    expect(button('Change')).toHaveAttribute('aria-expanded', 'false');
    // Closed from inside it, and from the button that opened it.
    fireEvent.click(button('Close'));
    expect(form()).toBeNull();
    expect(button('Change the place')).toHaveFocus();
    fireEvent.click(button('Change the place'));
    fireEvent.click(button('Change the place'));
    expect(form()).toBeNull();
    expect(sent()).toEqual([]);
  });

  test('its host empties the box, and it is nowhere yet; and types one into a plan that has none', async () => {
    asHost({ vote: 'Bolete' });
    mount(served({ chosenVenue: 'Bolete' }, { venues: ONE }, (flock, body) => (
      body.remove ? { chosenVenue: null, vote: null, venues: [] } : typedOver(flock, body)
    )));
    await loaded();
    fireEvent.click(button('Change the place'));
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: '  ' } });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(facts()).toMatch(/WhereNot decided yetChange$/));
    expect(stored()).not.toHaveProperty('vote');

    fireEvent.click(button('Change the place'));
    expect(screen.getByLabelText('Where')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Tulum' } });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(facts()).toMatch(/WhereTulumChange$/));
    expect(sent()).toEqual([{ guestToken: HOST, remove: 'Bolete' }, { guestToken: HOST, newPlace: 'Tulum' }]);
  });

  test("its host's vote is on it again for the next week", async () => {
    asHost({ vote: 'Bolete' });
    const next = new Date(COMING);
    next.setDate(next.getDate() + 7);
    mount(served({ chosenVenue: 'Bolete', weekly: everyWeek(COMING) }, { venues: ONE }, () => ({ when: next.toISOString(), vote: 'Bolete' })));
    await open();
    fireEvent.click(button('Skip this week'));
    fireEvent.click(button('Skip it'));
    await screen.findByText(`The next one is ${label(next)}. Everybody answers again.`);
    expect(stored()).toMatchObject({ vote: 'Bolete', when: next.toISOString() });
  });

  test('is over with no vote left on the page', async () => {
    asRiley();
    mount({ '': () => reply(200, at({ status: 'cancelled' })), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    expect(facts()).toMatch(/WhereBolete$/);
    expect(heading('Where should it be?')).toBeNull();
    expect(heading('Somewhere else?')).toBeNull();
  });
});

describe('a week that is off, and a plan that is', () => {
  test('a weekly plan goes to its next date, with the answer to it still theirs', async () => {
    asHost({ vote: 'Kome' });
    const next = new Date(COMING);
    next.setDate(next.getDate() + 7);
    mount(served({ weekly: everyWeek(COMING) }, {}, () => ({ when: next.toISOString(), vote: null })));
    const box = await open();
    fireEvent.click(within(box).getByRole('button', { name: 'Skip this week' }));
    expect(within(box).getByText(`Skip ${label(COMING)}? Everybody answers again for the week after.`)).toBeInTheDocument();
    expect(button('Keep it')).toHaveFocus();
    fireEvent.click(button('Keep it'));
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Save', 'Close', 'Skip this week', 'Cancel plan']);
    expect(button('Skip this week')).toHaveFocus();
    expect(sent()).toEqual([]);
    fireEvent.click(button('Skip this week'));
    fireEvent.click(button('Skip it'));
    await screen.findByText(`The next one is ${label(next)}. Everybody answers again.`);
    expect(sent()).toEqual([{ guestToken: HOST, change: 'skip', when: COMING.toISOString() }]);
    expect(form()).toBeNull();
    expect(stored()).toMatchObject({ status: 'in', when: next.toISOString() });
    expect(stored()).not.toHaveProperty('vote');
  });

  test('a plan that is on once has no week to skip', async () => {
    asHost();
    mount(served());
    expect(within(await open()).queryByRole('button', { name: 'Skip this week' })).toBeNull();
  });

  test('cancelling asks once more, and the page then says the plan is off', async () => {
    asHost();
    mount(served({}, {}, () => ({ status: 'cancelled' })));
    const box = await open();
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel plan' }));
    expect(sent()).toEqual([]);
    expect(within(box).getByText("Cancel this plan? You can't undo it.")).toBeInTheDocument();
    expect(button('Keep it')).toHaveFocus();
    expect(button('Save')).toBeNull();
    fireEvent.click(button('Keep it'));
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Save', 'Close', 'Cancel plan']);
    expect(button('Cancel plan')).toHaveFocus();

    fireEvent.click(button('Cancel plan'));
    fireEvent.click(within(screen.getByRole('group', { name: /^Cancel this plan/ })).getByRole('button', { name: 'Cancel plan' }));
    const said = await screen.findByText('This plan was called off.');
    await waitFor(() => expect(said.closest('p')).toHaveFocus());
    expect(sent()).toEqual([{ guestToken: HOST, change: 'off' }]);
    expect(document.querySelector('.gi-eyebrow').textContent).toBe('Your plan');
    expect(button('Change')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Send this link to your group' })).toBeNull();
  });
});

describe('a guest on a weekly plan the host moved', () => {
  test('within the week, is told the new time and keeps the answer', async () => {
    const to = daysAway(6, 20);
    asRiley({ vote: 'Kome' });
    mount({ '': () => reply(200, page({ when: to.toISOString(), weekly: everyWeek(to) })), '/me': () => reply(200, me(false, 'Riley')) });
    await loaded();
    const told = await screen.findByText(new RegExp(`^The time is now ${label(to)}`));
    // A line that breaks does not open on the dot.
    expect(told.textContent).toContain(`${label(to)}\u00a0\u00b7 8:00`);
    await waitFor(() => expect(calls.some((c) => c.route === '/me')).toBe(true));
    expect([...told.closest('.gi-notice').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['That works', "Can't make it"]);
    expect(screen.queryByText(/^Are you in for/)).toBeNull();
    expect(stored()).toMatchObject({ status: 'in', vote: 'Kome', when: COMING.toISOString() });
  });

  test('to another week, is asked about that one', async () => {
    const to = daysAway(12);
    asRiley();
    const plan = {
      '': () => reply(200, page({ when: to.toISOString(), weekly: everyWeek(to) })),
      '/me': () => reply(200, me(false, 'Riley', 'none')),
      '/rsvp': () => reply(200, { guestToken: RILEY, status: 'in' }),
    };
    const { unmount } = mount(plan);
    await loaded();
    // The week they had said yes to is off, which they are told until they have answered.
    const asks = `${label(COMING)} is off. Are you in for ${label(to)}?`;
    expect(await screen.findByText(asks)).toBeInTheDocument();
    await waitFor(() => expect(stored()).not.toHaveProperty('status'));
    expect(screen.getByText(asks)).toBeInTheDocument();
    unmount();
    mount(plan);
    await loaded();
    fireEvent.click(within((await screen.findByText(asks)).closest('.gi-notice')).getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(screen.queryByText(asks)).toBeNull());
    // Sent with its date, which the server holds against the one the plan has by then.
    expect(calls.find((c) => c.route === '/rsvp').body.when).toBe(to.toISOString());
    expect(stored()).toMatchObject({ status: 'in', when: to.toISOString() });
    expect(stored()).not.toHaveProperty('off');
  });

  test('once the week they answered for has been, only the next one is asked about', async () => {
    const to = daysAway(5);
    asRiley({ when: daysAway(-2).toISOString() });
    mount({ '': () => reply(200, page({ when: to.toISOString(), weekly: everyWeek(to) })), '/me': () => reply(200, me(false, 'Riley', 'none')) });
    await loaded();
    expect(await screen.findByText(`Are you in for ${label(to)}?`)).toBeInTheDocument();
  });
});

describe('a guest on a plan whose place changed', () => {
  const at = (chosenVenue, over = {}) => ({
    '': () => reply(200, page({ status: 'confirmed', chosenVenue, ...over })),
    '/me': () => reply(200, me(false, 'Riley')),
    '/rsvp': () => reply(200, { guestToken: RILEY, status: 'in' }),
  });
  const notice = () => document.querySelector('.gi-notice');

  test('the first place locked in is not news, and the next one is', async () => {
    asRiley({ vote: 'Kome' });
    const { unmount } = mount(at('Bolete'));
    await loaded();
    await waitFor(() => expect(stored().place).toBe('Bolete'));
    expect(notice()).toBeNull();
    unmount();
    mount(at('Kome'));
    await loaded();
    expect(notice().querySelector('strong').textContent).toBe("It's at Kome now.");
    fireEvent.click(within(notice()).getByRole('button', { name: 'That works' }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(stored()).toMatchObject({ status: 'in', place: 'Kome', vote: 'Kome' });
  });

  test('the one place it is at, changed for another, is news', async () => {
    const one = (name) => at(name, { status: 'planning' });
    const up = (name) => ({ ...one(name), '': () => reply(200, page({ chosenVenue: name }, { venues: [{ venue_name: name, votes: 1 }] })) });
    asRiley();
    const { unmount } = mount(up('Bolete'));
    await loaded();
    await waitFor(() => expect(stored().place).toBe('Bolete'));
    expect(notice()).toBeNull();
    unmount();
    mount(up('Kome'));
    await loaded();
    expect(notice().querySelector('strong').textContent).toBe("It's at Kome now.");
  });

  test('a new time and a new place are said together', async () => {
    const to = daysAway(6, 20);
    asRiley({ place: 'Bolete' });
    mount(at('Kome', { when: to.toISOString() }));
    await loaded();
    expect(notice().querySelector('strong').textContent).toMatch(new RegExp(`^The time is now ${label(to)}.*\\. It's at Kome now\\.$`));
  });

  test('a place still up for the vote is nobody\'s news', async () => {
    asRiley({ place: 'Bolete' });
    mount(at('Kome', { status: 'planning' }));
    await loaded();
    expect(notice()).toBeNull();
  });
});

describe('the change form while the plan changes under it', () => {
  const PlanChanges = require('../website/PlanChanges').default;
  const drawn = (over) => React.createElement(PlanChanges, {
    id: 'x', eventDate: COMING, day: label(COMING), places: ['Bolete'], pick: '', at: 'Bolete', typed: true, about: 'when',
    weekly: false, busy: false, onSave: jest.fn(), onSkip: jest.fn(), onCancel: jest.fn(), onProblem: jest.fn(), ...over,
  });
  const where = () => screen.getByLabelText('Where');

  test('a day and a time nobody has changed follow it, so saving something else does not move the plan back', () => {
    const onSave = jest.fn();
    const to = daysAway(6, 20);
    const { rerender } = render(drawn({ onSave }));
    const when = () => [screen.getByLabelText('Day').value, screen.getByLabelText('Time').value];
    rerender(drawn({ onSave, eventDate: new Date(to) }));
    expect(when()).toEqual([dayOf(to), '20:00']);
    fireEvent.change(where(), { target: { value: 'Kome' } });
    fireEvent.click(button('Save'));
    expect(onSave).toHaveBeenLastCalledWith({ newPlace: 'Kome' });

    // A time they typed stays, on the day the plan has now.
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '18:30' } });
    rerender(drawn({ onSave }));
    expect(when()).toEqual([dayOf(COMING), '18:30']);
  });

  test('a time past midnight shows the date it lands on, and that is what is saved', () => {
    const onSave = jest.fn();
    render(drawn({ onSave }));
    const shown = () => document.querySelector('.gi-change-late').textContent;
    expect(shown()).toBe('');
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '00:30' } });
    const to = new Date(COMING.getFullYear(), COMING.getMonth(), COMING.getDate() + 1, 0, 30);
    const said = (d) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    expect(shown()).toBe(said(to));
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '' } });
    expect(shown()).toBe('');
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '00:30' } });
    fireEvent.click(button('Save'));
    expect(onSave).toHaveBeenCalledWith({ eventTime: to.toISOString() });
  });

  test('a place nobody has typed over follows it, and one being typed stays', () => {
    const { rerender } = render(drawn());
    rerender(drawn({ at: 'Kome' }));
    expect(where()).toHaveValue('Kome');
    fireEvent.change(where(), { target: { value: 'Tul' } });
    rerender(drawn({ at: 'Bolete' }));
    expect(where()).toHaveValue('Tul');
    // Somebody put another up, which would be a list if it opened now.
    rerender(drawn({ at: 'Bolete', typed: false, places: ['Bolete', 'Kome'] }));
    expect(where()).toHaveValue('Tul');
  });
});

describe('the order of the places up for a vote', () => {
  test('their own vote moves no row from under the finger, and the next visit has the leader first', async () => {
    const names = () => [...document.querySelectorAll('.gi-venues .gi-venue-name')].map((el) => el.textContent);
    const even = THREE.map((v) => ({ ...v, votes: 1 }));
    let venues = even;
    // The plan is read again after a vote. That answer is on its way while the vote's own is shown.
    let arrive;
    const onItsWay = new Promise((resolve) => { arrive = resolve; });
    let voted = false;
    asRiley();
    const first = mount({
      '': () => (voted ? onItsWay : Promise.resolve()).then(() => reply(200, page({}, { venues }))),
      '/me': () => reply(200, me(false, 'Riley')),
      '/vote': () => {
        voted = true;
        venues = even.map((v) => (v.venue_name === 'Tulum' ? { ...v, votes: 2 } : v));
        return reply(201, { venues, venueName: 'Tulum' });
      },
    });
    await loaded();
    expect(names()).toEqual(['Bolete', 'Kome', 'Tulum']);
    fireEvent.click(screen.getByRole('button', { name: /^Tulum/ }));
    await screen.findByText('Counted. You picked Tulum.');
    expect(names()).toEqual(['Bolete', 'Kome', 'Tulum']);
    const reads = calls.filter((c) => c.route === '').length;
    expect(reads).toBeGreaterThan(1);
    await act(async () => { arrive(); await onItsWay; });
    await act(async () => {});
    expect(names()).toEqual(['Bolete', 'Kome', 'Tulum']);
    first.unmount();
    mount({ '': () => reply(200, page({}, { venues })), '/me': () => reply(200, { ...me(false, 'Riley'), vote: 'Tulum' }) });
    await loaded();
    expect(names()).toEqual(['Tulum', 'Bolete', 'Kome']);
  });
});

describe('a vote this browser does not know of', () => {
  test('is the one the server holds', async () => {
    asRiley({ vote: 'Bolete' });
    let vote = 'Kome';
    const plan = { '': () => reply(200, page()), '/me': () => reply(200, { ...me(false, 'Riley'), vote }) };
    const { unmount } = mount(plan);
    await loaded();
    await waitFor(() => expect(stored().vote).toBe('Kome'));
    expect(document.querySelector('.gi-mine .gi-venue-name').textContent).toBe('Kome');
    unmount();
    // The place it was for has gone.
    vote = null;
    mount(plan);
    await loaded();
    await waitFor(() => expect(stored()).not.toHaveProperty('vote'));
  });
});

describe('a name changed after answering', () => {
  const renaming = async (status) => {
    asRiley({ status });
    mount({
      '': () => reply(200, page()), '/me': () => reply(200, me(false, 'Riley', status)), '/rsvp': () => reply(200, { guestToken: RILEY, status }),
    });
    await loaded();
    fireEvent.click(button('Change name'));
    const box = screen.getByLabelText('Your first name');
    fireEvent.change(box, { target: { value: 'Riley P' } });
    return box;
  };
  const answers = () => calls.filter((c) => c.route === '/rsvp').map((c) => [c.body.name, c.body.status]);

  test.each(['in', 'out'])('goes with the answer that was given: %s', async (status) => {
    await renaming(status);
    fireEvent.click(button('Save'));
    await waitFor(() => expect(answers()).toEqual([['Riley P', status]]));
    await waitFor(() => expect(button('Change name')).toBeInTheDocument());
    expect(stored()).toMatchObject({ name: 'Riley P', status });
  });

  test('from the keyboard too', async () => {
    fireEvent.keyDown(await renaming('out'), { key: 'Enter' });
    await waitFor(() => expect(answers()).toEqual([['Riley P', 'out']]));
  });
});

test("New Year's Eve is not offered as something for every week", async () => {
  const now = new Date();
  const eve = new Date(now.getFullYear() + (now.getMonth() === 11 && now.getDate() === 31 ? 1 : 0), 11, 31, 20);
  asHost({ when: eve.toISOString() });
  const { unmount } = mount(served({ when: eve.toISOString() }));
  await loaded();
  expect(screen.queryByRole('switch')).toBeNull();
  unmount();
  asHost();
  const day = new Date(COMING);
  if (day.getMonth() === 11 && day.getDate() === 31) day.setDate(day.getDate() + 1);
  mount(served({ when: day.toISOString() }));
  await loaded();
  expect(screen.getByRole('switch')).toBeInTheDocument();
});
