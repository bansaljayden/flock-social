/**
 * Start a flock takes any time of day: an evening chip, or a time from the phone's clock
 * picker, which sits among the chips once picked. The plan page's time editor offers the same.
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
const DETAIL_SRC = read('..', 'screens', 'FlockDetail.js');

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
    flockDate: 'Tomorrow',
    flockTime: '8 PM',
    flockFriends: [ANA, BEN],
    flockName: 'Hike',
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

// Tuesday 22 December 2026, 4 PM on this machine's clock.
const TUESDAY_AFTERNOON = new Date(2026, 11, 22, 16, 0);
const at = (d) => [d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()];

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(TUESDAY_AFTERNOON);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe('a time from the clock resolves like an hour chip', () => {
  test('with its minutes, in the morning or the evening', () => {
    expect(at(resolveEventTime('Tomorrow', '10 AM', TUESDAY_AFTERNOON))).toEqual([11, 23, 10, 0]);
    expect(at(resolveEventTime('2026-12-26', '5:30 PM', TUESDAY_AFTERNOON))).toEqual([11, 26, 17, 30]);
    expect(at(resolveEventTime('Next Week', '11:45 AM', TUESDAY_AFTERNOON))).toEqual([11, 29, 11, 45]);
    expect(at(resolveEventTime('This Weekend', '9:15 AM', TUESDAY_AFTERNOON))).toEqual([11, 26, 9, 15]);
  });

  test('tonight at a time still ahead is today, and one already gone is tomorrow', () => {
    expect(at(resolveEventTime('Tonight', '4:30 PM', TUESDAY_AFTERNOON))).toEqual([11, 22, 16, 30]);
    expect(at(resolveEventTime('Tonight', '3:45 PM', TUESDAY_AFTERNOON))).toEqual([11, 23, 15, 45]);
    expect(at(resolveEventTime('Tonight', '10 AM', TUESDAY_AFTERNOON))).toEqual([11, 23, 10, 0]);
  });

  test('a picked day that has come round keeps the minutes under the Tonight rule', () => {
    expect(at(resolveEventTime('2026-12-22', '6:30 PM', TUESDAY_AFTERNOON))).toEqual([11, 22, 18, 30]);
    expect(at(resolveEventTime('2026-12-22', '9:30 AM', TUESDAY_AFTERNOON))).toEqual([11, 23, 9, 30]);
  });

  test('the hour chips resolve to whole hours as before, and no time at all is still 9 PM', () => {
    expect(at(resolveEventTime('Tonight', '9 PM', TUESDAY_AFTERNOON))).toEqual([11, 22, 21, 0]);
    expect(at(resolveEventTime('Tomorrow', '7 PM', TUESDAY_AFTERNOON))).toEqual([11, 23, 19, 0]);
    expect(at(resolveEventTime('Tonight', 'soon', TUESDAY_AFTERNOON))).toEqual([11, 22, 21, 0]);
    expect(at(resolveEventTime('Tonight', '5:75 PM', TUESDAY_AFTERNOON))).toEqual([11, 22, 21, 0]);
  });
});

describe('Start a flock offers Another time beside the evening chips', () => {
  test('the picker opens on the time in hand', () => {
    render(React.createElement(CreateScreen, props()));
    const field = screen.getByLabelText('Pick another time');
    expect(field.type).toBe('time');
    expect(field.value).toBe('20:00');
    expect(field.closest('label').textContent).toBe('Another time');
  });

  test('picking a time sets it, written the way the chips are', () => {
    const p = props();
    render(React.createElement(CreateScreen, p));
    fireEvent.change(screen.getByLabelText('Pick another time'), { target: { value: '10:30' } });
    expect(p.setFlockTime).toHaveBeenCalledTimes(1);
    expect(p.setFlockTime).toHaveBeenCalledWith('10:30 AM');
    fireEvent.change(screen.getByLabelText('Pick another time'), { target: { value: '17:00' } });
    expect(p.setFlockTime).toHaveBeenLastCalledWith('5 PM');
  });

  test('the picked time is a pressed chip in clock order, and the read-back names it', () => {
    render(React.createElement(CreateScreen, props({ flockTime: '5:30 PM' })));
    const chips = ['5:30 PM', '7 PM', '8 PM', '9 PM', '10 PM', '11 PM'].map((name) => screen.getByRole('button', { name }));
    expect(chips[0].getAttribute('aria-pressed')).toBe('true');
    expect(chips[2].getAttribute('aria-pressed')).toBe('false');
    for (let i = 1; i < chips.length; i += 1) {
      // eslint-disable-next-line no-bitwise
      expect(chips[i - 1].compareDocumentPosition(chips[i]) & 4).toBe(4);
    }
    expect(screen.getByText('Wednesday, Dec 23, 5:30 PM')).toBeTruthy();
    expect(screen.getByLabelText('Pick another time').value).toBe('17:30');
  });

  test('a morning time comes before the evening chips', () => {
    render(React.createElement(CreateScreen, props({ flockTime: '10 AM' })));
    const morning = screen.getByRole('button', { name: '10 AM' });
    // eslint-disable-next-line no-bitwise
    expect(morning.compareDocumentPosition(screen.getByRole('button', { name: '7 PM' })) & 4).toBe(4);
    expect(screen.getByText('Wednesday, Dec 23, 10:00 AM')).toBeTruthy();
  });

  test('an evening chip adds no chip of its own', () => {
    render(React.createElement(CreateScreen, props({ flockTime: '9 PM' })));
    expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(expect.arrayContaining(['9 PM']));
    expect(screen.queryByRole('button', { name: /AM$/ })).toBeNull();
  });
});

describe('tonight at a time already gone', () => {
  test('a picked time keeps its time and moves to tomorrow', () => {
    const p = props({ flockDate: 'Tonight', flockTime: '10 AM' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockDate).toHaveBeenCalledWith('Tomorrow');
    expect(p.setFlockTime).not.toHaveBeenCalled();
  });

  test('a picked time still ahead tonight stays where it is', () => {
    const p = props({ flockDate: 'Tonight', flockTime: '5:30 PM' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockDate).not.toHaveBeenCalled();
    expect(p.setFlockTime).not.toHaveBeenCalled();
    expect(screen.getByText('Tuesday, Dec 22, 5:30 PM')).toBeTruthy();
  });

  test('an evening chip still moves on to the next hour left tonight', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 19, 30));
    const p = props({ flockDate: 'Tonight', flockTime: '7 PM' });
    render(React.createElement(CreateScreen, p));
    expect(p.setFlockTime).toHaveBeenCalledWith('8 PM');
    expect(p.setFlockDate).not.toHaveBeenCalled();
  });

  test('late at night, Tonight stays open for a picked time still ahead and shut for the chips', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 23, 15));
    render(React.createElement(CreateScreen, props({ flockDate: 'Tomorrow', flockTime: '11:30 PM' })));
    expect(screen.getByRole('button', { name: 'Tonight' }).disabled).toBe(false);
    cleanup();
    render(React.createElement(CreateScreen, props({ flockDate: 'Tomorrow', flockTime: '9 PM' })));
    expect(screen.getByRole('button', { name: 'Tonight' }).disabled).toBe(true);
    cleanup();
    render(React.createElement(CreateScreen, props({ flockDate: 'Tomorrow', flockTime: '10 AM' })));
    expect(screen.getByRole('button', { name: 'Tonight' }).disabled).toBe(true);
  });

  test('a plan for one person carries a picked time as chosen, moved day and all', async () => {
    const p = props({ flockFriends: [ANA], flockName: '', flockDate: 'Tonight', flockTime: '10 AM' });
    render(React.createElement(CreateScreen, p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^\s*Message Ana\s*$/ })); });
    expect(p.sendPlanToDm).toHaveBeenCalledTimes(1);
    expect(p.sendPlanToDm.mock.calls[0][1]).toEqual(expect.objectContaining({ whenChosen: true, when: 'Wednesday, Dec 23, 10:00 AM' }));
  });
});

describe('the plan page\'s time editor', () => {
  test('offers Another time after its chips and shows the time picked there', () => {
    expect(DETAIL_SRC).toMatch(/\{hourChoicesWith\(hourChoicesWith\(FLOCK_HOUR_CHOICES, ownTimeChoice\), timeEditHour\)\.map\(t => \(/);
    expect(DETAIL_SRC).toContain("<AnotherTime value={timeEditHour} onPick={pickTimeEditHour} style={{ padding: '6px 14px', borderRadius: 'var(--r-pill)' }} />");
  });

  test('reads times through the module the form uses', () => {
    expect(DETAIL_SRC).toContain("import { hourChoicesWith, timeChoiceOf, timeOfChoice } from '../lib/planTime';");
    expect(CREATE_SRC).toContain("import { hourChoicesWith } from '../lib/planTime';");
    expect(DETAIL_SRC).not.toMatch(/\nconst (timeOfChoice|timeChoiceOf|hourChoicesWith) = /);
  });
});
