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
const DETAIL_SRC = read('..', 'screens', 'FlockDetail.js');

const { resolveEventTime } = require('../lib/planTime');
const { createProps } = require('./helpers/screenProps.cjs');

const ANA = { id: 2, name: 'Ana Ruiz' };
const BEN = { id: 3, name: 'Ben' };
const props = (overrides) => createProps({
  resolveEventTime, flockDate: 'Tomorrow', flockTime: '8 PM', flockFriends: [ANA, BEN], flockName: 'Hike',
  ...overrides,
});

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
});

// The form with its day and time held in state, the way the app holds them.
function LiveForm({ start, seen, extra }) {
  const [flockDate, setFlockDate] = React.useState(start.flockDate);
  const [flockTime, setFlockTime] = React.useState(start.flockTime);
  seen.current = { flockDate, flockTime };
  return React.createElement(CreateScreen, props({ ...extra, flockDate, flockTime, setFlockDate, setFlockTime }));
}
const live = (start = { flockDate: 'Tonight', flockTime: '9 PM' }, extra = {}) => {
  const seen = { current: null };
  render(React.createElement(LiveForm, { start, seen, extra }));
  return seen;
};
const pickTime = (value) => fireEvent.change(screen.getByLabelText('Pick another time'), { target: { value } });
const tap = (name) => fireEvent.click(screen.getByRole('button', { name }));

describe('the hours follow the kind of place picked', () => {
  const CAFE = { name: 'Corner Cup', place_id: 'p1', type: 'Cafe' };
  const LANES = { name: 'Lane Nine', place_id: 'p2', types: ['bowling_alley', 'point_of_interest'] };
  const BAR = { name: 'The Hatch', place_id: 'p3', type: 'Bar' };
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

  test('a cafe picked in the morning starts at 11 AM today, and is still a time nobody chose', async () => {
    jest.setSystemTime(new Date(2026, 11, 22, 8, 0));
    const sendPlanToDm = jest.fn();
    const seen = live(undefined, { selectedVenueForCreate: CAFE, flockFriends: [ANA], flockName: '', sendPlanToDm });
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '11 AM' });
    expect(pressed('Today')).toBe('true');
    expect(screen.queryByRole('button', { name: '9 PM' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^\s*Message Ana\s*$/ })); });
    expect(sendPlanToDm.mock.calls[0][1]).toEqual(expect.objectContaining({ whenChosen: false }));
  });

  test('a cafe picked late at night starts tomorrow at 11 AM', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 21, 30));
    expect(live(undefined, { selectedVenueForCreate: CAFE }).current).toEqual({ flockDate: 'Tomorrow', flockTime: '11 AM' });
  });

  test('a bowling alley starts at 6 PM and offers the afternoon; a bar is as before', () => {
    expect(live(undefined, { selectedVenueForCreate: LANES }).current).toEqual({ flockDate: 'Tonight', flockTime: '6 PM' });
    expect(pressed('5 PM')).toBe('false');
    cleanup();
    expect(live(undefined, { selectedVenueForCreate: BAR }).current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
    expect(pressed('Tonight')).toBe('true');
    expect(pressed('10 PM')).toBe('false');
  });

  test('the place changed on another screen brings the evening back, today again', () => {
    const planAutoWhenRef = { current: null };
    const seen = live(undefined, { selectedVenueForCreate: CAFE, planAutoWhenRef });
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '11 AM' });
    cleanup();
    expect(live(seen.current, { selectedVenueForCreate: BAR, planAutoWhenRef }).current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
    expect(read('..', 'App.js')).toMatch(/openVenueDetail,\n\s+planAutoWhenRef,\n\s+selectedVenueForCreate,/);
  });

  test("one of the place's own events keeps its night and hour, until another place is picked", () => {
    const EVENT = { ...LANES, event_name: "New Year's Eve party", event_hour: '9 PM' };
    for (const [hour, minute] of [[17, 0], [19, 30]]) {
      jest.setSystemTime(new Date(2026, 11, 31, hour, minute));
      expect(live(undefined, { selectedVenueForCreate: EVENT }).current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
      expect(screen.getByText('Thursday, Dec 31, 9:00 PM')).toBeTruthy();
      cleanup();
    }
    jest.setSystemTime(new Date(2026, 11, 31, 17, 0));
    expect(live(undefined, { selectedVenueForCreate: { ...CAFE, event_hour: null } }).current).toEqual({ flockDate: 'Tomorrow', flockTime: '11 AM' });
  });

  test('a time the person picked stays, 9 PM from the clock included', () => {
    expect(live({ flockDate: 'Tomorrow', flockTime: '8 PM' }, { selectedVenueForCreate: CAFE }).current).toEqual({ flockDate: 'Tomorrow', flockTime: '8 PM' });
    cleanup();
    const seen = live(undefined, { selectedVenueForCreate: CAFE });
    pickTime('21:00');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
  });
});

describe('a day the form moved on by itself follows the time picked next', () => {
  const AT_610 = new Date(2026, 11, 22, 18, 10);

  test('a time gone by on the way to one still ahead leaves the plan on tonight', () => {
    jest.setSystemTime(AT_610);
    const seen = live();
    pickTime('18:00');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '6 PM' });
    expect(screen.getByText('Wednesday, Dec 23, 6:00 PM')).toBeTruthy();
    pickTime('18:30');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '6:30 PM' });
    expect(screen.getByText('Tuesday, Dec 22, 6:30 PM')).toBeTruthy();
  });

  test('a time picked again, this one still ahead, comes back to tonight, from the clock or a chip', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 14, 15));
    const seen = live();
    pickTime('14:00');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '2 PM' });
    pickTime('14:45');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '2:45 PM' });
    pickTime('09:00');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '9 AM' });
    tap('8 PM');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '8 PM' });
  });

  test('a time that has gone as well keeps tomorrow', () => {
    jest.setSystemTime(AT_610);
    const seen = live();
    pickTime('18:00');
    pickTime('17:00');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '5 PM' });
  });

  test('a day the person picked stays, tapped before the time or after the move', () => {
    jest.setSystemTime(AT_610);
    let seen = live({ flockDate: 'Tomorrow', flockTime: '9 PM' });
    pickTime('18:30');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '6:30 PM' });
    cleanup();
    seen = live();
    pickTime('18:00');
    tap('Tomorrow');
    pickTime('18:30');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '6:30 PM' });
    expect(screen.getByText('Wednesday, Dec 23, 6:30 PM')).toBeTruthy();
  });

  test('late at night, the day the chips moved on comes back for a picked time still ahead', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 23, 30));
    const seen = live();
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '9 PM' });
    tap('11 PM');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '11 PM' });
    pickTime('23:45');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '11:45 PM' });
    expect(screen.getByText('Tuesday, Dec 22, 11:45 PM')).toBeTruthy();
  });

  test('after midnight the moved day is today, under its new name', () => {
    jest.setSystemTime(AT_610);
    const seen = live();
    pickTime('18:00');
    expect(screen.getByText('Wednesday, Dec 23, 6:00 PM')).toBeTruthy();
    act(() => {
      jest.setSystemTime(new Date(2026, 11, 23, 0, 1));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '6 PM' });
    expect(screen.getByText('Wednesday, Dec 23, 6:00 PM')).toBeTruthy();
  });

  test('an hour typed on the way to its minutes is not moved on like a chip', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 19, 10));
    const seen = live();
    pickTime('19:00');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '7 PM' });
    expect(screen.getByLabelText('Pick another time').value).toBe('19:00');
    pickTime('19:45');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '7:45 PM' });
    expect(screen.getByText('Tuesday, Dec 22, 7:45 PM')).toBeTruthy();
  });

  test('a chip tapped on an hour that has gone still moves on, also after the clock was used', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 19, 10));
    const seen = live();
    pickTime('20:00');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '8 PM' });
    act(() => {
      jest.setSystemTime(new Date(2026, 11, 22, 20, 5));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '8 PM' });
    tap('Tonight');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
    act(() => {
      jest.setSystemTime(new Date(2026, 11, 22, 21, 5));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '10 PM' });
  });

  test('a form nobody touched is still untouched after its day moved on and midnight passed', async () => {
    jest.setSystemTime(new Date(2026, 11, 22, 21, 30));
    const sendPlanToDm = jest.fn();
    const seen = live(undefined, { flockFriends: [ANA], flockName: '', sendPlanToDm });
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '10 PM' });
    act(() => {
      jest.setSystemTime(new Date(2026, 11, 22, 23, 5));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '10 PM' });
    act(() => {
      jest.setSystemTime(new Date(2026, 11, 23, 0, 1));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '10 PM' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^\s*Message Ana\s*$/ })); });
    expect(sendPlanToDm).toHaveBeenCalledTimes(1);
    expect(sendPlanToDm.mock.calls[0][1]).toEqual(expect.objectContaining({ whenChosen: false }));
  });

  test('Tonight tapped over a picked time that has gone takes the next hour still ahead', () => {
    jest.setSystemTime(AT_610);
    const seen = live();
    pickTime('18:00');
    expect(screen.getByRole('button', { name: 'Tonight' }).disabled).toBe(false);
    tap('Tonight');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '7 PM' });
    expect(screen.getByText('Tuesday, Dec 22, 7:00 PM')).toBeTruthy();
  });
});

describe("the day and hour the plan's name says", () => {
  const CAFE = { name: 'Corner Cup', place_id: 'p1', type: 'Cafe' };
  const NameBox = ({ id, initialValue, onCommit }) => (
    React.createElement('input', { id, value: initialValue, onChange: (e) => onCommit(e.target.value) })
  );
  function Named({ extra, children }) {
    const [flockName, setFlockName] = React.useState('');
    return children({ ...extra, SearchInputLocal: NameBox, flockName, setFlockName });
  }
  const named = (extra, start = { flockDate: 'Tonight', flockTime: '9 PM' }) => {
    const seen = { current: null };
    render(React.createElement(Named, { extra }, (all) => React.createElement(LiveForm, { start, seen, extra: all })));
    return seen;
  };
  const name = (value) => fireEvent.change(document.getElementById('flock-name-input'), { target: { value } });

  test('are the plan\'s, and go with the words', () => {
    const seen = named();
    name('Dinner Friday');
    expect(seen.current).toEqual({ flockDate: '2026-12-25', flockTime: '9 PM' });
    name('Dinner Friday at 7:30');
    expect(seen.current).toEqual({ flockDate: '2026-12-25', flockTime: '7:30 PM' });
    expect(screen.getByText('Friday, Dec 25, 7:30 PM')).toBeTruthy();
    name('Dinner');
    expect(seen.current).toEqual({ flockDate: 'Tonight', flockTime: '9 PM' });
  });

  test('leave a picked day and a picked hour alone', () => {
    const seen = named();
    tap('Tomorrow');
    name('Dinner Friday at 7');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '7 PM' });
    tap('10 PM');
    name('Dinner Friday at 8');
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '10 PM' });
  });

  test('take over from a day the form moved on to by itself', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 23, 30));
    const seen = named();
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '9 PM' });
    name('Dinner Saturday');
    expect(seen.current).toEqual({ flockDate: '2026-12-26', flockTime: '9 PM' });
  });

  test("a cafe's own hour stays when only a day is said", () => {
    const seen = named({ selectedVenueForCreate: CAFE });
    expect(seen.current).toEqual({ flockDate: 'Tomorrow', flockTime: '11 AM' });
    name('Coffee Saturday');
    expect(seen.current).toEqual({ flockDate: '2026-12-26', flockTime: '11 AM' });
    name('Coffee Saturday at 10');
    expect(seen.current).toEqual({ flockDate: '2026-12-26', flockTime: '10 AM' });
  });

  test('never move an event', () => {
    const seen = named({ selectedVenueForCreate: { ...CAFE, event_name: 'Open mic', event_hour: '8 PM' } }, { flockDate: '2026-12-24', flockTime: '8 PM' });
    name('Open mic, drinks Friday at 7');
    expect(seen.current).toEqual({ flockDate: '2026-12-24', flockTime: '8 PM' });
  });

  test('count as chosen in a message to one friend', async () => {
    const sendPlanToDm = jest.fn();
    named({ flockFriends: [ANA], sendPlanToDm });
    name('Dinner Friday');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^\s*Message Ana\s*$/ })); });
    expect(sendPlanToDm.mock.calls[0][1]).toEqual(expect.objectContaining({ name: 'Dinner Friday', whenChosen: true }));
  });
});
