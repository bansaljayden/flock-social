const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const CreateScreen = require('../screens/CreateScreen').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('..', 'App.js');
const PARAMS = (() => {
  const src = read('..', 'screens', 'CreateScreen.js');
  const start = src.indexOf('export default function CreateScreen({');
  return [...src.slice(start, src.indexOf('}) {', start)).matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();

const Stub = () => null;
const JAZZ = { name: 'Blue Hall', addr: '1 Elm St', event_name: 'Jazz Night', event_date: '2026-12-25', event_time: '20:00:00' };
const COMEDY = { name: 'Red Room', addr: '2 Oak St', event_name: 'Comedy Hour', event_date: '2026-12-26', event_time: '19:00:00' };
const KOME = { name: 'Kome', addr: '12 Main St', place_id: 'p-kome' };

// The form's state lives above the form, as in App.js, so it outlives a trip to Discover.
let form;
function Host() {
  const [open, setOpen] = React.useState(true);
  const [flockName, setFlockName] = React.useState('');
  const [venue, setVenue] = React.useState(null);
  const nameFromEventRef = React.useRef('');
  form = { flockName, venue, setVenue, setOpen };
  const fakes = {};
  for (const name of PARAMS) fakes[name] = /^(set|send|handle|show|start|persist|open|on[A-Z])/.test(name) ? () => {} : undefined;
  if (!open) return null;
  return React.createElement(CreateScreen, {
    ...fakes,
    DialogBehavior: Stub,
    ListSkeleton: Stub,
    SearchInputLocal: ({ id, initialValue, onCommit }) => (
      React.createElement('input', { id, value: initialValue || '', onChange: (e) => onCommit(e.target.value) })
    ),
    Toggle: Stub,
    formatEventTime: () => 'Fri 8:00 PM',
    isServerId: () => true,
    resolveEventTime: () => new Date('2026-12-18T20:00:00'),
    authUser: { id: 1, name: 'Ren' },
    colors: {},
    styles: {},
    emailConfirmLine: null,
    flockBudgetContext: 'dinner',
    flockCashPool: false,
    flockGhostMode: true,
    flockDate: 'Tonight',
    flockTime: '9 PM',
    flockFriends: [{ id: 2, name: 'Ana' }, { id: 3, name: 'Ben' }],
    flockName,
    flockNameError: '',
    inviteResults: [],
    inviteSearch: '',
    inviteSearchError: '',
    inviteSearching: false,
    isLoading: false,
    nameFromEventRef,
    needsEmailVerification: () => false,
    newlyCreatedFlockRef: { current: null },
    selectedVenueForCreate: venue,
    setFlockName,
    setSelectedVenueForCreate: setVenue,
    suggestedUsers: [],
  });
}

// Back to Discover, pick, and the form opens again.
const pick = (venue) => {
  act(() => form.setOpen(false));
  act(() => form.setVenue(venue));
  act(() => form.setOpen(true));
};
const nameBox = () => document.getElementById('flock-name-input');

beforeEach(() => { jest.clearAllMocks(); render(React.createElement(Host)); });
afterEach(cleanup);

test('another event brings its own name', () => {
  pick(JAZZ);
  expect(nameBox().value).toBe('Jazz Night');
  pick(COMEDY);
  expect(nameBox().value).toBe('Comedy Hour');
});

test("an event's name goes when the plan moves to a place that is not an event", () => {
  pick(JAZZ);
  pick(KOME);
  expect(nameBox().value).toBe('');
});

test('a name the person typed stays through every change of event', () => {
  pick(JAZZ);
  fireEvent.change(nameBox(), { target: { value: "Dana's birthday" } });
  pick(COMEDY);
  expect(nameBox().value).toBe("Dana's birthday");
  pick(KOME);
  expect(nameBox().value).toBe("Dana's birthday");
});

test('a venue can be taken off the plan, and an event takes its name and its fixed hour with it', async () => {
  pick(JAZZ);
  expect(screen.queryByText('Which day?')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove Blue Hall' }));
    await new Promise((done) => requestAnimationFrame(done));
  });
  expect(form.venue).toBeNull();
  expect(nameBox().value).toBe('');
  expect(screen.getByText('Which day?')).toBeTruthy();
  // The button that was tapped is gone, so the next thing to tap has the focus.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /Browse venues/ }));
});

test('a plan that was not made keeps the name it had', async () => {
  api.createFlock.mockRejectedValue(new Error('offline'));
  pick(JAZZ);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
  expect(api.createFlock).toHaveBeenCalledTimes(1);
  expect(nameBox().value).toBe('Jazz Night');
  pick(COMEDY);
  expect(nameBox().value).toBe('Comedy Hour');
});

test('App.js holds the name with the rest of the form', () => {
  const given = APP.slice(APP.indexOf('const createScreenProps = {'), APP.indexOf('<CreateScreen {...createScreenProps}'));
  expect(given).toMatch(/^\s+nameFromEventRef,$/m);
  expect(APP).toMatch(/const nameFromEventRef = useRef\(''\);/);
});
