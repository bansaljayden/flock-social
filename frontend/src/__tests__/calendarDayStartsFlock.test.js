/** Start a flock under an empty day on the Plans calendar opens the form on that day. */

const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');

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

const CalendarScreen = require('../screens/CalendarScreen').default;
const CreateScreen = require('../screens/CreateScreen').default;
const { resolveEventTime } = require('../lib/planTime');
const { planDayChoice } = require('../lib/venueEvents');
const { createProps } = require('./helpers/screenProps.cjs');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

const nothing = () => null;
const pad = (n) => String(n).padStart(2, '0');
const calendarProps = (day, over) => ({
  EmptyMark: nothing,
  ListSkeleton: nothing,
  SearchInputLocal: nothing,
  BottomNav: nothing,
  SafetyButton: nothing,
  calendarEdit: null,
  calendarError: '',
  calendarLoading: false,
  calendarMonth: day,
  colors: {},
  feedScroll: { calendar: { ref: null, onScroll: nothing } },
  flocksError: '',
  flocksLoading: false,
  formatDateStr: (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
  getDaysInMonth: (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(),
  getEventsForDate: () => [],
  getFirstDayOfMonth: (d) => new Date(d.getFullYear(), d.getMonth(), 1).getDay(),
  isDark: false,
  liveWeather: null,
  newEventCategory: 'social',
  newEventDate: '',
  newEventTime: '',
  newEventTitle: '',
  newEventVenue: '',
  selectedDate: day,
  setCalendarMonth: nothing,
  setCurrentTab: nothing,
  setSelectedDate: nothing,
  showAddEvent: false,
  styles: { card: {}, input: {} },
  weatherForecast: [],
  ...over,
});

// Thursday 24 December 2026, 4 PM on this machine's clock.
const THURSDAY_AFTERNOON = new Date(2026, 11, 24, 16, 0);
const december = (day) => new Date(2026, 11, day, 12, 0);

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(THURSDAY_AFTERNOON);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe('the button under an empty day', () => {
  const tapOn = (day) => {
    const calls = {};
    const note = (name) => (v) => { calls[name] = v; };
    render(React.createElement(CalendarScreen, calendarProps(day, { planOnDay: note('day'), setCurrentTab: note('tab'), setCurrentScreen: note('screen') })));
    fireEvent.click(screen.getByRole('button', { name: 'Start a flock' }));
    cleanup();
    return calls;
  };

  test('takes a day ahead to the form', () => {
    expect(tapOn(december(26))).toEqual({ day: '2026-12-26', tab: 'home', screen: 'create' });
    expect(tapOn(december(25))).toEqual({ day: '2026-12-25', tab: 'home', screen: 'create' });
  });

  test('opens the form as it was left from today or a day gone by', () => {
    expect(tapOn(december(24))).toEqual({ tab: 'home', screen: 'create' });
    expect(tapOn(december(20))).toEqual({ tab: 'home', screen: 'create' });
  });
});

describe('the form it opens', () => {
  // App.js's own handler, run on this host's state.
  const appPlanOnDay = (planAutoWhenRef, setFlockDate) => {
    const at = APP.indexOf('  const planOnDay = useCallback(');
    expect(at).toBeGreaterThan(-1);
    const src = APP.slice(at, APP.indexOf('  }, []);', at) + '  }, []);'.length);
    // eslint-disable-next-line no-new-func
    return new Function('useCallback', 'planAutoWhenRef', 'setFlockDate', 'planDayChoice', `${src}\nreturn planOnDay;`)(
      (fn) => fn, planAutoWhenRef, setFlockDate, planDayChoice
    );
  };
  const Host = ({ day, form = {} }) => {
    const [onForm, setOnForm] = React.useState(false);
    const [flockDate, setFlockDate] = React.useState(form.date || 'Tonight');
    const [flockTime, setFlockTime] = React.useState('9 PM');
    const planAutoWhenRef = React.useRef(form.auto || null);
    if (onForm) {
      return React.createElement(CreateScreen, createProps({
        resolveEventTime, planAutoWhenRef, flockDate, flockTime, setFlockDate, setFlockTime, flockFriends: [], flockName: '',
      }));
    }
    return React.createElement(CalendarScreen, calendarProps(day, {
      planOnDay: appPlanOnDay(planAutoWhenRef, setFlockDate),
      setCurrentScreen: (name) => setOnForm(name === 'create'),
    }));
  };
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

  test('has that day picked', () => {
    render(React.createElement(Host, { day: december(26) }));
    fireEvent.click(screen.getByRole('button', { name: 'Start a flock' }));
    expect(pressed('Sat 26')).toBe('true');
    expect(pressed('Tonight')).toBe('false');
    expect(screen.getByText('Saturday, Dec 26, 9:00 PM')).toBeTruthy();
  });

  test('has tomorrow picked as Tomorrow, and keeps it where the form had moved there by itself', () => {
    // No hour is left tonight, so the form the person left was on tomorrow already.
    jest.setSystemTime(new Date(2026, 11, 24, 23, 30));
    render(React.createElement(Host, { day: december(25), form: { date: 'Tomorrow', auto: { date: 'Tomorrow', time: '9 PM' } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Start a flock' }));
    expect(pressed('Tomorrow')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Fri 25' })).toBeNull();
    // A day nobody picked goes back to tonight for a time still ahead.
    fireEvent.change(screen.getByLabelText('Pick another time'), { target: { value: '23:45' } });
    expect(pressed('Tomorrow')).toBe('true');
    expect(screen.getByText('Friday, Dec 25, 11:45 PM')).toBeTruthy();
  });

  test('gets the handler from App.js', () => {
    const props = APP.slice(APP.indexOf('const calendarScreenProps = {'), APP.indexOf('<CalendarScreen {...calendarScreenProps} />'));
    expect(props).toMatch(/\n\s+planOnDay,\n/);
  });
});
