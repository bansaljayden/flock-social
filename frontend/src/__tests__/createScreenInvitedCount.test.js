const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const CreateScreen = require('../screens/CreateScreen').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');
const CREATE_SRC = read('..', 'screens', 'CreateScreen.js');
const FLOCKS_ROUTE_SRC = read('..', '..', '..', 'backend', 'routes', 'flocks.js');

// Every parameter CreateScreen takes, read off its own signature.
const PARAMS = (() => {
  const start = CREATE_SRC.indexOf('export default function CreateScreen({');
  const block = CREATE_SRC.slice(start, CREATE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();

const Stub = () => null;
const Toggle = ({ on, onChange, label }) => (
  React.createElement('button', { role: 'switch', 'aria-checked': !!on, 'aria-label': label, onClick: onChange })
);

// A form ready to send: a name and two people, so the button makes a flock
// (one person would open a direct message instead).
const ANA = { id: 2, name: 'Ana' };
const BEN = { id: 3, name: 'Ben' };
function props(overrides = {}) {
  const out = {};
  for (const name of PARAMS) {
    out[name] = /^(set|handle|show|start|persist|on[A-Z])/.test(name) ? jest.fn() : undefined;
  }
  return {
    ...out,
    DialogBehavior: Stub,
    ListSkeleton: Stub,
    SearchInputLocal: Stub,
    Toggle,
    formatEventTime: () => 'Fri 8:00 PM',
    isServerId: () => true,
    resolveEventTime: () => new Date('2026-11-06T20:00:00Z'),
    resolveVenuePhoto: (url) => (url ? `https://api.test${url}` : null),
    authUser: { id: 1, name: 'Ren' },
    colors: {},
    styles: {},
    emailConfirmLine: null,
    flockBudgetContext: 'dinner',
    flockCashPool: false,
    flockGhostMode: true,
    flockDate: 'today',
    flockTime: '20:00',
    flockFriends: [ANA, BEN],
    flockName: 'Friday',
    flockNameError: '',
    inviteResults: [],
    inviteSearch: '',
    inviteSearchError: '',
    inviteSearching: false,
    isLoading: false,
    nameFromEventRef: { current: '' },
    needsEmailVerification: () => false,
    newlyCreatedFlockRef: { current: null },
    selectedVenueForCreate: null,
    suggestedUsers: [],
    ...overrides,
  };
}

const FLOCK = { id: 77, name: 'Friday', creator_id: 1, event_time: '2026-11-06T20:00:00Z' };
const PARTLY = /^Invited \d+ of \d+\. The rest can join from the invite link\.$/;

async function createWith(answer) {
  api.createFlock.mockResolvedValue(answer);
  api.createFlockInviteLink.mockResolvedValue({ url: 'https://flock.test/i/abc' });
  const p = props();
  render(React.createElement(CreateScreen, p));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
  expect(api.createFlock).toHaveBeenCalledTimes(1);
  expect(api.createFlock.mock.calls[0][0].invited_user_ids).toEqual([ANA.id, BEN.id]);
  return p;
}

const partlyToasts = (p) => p.showToast.mock.calls.map((c) => c[0]).filter((t) => PARTLY.test(t));

beforeEach(() => {
  jest.clearAllMocks();
});

test('the harness reads the whole signature, and the answer below is the server\'s own shape', () => {
  expect(PARAMS.length).toBeGreaterThan(40);
  expect(PARAMS).toEqual(expect.arrayContaining(['showToast', 'flockFriends', 'resolveEventTime', 'suggestedUsers']));
  expect(FLOCKS_ROUTE_SRC).toMatch(/res\.status\(201\)\.json\(\{ flock, invited_user_ids: invitedUids \}\);/);
});

test('a flock the server seats only partly says how many invites went out', async () => {
  const p = await createWith({ flock: FLOCK, invited_user_ids: [ANA.id] });
  expect(partlyToasts(p)).toEqual(['Invited 1 of 2. The rest can join from the invite link.']);
  // The plan is still made, and the made step is up.
  expect(p.setSelectedFlockId).toHaveBeenCalledWith(FLOCK.id);
  expect(screen.queryByRole('button', { name: /Create flock/ })).toBeNull();
});

test('a flock the server seats nobody on says 0 of 2', async () => {
  const p = await createWith({ flock: FLOCK, invited_user_ids: [] });
  expect(partlyToasts(p)).toEqual(['Invited 0 of 2. The rest can join from the invite link.']);
});

test('a flock that seats everyone asked says nothing about the rest', async () => {
  const p = await createWith({ flock: FLOCK, invited_user_ids: [ANA.id, BEN.id] });
  expect(partlyToasts(p)).toEqual([]);
  expect(p.setSelectedFlockId).toHaveBeenCalledWith(FLOCK.id);
});

test('a place picked by name alone is shown with what the server found out about it', async () => {
  api.createFlock.mockResolvedValue({
    flock: {
      ...FLOCK, venue_name: 'Oakwood', venue_id: 'ChIJ1', venue_address: '4 Elm St', venue_rating: 4.4,
      venue_photo_url: '/api/venues/photo?ref=abc', venue_latitude: 40.6, venue_longitude: -75.3,
    },
    invited_user_ids: [ANA.id, BEN.id],
  });
  api.createFlockInviteLink.mockResolvedValue({ url: 'https://flock.test/i/abc' });
  api.sendMessage.mockResolvedValue({ message: { id: 5 } });
  const p = props({ selectedVenueForCreate: { name: 'Oakwood', place_id: 'ChIJ1' } });
  render(React.createElement(CreateScreen, p));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
  const [made] = p.setFlocks.mock.calls[0][0]([]);
  const photo = 'https://api.test/api/venues/photo?ref=abc';
  expect(made).toMatchObject({ venueAddress: '4 Elm St', venuePhoto: photo, venueRating: 4.4, venueLat: 40.6, venueLng: -75.3 });
  expect(made.messages[0].venue_data).toMatchObject({ addr: '4 Elm St', photo_url: photo, rating: 4.4, lat: 40.6, lng: -75.3 });
});

test('a plan made after they have left the form is listed, and does not replace the plan now open', async () => {
  let answer;
  api.createFlock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  api.createFlockInviteLink.mockResolvedValue({ url: 'https://flock.test/i/abc' });
  const p = props();
  const { unmount } = render(React.createElement(CreateScreen, p));
  fireEvent.click(screen.getByRole('button', { name: /Create flock/ }));
  unmount();
  await act(async () => { answer({ flock: FLOCK, invited_user_ids: [ANA.id, BEN.id] }); });
  expect(p.setFlocks).toHaveBeenCalledTimes(1);
  expect(p.setSelectedFlockId).not.toHaveBeenCalled();
  expect(p.showToast).toHaveBeenCalledWith('Friday is in your plans.');
  expect(p.setIsLoading).toHaveBeenLastCalledWith(false);
});

test('an answer without the list claims nobody was left out, and the plan is still made', async () => {
  // The last one carries a list on the flock row, where the old line looked;
  // that is not the server's echo, and it is not read.
  for (const answer of [{ flock: FLOCK }, { flock: FLOCK, invited_user_ids: null }, { flock: { ...FLOCK, invited_user_ids: [ANA.id] } }]) {
    jest.clearAllMocks();
    const p = await createWith(answer);
    expect(partlyToasts(p)).toEqual([]);
    expect(p.setSelectedFlockId).toHaveBeenCalledWith(FLOCK.id);
    cleanup();
  }
});

test('an invite search that failed is asked again for the same name', () => {
  const p = props({ inviteSearch: 'sam', inviteSearchError: 'Search is not responding. Try again in a moment.' });
  render(React.createElement(CreateScreen, p));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(p.handleInviteSearch).toHaveBeenCalledWith('sam');
});
