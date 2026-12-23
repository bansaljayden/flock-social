/** The plan page with places up for the vote that nobody votes for yet. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');

jest.mock('../components/ui/MapsChooser', () => ({
  __esModule: true,
  default: () => null,
  openMapsChooser: jest.fn(() => true),
  closeMapsChooser: jest.fn(),
}));
jest.mock('../services/api', () => ({
  __esModule: true,
  submitVenueFeedback: jest.fn(),
  getTableSummaries: jest.fn(() => Promise.resolve({})),
  getTableSummary: jest.fn(() => Promise.resolve(null)),
  isLoggedIn: jest.fn(() => false),
}));

const FlockDetail = require('../screens/FlockDetail').default;

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const DETAIL_SRC = read('screens', 'FlockDetail.js');
const PARAMS = (() => {
  const from = DETAIL_SRC.indexOf('export default function FlockDetail({');
  const to = DETAIL_SRC.indexOf('}) {', from);
  return DETAIL_SRC.slice(from, to).split('\n').slice(1).map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean).flatMap((l) => l.split(',')).map((w) => w.trim()).filter(Boolean);
})();

const NOW = new Date(2026, 10, 3, 12, 0, 0);
const AT = new Date(2026, 10, 5, 20, 0, 0);
const HOST = { id: 9, name: 'Casey Hart', status: 'accepted' };

const plan = (extra = {}) => ({
  id: 52,
  name: 'Bowling',
  host: 'Casey Hart',
  creatorId: 9,
  status: 'planning',
  venue: 'Strike & Spare Lanes',
  venueId: 'ChIJstrikeSpare01',
  venueAddress: '301 Alley Rd',
  venueLat: 40.6,
  venueLng: -75.4,
  eventTime: AT.toISOString(),
  time: 'Thu 8:00 PM',
  members: [HOST],
  guests: [],
  votes: [],
  ...extra,
});

const props = (flock) => {
  const p = {};
  for (const name of PARAMS) p[name] = jest.fn();
  return Object.assign(p, {
    DialogBehavior: () => null,
    MissingFlockPanel: () => null,
    authUser: { id: 9 },
    checkinSaving: false,
    colors: {},
    confirmingPlan: false,
    crowdPredictions: {},
    feedbackState: { crowdLevel: null, priceWorth: null, rating: null },
    feedbackSubmitting: false,
    getSelectedFlock: () => flock,
    recapSharing: false,
    rerunningFlockId: null,
    resolveEventTime: () => new Date(AT),
    rosterError: null,
    savingEventTime: false,
    showTimeEditor: false,
    slideFillRef: { current: null },
    slidePctRef: { current: 0 },
    slideRef: { current: null },
    slideStage: 'idle',
    slideThumbRef: { current: null },
    slidingRef: { current: false },
    styles: { card: {} },
    submittedFeedback: new Set(),
    timeEditDay: 'Tonight',
    timeEditHour: '9 PM',
    voteTotal: (v) => (v.voters || []).length,
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

const up = (venue, voters = []) => ({ venue, type: 'Venue', place_id: `ChIJ${venue}`, voters, guestCount: 0, unnamedVotes: 0 });
const show = (flock) => {
  const p = props(flock);
  render(React.createElement(FlockDetail, p));
  return p;
};
const rowFor = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

test('each place put up is a row reading 0, and the lock is the plan\'s own', () => {
  show(plan({ votes: [up('Kome'), up('Bolete')] }));
  expect(rowFor('Kome').textContent).toBe('Kome0');
  expect(rowFor('Bolete').textContent).toBe('Bolete0');
  expect(screen.getByRole('button', { name: 'Lock it in' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Lock in / })).toBeNull();
});

test('a vote on one of them is what outvotes the plan\'s place', () => {
  show(plan({ votes: [up('Kome', ['Maya']), up('Bolete')] }));
  expect(screen.getByRole('button', { name: 'Lock in Strike & Spare Lanes' })).toBeInTheDocument();
});

test('a tap votes for one with none, and taking a vote back leaves every place up', () => {
  const p = show(plan({ votes: [up('Kome', ['You']), up('Bolete')] }));
  fireEvent.click(rowFor('Bolete'));
  expect(p.updateFlockVotes.mock.calls[0][1].map((v) => [v.venue, v.voters])).toEqual([['Kome', []], ['Bolete', ['You']]]);
  fireEvent.click(rowFor('Kome'));
  expect(p.updateFlockVotes.mock.calls[1][1].map((v) => [v.venue, v.voters])).toEqual([['Kome', []], ['Bolete', []]]);
});
