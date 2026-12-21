/** A place locked in while a guest's answer was on its way takes back "Now say where". */
const React = require('react');
const { render, screen, fireEvent, waitFor } = require('@testing-library/react');

const TOKEN = 'AbCdEfGhJkLmNpQrStUvWxYz';
const PLAN = {
  flock: { name: 'Friday Night Out', when: null, status: 'planning', chosenVenue: null },
  host: 'Maya',
  going: 2,
  people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }, { name: 'Sam', rsvp: 'out', kind: 'guest' }],
  venues: [{ venue_name: 'The Bookstore Speakeasy', votes: 2 }],
};
const LOCKED = { ...PLAN, flock: { ...PLAN.flock, status: 'confirmed', chosenVenue: 'The Bookstore Speakeasy' } };
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

afterEach(() => { window.history.pushState({}, '', '/'); });

test('the answer message follows the plan when its place is locked meanwhile', async () => {
  const GuestInvite = require('../website/GuestInvite').default;
  window.localStorage.clear();
  window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: 'g-1', name: 'Sam', status: 'out' }));
  window.history.pushState({}, '', `/i/${TOKEN}`);
  let answered = false;
  global.fetch = jest.fn((url) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    if (route === '/rsvp') { answered = true; return reply(200, { guestToken: 'g-1', status: 'in' }); }
    if (route === '/me') return reply(200, { name: 'Sam', status: 'out', reconfirmed: false, reconfirm: null, budget: null });
    if (route === '') return reply(200, answered ? LOCKED : PLAN);
    return reply(404, {});
  });
  const { container } = render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.click(screen.getByRole('button', { name: /i'm in/i }));
  await waitFor(() => expect(container.textContent).toMatch(/You're in\. Maya can see it\./));
  expect(container.textContent).not.toMatch(/Now say where/);
});

test('an answer whose reply lands after the lock was already seen does not ask where either', async () => {
  const { act } = require('@testing-library/react');
  const GuestInvite = require('../website/GuestInvite').default;
  window.localStorage.clear();
  window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: 'g-1', name: 'Sam', status: 'out' }));
  window.history.pushState({}, '', `/i/${TOKEN}`);
  let release;
  const rsvpReply = new Promise((resolve) => { release = resolve; });
  let locked = false;
  let reads = 0;
  global.fetch = jest.fn((url) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    if (route === '/rsvp') return rsvpReply;
    if (route === '/me') return reply(200, { name: 'Sam', status: 'out', reconfirmed: false, reconfirm: null, budget: null });
    if (route === '') { reads += 1; return reply(200, locked ? LOCKED : PLAN); }
    return reply(404, {});
  });
  const { container } = render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
  fireEvent.click(screen.getByRole('button', { name: /i'm in/i }));

  // The host locks the place, and the guest comes back to the tab before the answer's reply lands.
  locked = true;
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000;
  try {
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  } finally {
    Date.now = realNow;
  }
  await act(async () => { release({ ok: true, status: 200, json: () => Promise.resolve({ guestToken: 'g-1', status: 'in' }) }); });
  await waitFor(() => expect(container.textContent).toMatch(/You're in\. Maya can see it\./));
  expect(container.textContent).not.toMatch(/Now say where/);
});
