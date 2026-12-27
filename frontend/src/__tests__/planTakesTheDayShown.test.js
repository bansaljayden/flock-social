/** A plan started from a show or a place shown for a later day opens on that day. */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  getEventDetails: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn(), hapticSelection: jest.fn() }));
jest.mock('../components/ui/PlanChooser', () => ({ openPlanChooser: jest.fn() }));

const { openPlanChooser } = require('../components/ui/PlanChooser');
const ExploreScreen = require('../screens/ExploreScreen').default;
const EventDetailOverlay = require('../components/EventDetailOverlay').default;
const VenueDetailSheet = require('../components/overlays/VenueDetailSheet').default;
const CreateScreen = require('../screens/CreateScreen').default;
const { resolveEventTime } = require('../lib/planTime');
const { planDayChoice } = require('../lib/venueEvents');
const { hoursForVenue } = require('../lib/planHours');
const { exploreProps, createProps } = require('./helpers/screenProps.cjs');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
const SHEET_PARAMS = [...SHEET.slice(SHEET.indexOf('const VenueDetailSheet = ({'), SHEET.indexOf('}) => {')).matchAll(/^\s+([A-Za-z]+),/gm)].map((m) => m[1]);
const none = () => null;

const appPlanVenueEvent = (deps) => {
  const at = APP.indexOf('  const planVenueEvent = useCallback(');
  const src = APP.slice(at, APP.indexOf('  }, []);', at) + '  }, []);'.length);
  const all = { useCallback: (fn) => fn, planDayChoice, hoursForVenue, ...deps };
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(all), `${src}\nreturn planVenueEvent;`)(...Object.values(all));
};

// The door, then the real form on the state App.js holds.
function Host({ door, form = {} }) {
  const [onForm, setOnForm] = React.useState(false);
  const [flockDate, setFlockDate] = React.useState(form.date || 'Tonight');
  const [flockTime, setFlockTime] = React.useState(form.time || '9 PM');
  const [flockName, setFlockName] = React.useState('');
  const [selectedVenueForCreate, setSelectedVenueForCreate] = React.useState(null);
  const planAutoWhenRef = React.useRef(form.auto || null);
  const nameFromEventRef = React.useRef('');
  if (onForm) {
    return React.createElement(CreateScreen, createProps({
      resolveEventTime, planAutoWhenRef, nameFromEventRef, flockDate, flockTime, setFlockDate, setFlockTime,
      flockFriends: [], flockName, setFlockName, selectedVenueForCreate, setSelectedVenueForCreate,
    }));
  }
  return door({
    setSelectedVenueForCreate,
    planVenueEvent: appPlanVenueEvent({ planAutoWhenRef, setSelectedVenueForCreate, setFlockDate, setFlockTime }),
    setCurrentScreen: (name) => setOnForm(name === 'create'),
  });
}
const open = (door, form) => render(React.createElement(Host, { door, form }));

// Thursday 24 December 2026, 4 PM on this machine's clock.
beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(2026, 11, 24, 16, 0));
  openPlanChooser.mockClear();
});
afterEach(() => { cleanup(); jest.useRealTimers(); });

const SHOW = { id: 'E1', name: 'The Late Train', venue_name: 'Union Hall', category: 'concert', date: '2026-12-26', time: null, datetime_utc: null };
const doors = {
  'the card': (event) => (fns) => React.createElement(ExploreScreen, exploreProps({ showEventsView: true, featuredEvents: [event], ...fns })),
  'its details': (event) => (fns) => React.createElement(EventDetailOverlay, {
    DialogBehavior: none, colors: {}, fmtMoney: String, httpUrl: none, openExternal: none, eventDetail: event, eventDetailError: '',
    eventDetailLoading: false, setEventDetail: none, setEventDetailError: none, setEventDetailLoading: none, setShowEventsView: none,
    userLocation: null, ...fns,
  }),
};

describe.each(Object.keys(doors))('Start Flock on %s', (name) => {
  const tap = (event, form) => {
    open(doors[name](event), form);
    fireEvent.click(screen.getByRole('button', { name: /Start Flock/ }));
  };

  test("a show with no hour yet opens on the show's day, with the hour left to pick", () => {
    tap(SHOW, { date: 'Tomorrow', time: '11 AM', auto: { date: 'Tomorrow', time: '11 AM' } });
    expect(screen.getByRole('button', { name: 'Sat 26' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Saturday, Dec 26, 9:00 PM')).toBeTruthy();
  });

  test('a show with an hour keeps its own fixed time', () => {
    tap({ ...SHOW, time: '20:00:00' });
    expect(screen.getByText('When the event is')).toBeTruthy();
    expect(screen.getAllByText('Saturday, Dec 26, 8:00 PM').length).toBeGreaterThan(0);
  });

  test('a show with no date leaves the form as it was', () => {
    tap({ ...SHOW, date: null });
    expect(screen.getByRole('button', { name: 'Tonight' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Add to Flock on a place opened for a later day', () => {
  const USUAL = { date: '2026-12-26', weekday: 6, busiest: { start: 19, end: 21 }, hours: [] };
  const sheet = (over) => (fns) => {
    const p = {};
    for (const name of SHEET_PARAMS) p[name] = jest.fn();
    return React.createElement(VenueDetailSheet, Object.assign(p, {
      DialogBehavior: none, SearchInputLocal: none, httpUrl: none, colors: {}, venueDetailPhotoIdx: 0, venueDetailPromos: [],
      venueDetailEvents: [], venueDetailReviews: [], venueDetailReviewTotal: 0, venueDetailReviewsError: null, venueDetailReturnTo: null,
      pickingVenueForDm: null, pickingVenueForFlockId: null, pickingVenueForCreate: false, showReviewForm: false, flocks: [],
      pickSuggests: false, venueDetailCrowd: null, venueOwnerView: false, partySize: null,
      venueDetailModal: { place_id: 'ChIJcopperFinch01', name: 'The Copper Finch', types: ['restaurant'], loading: false, planDay: { date: USUAL.date, usual: USUAL } },
    }, over, fns));
  };
  const add = () => fireEvent.click(screen.getByRole('button', { name: /Add to Flock/ }));
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

  test("opens the form on that day at the place's usual hour", () => {
    open(sheet());
    add();
    expect(pressed('Sat 26')).toBe('true');
    expect(screen.getByText('Saturday, Dec 26, 7:00 PM')).toBeTruthy();
  });

  test('and so does A new plan in the chooser', () => {
    const setCurrentScreen = jest.fn();
    const planVenueEvent = jest.fn();
    render(sheet({ flocks: [{ id: 3, name: 'Friday', status: 'voting', memberStatus: 'accepted' }] })({ setCurrentScreen, planVenueEvent }));
    add();
    expect(openPlanChooser).toHaveBeenCalledTimes(1);
    openPlanChooser.mock.calls[0][0].onNew();
    expect(planVenueEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'The Copper Finch' }), { day: '2026-12-26', time: null });
    expect(setCurrentScreen).toHaveBeenCalledWith('create');
  });

  test('never over the day of a form that sent for a place', () => {
    open(sheet({ pickingVenueForCreate: true }), { date: 'Tomorrow', time: '8 PM' });
    add();
    expect(pressed('Tomorrow')).toBe('true');
    expect(screen.getByText('Friday, Dec 25, 8:00 PM')).toBeTruthy();
  });

  test("a plan's own place, which shows no other day, starts one for tonight", () => {
    open(sheet({ venueDetailModal: { place_id: 'ChIJcopperFinch01', name: 'The Copper Finch', loading: false, planDay: { date: USUAL.date } } }));
    add();
    expect(pressed('Tonight')).toBe('true');
  });
});
