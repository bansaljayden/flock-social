/** Somebody who has answered a plan can start one of their own from the same page. */
const React = require('react');
const { render, screen, act } = require('@testing-library/react');

const TOKEN = 'AbCdEfGhJkLmNpQrStUvWxYz';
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
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

describe('Got a plan of your own?', () => {
  const GuestInvite = require('../website/GuestInvite').default;

  const open = async (plan, me) => {
    window.history.pushState({}, '', `/i/${TOKEN}`);
    if (me) window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify(me));
    global.fetch = jest.fn((url) => (/\/me$/.test(url) ? reply({ status: 'in' }) : reply(plan)));
    render(React.createElement(GuestInvite));
    await screen.findByRole('heading', { level: 1, name: /friday night out/i });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const link = () => screen.queryByRole('link', { name: 'Start one and send the link' });

  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.history.pushState({}, '', '/'));

  test('is offered once they have answered', async () => {
    await open(PLAN, ME);
    expect(link()).toHaveAttribute('href', '/start');
  });

  test('waits for the answer', async () => {
    await open(PLAN);
    expect(link()).toBeNull();
  });

  test('is offered on a plan that is over, where there is nothing left to answer', async () => {
    await open({ ...PLAN, flock: { ...PLAN.flock, status: 'completed' } });
    expect(link()).not.toBeNull();
  });
});
