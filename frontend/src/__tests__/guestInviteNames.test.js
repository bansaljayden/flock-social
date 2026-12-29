/** The name on an answer: as the others read it, and what happens when somebody has it already. */
const React = require('react');
const { render, screen, fireEvent, waitFor } = require('@testing-library/react');
const GuestInvite = require('../website/GuestInvite').default;

const TOKEN = 'b'.repeat(24);
const KEY = `flock_guest_${TOKEN}`;
const RILEY = ['6'.repeat(8), '6'.repeat(4), `4${'6'.repeat(3)}`, `8${'6'.repeat(3)}`, '6'.repeat(12)].join('-');
const TAKEN = 'Someone already answered as that name. If that was you, open the link in the app or browser you answered in. If not, add a last initial.';
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const plan = (over) => ({
  flock: { name: 'Dinner Friday', when: null, status: 'planning', chosenVenue: null }, host: 'Sam', unclaimed: true,
  going: 1, full: false, guestsFull: false, people: [{ name: 'Sam', rsvp: 'in', kind: 'guest', isHost: true }],
  venues: [], budget: null, reconfirm: null, ...over,
});
const open = async (data, routes = {}) => {
  global.fetch = jest.fn((url) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    return routes[route] ? routes[route]() : route === '' ? reply(200, data) : reply(200, { name: 'Riley', status: 'in', isHost: false, reconfirmed: false });
  });
  const page = render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
  return page;
};
const field = () => screen.getByLabelText('Your first name');
const said = () => document.querySelector('#gi-problem-rsvp').textContent;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.pushState({}, '', `/w/${TOKEN}`);
});
afterEach(() => { window.history.pushState({}, '', '/'); });

test.each([
  ['Riley Baker', [{ name: 'Riley', rsvp: 'in', kind: 'guest' }], 'Riley'],
  ['Riley Baker', [{ name: 'Riley B', rsvp: 'in', kind: 'guest' }, { name: 'Riley', rsvp: 'in', kind: 'guest' }], 'Riley B'],
  ['Riley', [{ name: 'Riley', rsvp: 'in', kind: 'guest' }], 'Riley'],
])('%s is answering as the others read it', async (typed, people, shown) => {
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: RILEY, name: typed, status: 'in' }));
  await open(plan({ people }));
  expect(screen.getByText('Answering as', { exact: false }).textContent).toMatch(new RegExp(`Answering as ${shown}\\.`));
  // The whole of it is still there to change.
  fireEvent.click(screen.getByRole('button', { name: 'Change name' }));
  expect(field()).toHaveValue(typed);
});

test('a new name the plan will not take leaves their answer theirs', async () => {
  const REFUSED = 'That name cannot be used on this flock. Try a different one.';
  window.localStorage.setItem(KEY, JSON.stringify({ guestToken: RILEY, name: 'Riley', status: 'in' }));
  await open(plan(), { '/rsvp': () => reply(403, { code: 'NAME_NOT_ALLOWED', error: REFUSED }) });
  fireEvent.click(screen.getByRole('button', { name: 'Change name' }));
  fireEvent.change(field(), { target: { value: 'Alex' } });
  fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
  await waitFor(() => expect(said()).toBe(REFUSED));
  expect(field()).toHaveValue('Alex');
  expect(field()).toHaveAttribute('aria-invalid', 'true');
  expect(JSON.parse(window.localStorage.getItem(KEY))).toMatchObject({ guestToken: RILEY, name: 'Riley', status: 'in' });
});

describe('a name somebody has already', () => {
  const answerAs = async (typed, data = plan()) => {
    await open(data, { '/rsvp': () => reply(409, { code: 'NAME_TAKEN', error: TAKEN, nameTaken: true }) });
    fireEvent.change(field(), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: "I'm in" }));
    await waitFor(() => expect(said()).not.toBe(''));
  };

  test('is said under the field, which gets the focus and keeps what was typed', async () => {
    await answerAs('Riley');
    expect(said()).toBe(TAKEN);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveValue('Riley');
    await waitFor(() => expect(field()).toHaveFocus());
    const line = document.querySelector('#gi-problem-rsvp');
    expect(field().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(screen.getByRole('button', { name: "I'm in" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(field(), { target: { value: 'Riley B' } });
    expect(said()).toBe('');
    expect(field()).not.toHaveAttribute('aria-invalid');
  });

  test.each(['Sam', 'sam', 'Sam Baker'])('%s, the host on another phone, is told how to be the host here', async (typed) => {
    await answerAs(typed);
    expect(said()).toBe(`${TAKEN} Started this plan? On the phone you used, tap "Copy a link for my other phone" and open it here.`);
  });

  test('the host changing their own name is on that phone already', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ guestToken: RILEY, name: 'Sam', status: 'in', host: true }));
    await open(plan(), {
      '/me': () => reply(200, { name: 'Sam', status: 'in', isHost: true, reconfirmed: false }),
      '/rsvp': () => reply(409, { code: 'NAME_TAKEN', error: TAKEN, nameTaken: true }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change name' }));
    fireEvent.change(field(), { target: { value: 'Sam B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(said()).toBe(TAKEN));
  });

  test('a plan of the app has no such link', async () => {
    await answerAs('Sam', plan({ unclaimed: false, people: [{ name: 'Sam', rsvp: 'in', kind: 'member' }] }));
    expect(said()).toBe(TAKEN);
  });
});
