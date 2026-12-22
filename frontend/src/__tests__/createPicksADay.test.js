/**
 * Start a flock picks a day by a word (Tonight, This Weekend...) or, for the days after
 * tomorrow, by its date. A plan for one person goes as a direct message, unless their
 * friend request already carries a message from here.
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

describe('a day by its date', () => {
  test('a date resolves to that day at the hour picked, whatever today is', () => {
    const d = resolveEventTime('2026-12-25', '8 PM', SUNDAY_EVENING);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 25, 20, 0]);
  });

  test('the word chips still resolve as before', () => {
    const d = resolveEventTime('Tomorrow', '9 PM', SUNDAY_EVENING);
    expect([d.getMonth(), d.getDate(), d.getHours()]).toEqual([11, 21, 21]);
  });

  test('the screen offers the six days after tomorrow, Saturday and Friday among them', () => {
    render(React.createElement(CreateScreen, props()));
    for (const label of ['Tue 22', 'Wed 23', 'Thu 24', 'Fri 25', 'Sat 26', 'Sun 27']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Mon 21' })).toBeNull();
  });

  test('tapping a date picks it, and the read-back names that day', () => {
    const p = props();
    const { rerender } = render(React.createElement(CreateScreen, p));
    fireEvent.click(screen.getByRole('button', { name: 'Sat 26' }));
    expect(p.setFlockDate).toHaveBeenCalledWith('2026-12-26');
    rerender(React.createElement(CreateScreen, { ...p, flockDate: '2026-12-26' }));
    expect(screen.getByRole('button', { name: 'Sat 26' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Saturday, Dec 26, 8:00 PM')).toBeTruthy();
  });

  test('a date that has gone by goes back to Tonight', () => {
    const p = props({ flockDate: '2026-12-18' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockDate).toHaveBeenCalledWith('Tonight');
  });

  test('a date that has come round by the time the plan is made follows the Tonight rule', () => {
    const late = resolveEventTime('2026-12-23', '8 PM', new Date(2026, 11, 23, 21, 0));
    expect([late.getMonth(), late.getDate(), late.getHours()]).toEqual([11, 24, 20]);
    const early = resolveEventTime('2026-12-23', '8 PM', new Date(2026, 11, 23, 10, 0));
    expect([early.getMonth(), early.getDate(), early.getHours()]).toEqual([11, 23, 20]);
    const tomorrow = resolveEventTime('2026-12-24', '8 PM', new Date(2026, 11, 23, 21, 0));
    expect([tomorrow.getMonth(), tomorrow.getDate(), tomorrow.getHours()]).toEqual([11, 24, 20]);
  });

  test('a date that has come round to today becomes Tonight, so a passed hour is not kept', () => {
    const p = props({ flockDate: '2026-12-20' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockDate).toHaveBeenCalledWith('Tonight');
  });
});

describe('a plan for one person whose friend request already carries a message', () => {
  test('stays on the screen and says why, instead of sending a message that would be refused', () => {
    const p = props({ flockFriends: [ANA], waitingDmIds: new Set(['2']) });
    render(React.createElement(CreateScreen, p));
    expect(screen.getByText('Ana has not accepted yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Message Ana/ }));
    expect(p.startNewDmWithUser).not.toHaveBeenCalled();
    expect(p.sendPlanToDm).not.toHaveBeenCalled();
    expect(p.showToast).toHaveBeenCalledWith('Ana has not accepted your friend request yet. Plans can go to them once they do.', 'info');
  });

  test('an empty form still opens their conversation', () => {
    const p = props({ flockFriends: [ANA], waitingDmIds: new Set(['2']), flockName: '', flockDate: 'Tonight', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    fireEvent.click(screen.getByRole('button', { name: /Message Ana/ }));
    expect(p.startNewDmWithUser).toHaveBeenCalled();
    expect(p.showToast).not.toHaveBeenCalled();
  });

  test('the read-back does not hang the place off that sentence', () => {
    const p = props({ flockFriends: [ANA], waitingDmIds: new Set(['2']), selectedVenueForCreate: { name: 'Kome', place_id: 'k1' } });
    render(React.createElement(CreateScreen, p));
    expect(screen.getByText('Ana has not accepted yet')).toBeTruthy();
    expect(screen.queryByText(/has not accepted yet at Kome/)).toBeNull();
  });

  test('anyone else still gets the plan as a direct message', () => {
    const p = props({ flockFriends: [ANA], waitingDmIds: new Set(['9']) });
    render(React.createElement(CreateScreen, p));
    expect(screen.getByText('Just Ana Ruiz')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Message Ana/ }));
    expect(p.startNewDmWithUser).toHaveBeenCalledTimes(1);
    expect(p.sendPlanToDm).toHaveBeenCalledTimes(1);
  });

  test('App.js hands the screen the people whose request already carries a message', () => {
    expect(APP).toMatch(/const waitingDmIds = useMemo\(\(\) => new Set\(directMessages\n\s+\.filter\(\(d\) => d && hasWaiting\(d\.messages\)\)/);
    const props = APP.slice(APP.indexOf('const createScreenProps = {'), APP.indexOf('<CreateScreen {...createScreenProps} />'));
    expect(props).toMatch(/\n\s+waitingDmIds,\n/);
  });

  test('the refusal from the server is not shown with a success tick', () => {
    expect(APP).toMatch(/a message from you with your friend request\. You can write more once they accept\.`, 'info'\);/);
  });
});

describe('an hour that has gone by tonight', () => {
  const hourChip = (t) => screen.getByRole('button', { name: t });

  test('a past hour cannot be picked for tonight, and the form moves on to the next one still ahead', () => {
    jest.setSystemTime(new Date(2026, 11, 20, 22, 15));
    const p = props({ flockDate: 'Tonight', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    for (const t of ['7 PM', '8 PM', '9 PM', '10 PM']) expect(hourChip(t).disabled).toBe(true);
    expect(hourChip('11 PM').disabled).toBe(false);
    expect(p.setFlockTime).toHaveBeenCalledWith('11 PM');
    expect(p.setFlockDate).not.toHaveBeenCalledWith('Tomorrow');
  });

  test('with no hour left tonight the form moves to tomorrow, and Tonight cannot be picked', () => {
    jest.setSystemTime(new Date(2026, 11, 20, 23, 20));
    const p = props({ flockDate: 'Tonight', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockDate).toHaveBeenCalledWith('Tomorrow');
    expect(screen.getByRole('button', { name: 'Tonight' }).disabled).toBe(true);
  });

  test('another day keeps every hour', () => {
    jest.setSystemTime(new Date(2026, 11, 20, 22, 15));
    const p = props({ flockDate: 'Tomorrow', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    for (const t of ['7 PM', '8 PM', '9 PM', '10 PM', '11 PM']) expect(hourChip(t).disabled).toBe(false);
    expect(p.setFlockTime).not.toHaveBeenCalled();
  });

  test('an hour that passes with the screen open moves on within the minute', () => {
    jest.setSystemTime(new Date(2026, 11, 20, 20, 59, 30));
    const p = props({ flockDate: 'Tonight', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockTime).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(40000); });
    expect(p.setFlockTime).toHaveBeenCalledWith('10 PM');
  });
});

describe('another day', () => {
  test("the phone's date picker reaches any day up to a year out, New Year's Eve among them", () => {
    const p = props();
    render(React.createElement(CreateScreen, p));
    const pick = screen.getByLabelText('Pick another day');
    expect(pick.getAttribute('min')).toBe('2026-12-20');
    expect(pick.getAttribute('max')).toBe('2027-12-20');
    fireEvent.change(pick, { target: { value: '2026-12-31' } });
    expect(p.setFlockDate).toHaveBeenLastCalledWith('2026-12-31');
    fireEvent.change(pick, { target: { value: '2026-12-20' } });
    expect(p.setFlockDate).toHaveBeenLastCalledWith('Tonight');
    fireEvent.change(pick, { target: { value: '2026-12-21' } });
    expect(p.setFlockDate).toHaveBeenLastCalledWith('Tomorrow');
    p.setFlockDate.mockClear();
    fireEvent.change(pick, { target: { value: '2028-01-05' } });
    fireEvent.change(pick, { target: { value: '2026-12-19' } });
    expect(p.setFlockDate).not.toHaveBeenCalled();
  });

  test('a day picked past the chips shows as its own chip and is read back in full', () => {
    render(React.createElement(CreateScreen, props({ flockDate: '2026-12-31' })));
    expect(screen.getByRole('button', { name: 'Thu 31' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Thursday, Dec 31, 8:00 PM')).toBeTruthy();
  });
});
