/**
 * The step after a plan is made names the friends who were invited with it, and offers the link
 * for anyone else.
 */

const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, cleanup, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn(), hapticSelection: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const CreateScreen = require('../screens/CreateScreen').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('..', 'App.js');
const CREATE_SRC = read('..', 'screens', 'CreateScreen.js');

function lift(name) {
  const start = APP.indexOf(`const ${name} = (`);
  expect(start).toBeGreaterThan(-1);
  const end = APP.indexOf('\n};\n', start);
  return APP.slice(start, end + '\n};'.length);
}
const resolveEventTime = new Function(`${lift('parseHourChoice')}\n${lift('resolveEventTime')}\nreturn resolveEventTime;`)();

const PARAMS = (() => {
  const start = CREATE_SRC.indexOf('export default function CreateScreen({');
  const block = CREATE_SRC.slice(start, CREATE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();

const Stub = () => null;
const ANA = { id: 2, name: 'Ana Ruiz' };
const BEN = { id: 3, name: 'Ben' };
function props(overrides = {}) {
  const out = {};
  for (const name of PARAMS) {
    out[name] = /^(set|handle|show|start|persist|send|on[A-Z])/.test(name) ? jest.fn() : undefined;
  }
  return {
    ...out,
    DialogBehavior: Stub,
    ListSkeleton: Stub,
    SearchInputLocal: Stub,
    Toggle: Stub,
    formatEventTime: () => 'Fri 8:00 PM',
    isServerId: () => true,
    resolveEventTime,
    resolveVenuePhoto: () => null,
    authUser: { id: 1, name: 'Ren' },
    colors: {},
    styles: {},
    emailConfirmLine: null,
    flockBudgetContext: 'dinner',
    flockCashPool: false,
    flockGhostMode: true,
    flockDate: 'Tonight',
    flockTime: '8 PM',
    flockFriends: [ANA, BEN],
    flockName: 'Bowling',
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
    waitingDmIds: new Set(),
    ...overrides,
  };
}

// Sunday 20 December 2026, 7 PM on this machine's clock.
const SUNDAY_EVENING = new Date(2026, 11, 20, 19, 0);

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(SUNDAY_EVENING);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const api = require('../services/api');

async function make(resp, over = {}) {
  api.createFlock.mockResolvedValue(resp);
  api.createFlockInviteLink.mockReturnValue(new Promise(() => {}));
  render(React.createElement(CreateScreen, props(over)));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
}
const FLOCK = { id: 5, name: 'Bowling', creator_id: 1, event_time: '2026-12-20T20:00:00' };

describe('the made step', () => {
  test('names the friends the server took an invite for', async () => {
    await make({ flock: FLOCK, invited_user_ids: [2, 3] });
    expect(screen.getByText('Ana Ruiz and Ben are invited. Send the link to anyone else.')).toBeTruthy();
    expect(screen.queryByText('Now put it where your friends already are.')).toBeNull();
  });

  test('leaves out a friend whose invite did not go through', async () => {
    await make({ flock: FLOCK, invited_user_ids: [3] });
    expect(screen.getByText('Ben is invited. Send the link to anyone else.')).toBeTruthy();
  });

  test('with nobody invited, asks for the link as before', async () => {
    await make({ flock: FLOCK, invited_user_ids: [] }, { flockFriends: [] });
    expect(screen.getByText('Now put it where your friends already are.')).toBeTruthy();
  });

  test('a long list stops at three names', async () => {
    const five = [ANA, BEN, { id: 4, name: 'Cal' }, { id: 6, name: 'Dee' }, { id: 7, name: 'Eli' }];
    await make({ flock: FLOCK, invited_user_ids: [2, 3, 4, 6, 7] }, { flockFriends: five });
    expect(screen.getByText('Ana Ruiz, Ben, Cal and 2 more are invited. Send the link to anyone else.')).toBeTruthy();
  });
});
