/**
 * Somebody on a plan's link who is going can put a place up for the vote in their own words.
 */
const React = require('react');
const { render, screen, fireEvent, waitFor } = require('@testing-library/react');
const GuestInvite = require('../website/GuestInvite').default;

const TOKEN = 'plan'.repeat(6);
const KEY = `flock_guest_${TOKEN}`;
const ME = { guestToken: '11111111-2222-4333-8444-555555555555', name: 'Riley', status: 'in' };
const PLAN = {
  flock: { name: 'Friday Night Out', when: null, status: 'planning', chosenVenue: null },
  host: 'Maya',
  going: 2,
  people: [{ name: 'Maya', rsvp: 'in', kind: 'member' }, { name: 'Riley', rsvp: 'in', kind: 'guest' }],
  venues: [],
};
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

let sent;
// `vote` answers the vote; `plan` is read each time the page asks for it.
const open = async ({ me = ME, plan = () => PLAN, vote = () => reply(404, {}) } = {}) => {
  window.localStorage.clear();
  if (me) window.localStorage.setItem(KEY, JSON.stringify(me));
  window.history.pushState({}, '', `/i/${TOKEN}`);
  sent = [];
  global.fetch = jest.fn((url, opts = {}) => {
    const route = String(url).replace(/^.*\/api\/guest\/[^/?]+/, '');
    if (route === '') return reply(200, plan());
    if (route !== '/vote') return reply(404, {});
    sent.push(JSON.parse(opts.body));
    return vote(sent.length);
  });
  render(React.createElement(GuestInvite));
  await screen.findByRole('heading', { level: 1, name: /friday night out/i });
};
const box = () => screen.queryByLabelText(/^(Add|Put) (a|another) place to (the|a) vote$/);
const add = (text) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
};
afterEach(() => { window.history.pushState({}, '', '/'); });

test('a plan with no place: the place goes up with their vote on it, and the box is ready for another', async () => {
  let venues = [];
  await open({
    plan: () => ({ ...PLAN, venues }),
    vote: () => { venues = [{ venue_name: 'Taco Spot', votes: 1 }]; return reply(201, { venues, venueName: 'Taco Spot' }); },
  });
  expect(screen.getByText('Nobody has suggested a place yet.')).toBeInTheDocument();
  add('  Taco Spot ');
  expect(await screen.findByText('Counted. You picked Taco Spot.')).toBeInTheDocument();
  expect(sent).toEqual([{ guestToken: ME.guestToken, place: 'Taco Spot' }]);
  expect(screen.getByRole('button', { name: /Taco Spot/ }).getAttribute('aria-pressed')).toBe('true');
  expect(box().value).toBe('');
  expect(JSON.parse(window.localStorage.getItem(KEY)).vote).toBe('Taco Spot');
});

test('a place that is up already, in any spelling, is voted for and not put up again', async () => {
  const venues = [{ venue_name: 'Taco Spot', votes: 1 }];
  await open({ plan: () => ({ ...PLAN, venues }), vote: () => reply(201, { venues }) });
  add('taco  SPOT');
  expect(await screen.findByText('Counted. You picked Taco Spot.')).toBeInTheDocument();
  expect(sent).toEqual([{ guestToken: ME.guestToken, venueName: 'Taco Spot' }]);
});

test("the plan's own spelling is the one kept, when the place went up meanwhile", async () => {
  const venues = [{ venue_name: 'Taco Spot', votes: 2 }];
  await open({ vote: () => reply(201, { venues, venueName: 'Taco Spot' }) });
  add('taco spot');
  expect(await screen.findByText('Counted. You picked Taco Spot.')).toBeInTheDocument();
  expect(JSON.parse(window.localStorage.getItem(KEY)).vote).toBe('Taco Spot');
});

test.each([
  [400, 'A place cannot have a link, a handle or a phone number in it'],
  [409, 'There is no room for another place on this plan. Vote for one that is up.'],
])('a place the server turns away (%i) says why and stays in the box', async (status, error) => {
  await open({ vote: () => reply(status, { error }) });
  add('tacos at www.tacos.com');
  expect(await screen.findByText(error)).toBeInTheDocument();
  expect(box().value).toBe('tacos at www.tacos.com');
});

test('an empty box takes the tap and sends nothing', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(document.activeElement).toBe(box());
  expect(sent).toEqual([]);
});

test('no box before an answer, and the line says what opens it', async () => {
  await open({ me: null });
  expect(box()).toBeNull();
  expect(screen.getByText('Nobody has suggested a place yet. Answer above first, then you can.')).toBeInTheDocument();
});

test.each([
  ['out', { me: { ...ME, status: 'out' } }],
  ['locked in', { plan: () => ({ ...PLAN, flock: { ...PLAN.flock, status: 'confirmed', chosenVenue: 'Kome' } }) }],
  ['full', { plan: () => ({ ...PLAN, venues: Array.from({ length: 12 }, (_, i) => ({ venue_name: `Place ${i + 1}`, votes: 0 })) }) }],
])('no box: %s', async (_, opts) => {
  await open(opts);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(box()).toBeNull();
});
