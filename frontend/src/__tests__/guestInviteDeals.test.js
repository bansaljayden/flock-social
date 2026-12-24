/** A verified venue's deal on a plan's page: in the vote beside its name, and in the Where line once it is the place. */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import GuestInvite from '../website/GuestInvite';

const TOKEN = 'k'.repeat(24);
const ME = ['1'.repeat(8), '1'.repeat(4), `4${'1'.repeat(3)}`, `8${'1'.repeat(3)}`, '1'.repeat(12)].join('-');
const WINGS = { title: 'Half-price wings', time_slot: 'All Day', days: 'Tuesday' };
const SOUP = { title: 'Free soup', time_slot: null, days: null };
const inDays = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString();
const planOf = (flock = {}, venues = []) => ({
  flock: { name: 'Night out', when: inDays(3), status: 'planning', chosenVenue: null, weekly: null, ...flock },
  host: 'Maya', unclaimed: true, going: 1, full: false, guestsFull: false,
  people: [{ name: 'Maya', rsvp: 'in', kind: 'guest', isHost: true }], budget: null, reconfirm: null, venues,
});
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

// `voted` is what is up for the vote from the first vote on.
const open = (plan, voted = plan.venues) => {
  window.history.pushState({}, '', `/w/${TOKEN}`);
  let venues = plan.venues;
  global.fetch = jest.fn((url) => {
    if (/\/vote$/.test(url)) {
      venues = voted;
      return reply(201, { venues });
    }
    return reply(200, /\/me$/.test(url) ? { name: 'Sam', status: 'in', isHost: false } : { ...plan, venues });
  });
  return render(<GuestInvite />);
};
const row = (name) => screen.getByText(name, { selector: '.gi-venue-name' }).closest('li');
const where = () => screen.getByText('Where').closest('.gi-fact');
const deals = (within_) => [...within_.querySelectorAll('[data-deal-line]')].map((line) => line.textContent.replace(/\u00a0/g, ' '));

beforeEach(() => window.localStorage.clear());
afterEach(() => window.history.pushState({}, '', '/'));

test('each place in the vote carries its own, inside the button that votes', async () => {
  window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: ME, name: 'Sam', status: 'in' }));
  const venues = [{ venue_name: 'Kome', votes: 1, deal: WINGS }, { venue_name: 'Corner Pub', votes: 0 }, { venue_name: 'Soup Bar', votes: 0, deal: SOUP }];
  open(planOf({}, venues), [venues[0], { ...venues[1], votes: 1 }, { venue_name: 'Soup Bar', votes: 0 }]);
  await screen.findByText('Kome', { selector: '.gi-venue-name' });
  expect(deals(row('Kome'))).toEqual(['Half-price wings · All Day · Tuesday']);
  expect(deals(row('Corner Pub'))).toEqual([]);
  expect(deals(row('Soup Bar'))).toEqual(['Free soup']);
  const button = await within(row('Kome')).findByRole('button');
  expect(within(button).getByRole('img', { name: 'Deal' })).toBeInTheDocument();

  // The counts that come back with a vote carry the deals of that moment.
  fireEvent.click(within(row('Corner Pub')).getByRole('button'));
  await waitFor(() => expect(deals(row('Soup Bar'))).toEqual([]));
  expect(deals(row('Kome'))).toHaveLength(1);
});

test("the plan's own place has it in the Where line and not again in the vote", async () => {
  open(planOf({ chosenVenue: 'Kome', deal: WINGS }, [{ venue_name: 'Kome', votes: 2, deal: WINGS }, { venue_name: 'Soup Bar', votes: 0, deal: SOUP }]));
  await screen.findByText('Kome', { selector: '.gi-venue-name' });
  expect(deals(where())).toEqual(['Half-price wings · All Day · Tuesday']);
  expect(deals(row('Kome'))).toEqual([]);
  expect(deals(row('Soup Bar'))).toEqual(['Free soup']);
});

test('a place that is not up for a vote, and one whose deal came with the vote alone', async () => {
  const first = open(planOf({ status: 'confirmed', chosenVenue: 'Kome', deal: WINGS }));
  await waitFor(() => expect(deals(where())).toEqual(['Half-price wings · All Day · Tuesday']));
  first.unmount();
  open(planOf({ status: 'confirmed', chosenVenue: 'Kome' }, [{ venue_name: 'Kome', votes: 2, deal: SOUP }]));
  await waitFor(() => expect(deals(where())).toEqual(['Free soup']));
});

test('a plan that is over, and something that is not a deal, show none', async () => {
  const over = open(planOf({ status: 'cancelled', chosenVenue: 'Kome', deal: WINGS }, [{ venue_name: 'Soup Bar', votes: 1, deal: SOUP }]));
  await screen.findByRole('heading', { level: 1, name: 'Night out' });
  expect(deals(over.container)).toEqual([]);
  over.unmount();
  const { container } = open(planOf({ chosenVenue: 'Kome', deal: 'Half-price wings' }, [{ venue_name: 'Soup Bar', votes: 1, deal: { title: ' ' } }]));
  await screen.findByText('Soup Bar', { selector: '.gi-venue-name' });
  expect(deals(container)).toEqual([]);
});
