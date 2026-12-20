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
  const title = (name) => screen.findByRole('heading', { level: 1, name });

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
    await comeBackAfter(20000);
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
    fireEvent.change(screen.getByLabelText(/your name/i), { target: { value: 'Jor' } });
    await comeBackAfter(61000);
    await title(/saturday night out/i);
    expect(screen.getByLabelText(/your name/i)).toHaveValue('Jor');
  });
});
