/**
 * What a venue owner reads follows the venue type: a bar keeps its nights, a cafe or a studio
 * reads by the day. The type test is lib/venueTime.js's, the one the closing-time questions use.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, act } from '@testing-library/react';

jest.mock('../services/api', () => ({
  getVenueBillingStatus: jest.fn(() => Promise.resolve(null)),
  startVenueCheckout: jest.fn(),
  openVenuePortal: jest.fn(),
  deleteVenuePromotion: jest.fn(),
  deleteVenueEvent: jest.fn(),
  replyToReview: jest.fn(),
  updateVenueProfile: jest.fn(),
  updateSensorTableSettings: jest.fn(),
  checkVenueClaim: jest.fn(),
  createVenueProfile: jest.fn(),
  getVenueDetails: jest.fn(),
  searchVenues: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/userSettings', () => ({ queueSync: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const R = require('react');
  const Stub = () => null;
  const BirdNote = ({ body, action }) => R.createElement('div', null, body, action || null);
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote, WARM_BIRD: {}, BIRDIE: {} };
});
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import VenueOnboarding from '../screens/VenueOnboarding';
import { PromoModal, EventModal } from '../App';
import { venueKeepsNights, venueClosingAsks } from '../lib/venueTime';
import { VENUE_CATEGORIES, venueWords, venueGoalLabel, venueSeatingAsks, listingCategory } from '../lib/venueWords';
import { localDayString } from '../lib/venueEvents';
import { PROMO_CUSTOM } from '../lib/promoChoice';

const BAR = 'Bar / Nightclub';
const CAFE = 'Cafe / Coffee';

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('screens', 'VenueDashboard.js');

describe('which venue types keep their nights', () => {
  test('the types asked about last call, and no other', () => {
    for (const category of ['Bar / Nightclub', 'Restaurant', 'Lounge', 'Rooftop', 'Brewery / Winery']) {
      expect(venueKeepsNights(category)).toBe(true);
      expect(venueClosingAsks({ category }).lastCall).toBe(true);
    }
    for (const category of ['Cafe / Coffee', 'Event Space', 'Other', '', undefined, null]) {
      expect(venueKeepsNights(category)).toBe(false);
      expect(venueClosingAsks({ category }).lastCall).toBe(false);
    }
  });
});

describe('the words, a cafe beside a bar', () => {
  test.each([
    ['eventDays', 'Days with an event or special', 'Nights with an event or special'],
    ['eventDaysShort', 'Event days', 'Event nights'],
    ['eventNote', "What's on those days", "What's on those nights"],
    ['eventNoteExample', 'e.g. Trivia at 2', 'e.g. Trivia at 8'],
    ['eventNoteExampleLong', 'e.g. Trivia at 2, live music after 4', 'e.g. Trivia at 8, live band after 10'],
    ['busyDays', 'Days you think are your busiest', 'Nights you think are your busiest'],
    ['busyDaysShort', 'Busy days', 'Busy nights'],
    ['targetDay', 'The one day you want fuller', 'The one night you want fuller'],
    ['targetDayShort', 'Day you want fuller', 'Night you want fuller'],
    ['slowGoal', 'Fill slow days', 'Fill slow nights'],
    ['description', 'e.g. Neighborhood spot with room for big groups', 'e.g. Craft cocktail bar with live jazz on weekends'],
    ['quickDeal', 'e.g., 10% off for groups of four', 'e.g., Half-price wings until 8pm'],
    ['dealTitle', 'e.g., Group Discount', 'e.g., Half-Price Apps'],
    ['dealDescription', 'e.g., 10% off for groups of four', 'e.g., 50% off all appetizers'],
    ['dealTime', 'e.g., 2 to 4pm', 'e.g., 5 to 7pm'],
    ['eventTitle', 'e.g., Saturday Workshop', 'e.g., Live Jazz Night'],
    ['eventTime', 'e.g., 2 PM', 'e.g., 9 PM'],
    ['opens', '9:00 AM', '4:00 PM'],
    ['closes', '5:00 PM', '11:00 PM'],
    ['planCompare', 'How your projected day compares to the venues around you', 'How your projected night compares to the venues around you'],
    ['qrPlan', 'meetup', 'night out'],
  ])('%s: a cafe reads "%s", a bar still reads "%s"', (key, cafe, bar) => {
    expect(venueWords(CAFE)[key]).toBe(cafe);
    expect(venueWords(BAR)[key]).toBe(bar);
  });

  test('both sets hold the same keys, and a venue with no type reads by the day', () => {
    expect(Object.keys(venueWords(CAFE)).sort()).toEqual(Object.keys(venueWords(BAR)).sort());
    expect(venueWords('')).toBe(venueWords(CAFE));
    expect(venueWords(undefined)).toBe(venueWords('Other'));
  });

  test('nothing a cafe reads says night, tonight or evening', () => {
    for (const text of Object.values(venueWords(CAFE))) {
      if (typeof text === 'string') expect(text).not.toMatch(/night|evening/i);
    }
  });

  test('the slow-nights goal keeps its stored name and only its label follows the type', () => {
    expect(venueGoalLabel('Fill slow nights', CAFE)).toBe('Fill slow days');
    expect(venueGoalLabel('Fill slow nights', BAR)).toBe('Fill slow nights');
    expect(venueGoalLabel('Promote events', CAFE)).toBe('Promote events');
  });
});

// App.js's own input, reduced to what the screens use.
const SearchInputLocal = ({ as, initialValue, onCommit, ...rest }) => (as === 'textarea'
  ? <textarea defaultValue={initialValue} onChange={(e) => onCommit(e.target.value)} {...rest} />
  : <input defaultValue={initialValue} onChange={(e) => onCommit(e.target.value)} {...rest} />);
const renderVenueChips = ({ label, options }) => <div role="group" aria-label={label}>{(options || []).map((o) => <span key={o.value}>{o.label}</span>)}</div>;
const renderVenueField = ({ label, children }) => <div><span>{label}</span>{children}</div>;
const renderVenueNumber = ({ ariaLabel }) => <input aria-label={ariaLabel} />;
const renderVenueTime = ({ ariaLabel }) => <input aria-label={ariaLabel} />;

const ANSWERS = {
  businessName: 'Corner Cup', googlePlaceId: 'place_1', location: '12 Main St', description: '', goals: [],
  capacity: '', serviceStyle: '', hasOutdoorSeating: null,
  reservationPolicy: '', largestWalkinGroup: '', typicalDwellMinutes: '', typicalSpendPerPerson: '',
  kitchenLastOrder: '', lastCall: '', agePolicy: '', ageRestrictedAfter: '',
  eventNights: [], eventNote: '', ownerBusyNights: [], targetNight: '',
  anchorTypes: [], anchorNote: '', quirks: '',
};
const GOALS = ['Increase foot traffic', 'Fill slow nights'];
const WEEKDAYS = [{ value: 'friday', label: 'Fri' }];

function onboarding(step, category) {
  const noop = jest.fn();
  return render(
    <VenueOnboarding
      SearchInputLocal={SearchInputLocal}
      VENUE_MAX_ANCHORS={3}
      parseGoogleHours={() => []}
      renderVenueChips={renderVenueChips}
      renderVenueField={renderVenueField}
      renderVenueNumber={renderVenueNumber}
      renderVenueTime={renderVenueTime}
      setCurrentScreen={noop} setCurrentTab={noop} setOperatingHours={noop} setShowVenueOnboarding={noop}
      setShowModeSelection={noop} setUserMode={noop} onUserPatch={noop} setVenueInfo={noop}
      setVenueOnboardingData={noop} setVenueOnboardingError={noop} setVenueOnboardingStep={noop}
      setVenueSearchError={noop} setVenueSearchQuery={noop} setVenueSearchResults={noop} setVenueSearchState={noop}
      needsEmailVerification={noop}
      userLocation={null}
      venueAgePolicies={[{ value: 'all_ages', label: 'All ages' }]}
      venueAnchorTypes={[{ value: 'stadium', label: 'Stadium' }]}
      venueCategories={[BAR, CAFE]}
      venueGoals={GOALS}
      venueOnboardingData={{ ...ANSWERS, category }}
      venueOnboardingError=""
      venueOnboardingStep={step}
      venueReservationPolicies={[{ value: 'walk_in', label: 'Walk-ins' }]}
      venueSearchError=""
      venueSearchQuery=""
      venueSearchResults={[]}
      venueSearchState="idle"
      venueSearchTimer={{ current: null }}
      venueServiceStyles={[{ value: 'table', label: 'Table service' }]}
      venueWeekdays={WEEKDAYS}
    />
  );
}

describe('venue setup', () => {
  test('a cafe is asked about its days', () => {
    onboarding(9, CAFE);
    for (const label of ['Days with an event or special', "What's on those days", 'Days you think are your busiest', 'The one day you want fuller']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    for (const group of ['Event days', 'Busy days', 'Day you want fuller']) expect(screen.getByRole('group', { name: group })).toBeTruthy();
    expect(screen.getByLabelText("What's on those days").getAttribute('placeholder')).toBe('e.g. Trivia at 2, live music after 4');
    expect(document.body.textContent).not.toMatch(/night/i);
  });

  test('a bar is still asked about its nights', () => {
    onboarding(9, BAR);
    for (const label of ['Nights with an event or special', "What's on those nights", 'Nights you think are your busiest', 'The one night you want fuller']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    for (const group of ['Event nights', 'Busy nights', 'Night you want fuller']) expect(screen.getByRole('group', { name: group })).toBeTruthy();
    expect(screen.getByLabelText("What's on those nights").getAttribute('placeholder')).toBe('e.g. Trivia at 8, live band after 10');
  });

  test('the slow goal reads days to a cafe and nights to a bar', () => {
    const cafe = onboarding(4, CAFE);
    expect(screen.getByRole('button', { name: 'Fill slow days' })).toBeTruthy();
    expect(screen.queryByText('Fill slow nights')).toBeNull();
    cafe.unmount();
    onboarding(4, BAR);
    expect(screen.getByRole('button', { name: 'Fill slow nights' })).toBeTruthy();
  });

  test('the example description is a cocktail bar only for a bar', () => {
    const cafe = onboarding(5, CAFE);
    expect(screen.getByLabelText('Venue description').getAttribute('placeholder')).toBe('e.g. Neighborhood spot with room for big groups');
    cafe.unmount();
    onboarding(5, BAR);
    expect(screen.getByLabelText('Venue description').getAttribute('placeholder')).toBe('e.g. Craft cocktail bar with live jazz on weekends');
  });

  test('the name example and the walk-in question fit any venue', () => {
    const src = read('screens', 'VenueOnboarding.js');
    expect(src).toContain('placeholder="e.g. The Blue Heron, Easton"');
    expect(src).not.toContain('Blue Heron Bar');
    const groups = onboarding(7, CAFE);
    expect(screen.getByText('Biggest group you will take without a booking')).toBeTruthy();
    groups.unmount();
    expect(DASH).toContain("label: 'Biggest group you will take without a booking'");
    expect(DASH).not.toContain('you will seat');
  });
});

const PARAMS = (() => {
  const s = DASH.indexOf('export default function VenueDashboard({');
  const block = DASH.slice(s, DASH.indexOf('}) {', s));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const STUB_COMPONENTS = new Set(['DialogBehavior', 'EventModal', 'MapLibreMapView', 'ModerationHiddenNotice', 'PromoModal', 'BusyButton']);
const FUNCTIONS = /^(set|handle|load|open|render|retry|cancel|switch|calc|get|crowd|is|member)[A-Za-z]/;

const BASE = {
  colors: new Proxy({}, { get: () => '#2d5a87' }),
  HOUR_BAR_WELL_PX: 50,
  WEEK_BAR_WELL_PX: 55,
  WEEK_BAR_WEIGHT_MIN: 0.55,
  VENUE_MAX_ANCHORS: 3,
  SearchInputLocal,
  renderVenueChips,
  renderVenueField,
  renderVenueNumber,
  renderVenueTime,
  venueTier: 'free',
  venueTierKnown: true,
  venueBillingOn: true,
  venueInfo: { name: 'Corner Cup', address: '', phone: '' },
  venueOnboardingData: {},
  venueListErrors: {},
  venueListLoaded: { promotions: true, events: true, incomingFlocks: true },
  venueReviewsData: { reviews: [], stats: null, loaded: true },
  realIncomingFlocks: [],
  incomingFlocks: [],
  promotions: [],
  venueEventsList: [],
  operatingHours: [],
  dealDescription: '',
  dealTimeSlot: PROMO_CUSTOM,
  dealCustomTime: '',
  ownerSensorHistory: [],
  showUpgradeModal: false,
  venuePlanPriceLabel: () => null,
  venueProfileToIntake: jest.fn(),
  venueCategories: [BAR, CAFE],
  venueGoals: GOALS,
  venueServiceStyles: [],
  venueReservationPolicies: [],
  venueAgePolicies: [],
  venueAnchorTypes: [],
  venueWeekdays: WEEKDAYS,
  ownerTablesSeen: false,
};

function dashboard(category, extra) {
  const props = {};
  for (const name of PARAMS) {
    if (STUB_COMPONENTS.has(name)) props[name] = () => null;
    else if (FUNCTIONS.test(name)) props[name] = jest.fn();
    else props[name] = undefined;
  }
  const venueProfile = { business_name: 'Corner Cup', category, verification_status: 'verified', verified: true, google_place_id: 'place_1' };
  return render(<VenueDashboard {...props} showToast={jest.fn()} onLogout={jest.fn()} {...BASE} venueProfile={venueProfile} {...extra} />);
}
const settle = () => act(async () => {});

describe('the dashboard', () => {
  test('the plans sheet compares a cafe by its day and a bar by its night', async () => {
    const cafe = dashboard(CAFE, { venueTab: 'settings', showUpgradeModal: true });
    await settle();
    expect(screen.getByText('How your projected day compares to the venues around you')).toBeTruthy();
    expect(screen.getByText("Roost's cards: yesterday, the week ahead and what is around you")).toBeTruthy();
    expect(screen.queryByText(/projected night/)).toBeNull();
    cafe.unmount();
    dashboard(BAR, { venueTab: 'settings', showUpgradeModal: true });
    await settle();
    expect(screen.getByText('How your projected night compares to the venues around you')).toBeTruthy();
    expect(screen.getByText("Roost's cards: yesterday, the week ahead and what is around you")).toBeTruthy();
  });

  test('the quick deal box gives a cafe a group deal and a bar its wings', async () => {
    const cafe = dashboard(CAFE, { venueTab: 'analytics', venueTier: 'pro' });
    await settle();
    expect(screen.getByLabelText('Deal').getAttribute('placeholder')).toBe('e.g., 10% off for groups of four');
    expect(screen.getByLabelText('When the deal runs').getAttribute('placeholder')).toBe('e.g., 2 to 4pm');
    cafe.unmount();
    dashboard(BAR, { venueTab: 'analytics', venueTier: 'pro' });
    await settle();
    expect(screen.getByLabelText('Deal').getAttribute('placeholder')).toBe('e.g., Half-price wings until 8pm');
    expect(screen.getByLabelText('When the deal runs').getAttribute('placeholder')).toBe('e.g., 5 to 7pm');
  });

  test("the hours editor's example runs 9 to 5 for a cafe and 4 to 11 for a bar", async () => {
    const row = [{ days: '', open: '', close: '' }];
    const cafe = dashboard(CAFE, { venueTab: 'settings', showHoursModal: true, operatingHours: row });
    await settle();
    expect(screen.getByLabelText('Opening time for hours row 1').getAttribute('placeholder')).toBe('9:00 AM');
    expect(screen.getByLabelText('Closing time for hours row 1').getAttribute('placeholder')).toBe('5:00 PM');
    cafe.unmount();
    dashboard(BAR, { venueTab: 'settings', showHoursModal: true, operatingHours: row });
    await settle();
    expect(screen.getByLabelText('Opening time for hours row 1').getAttribute('placeholder')).toBe('4:00 PM');
    expect(screen.getByLabelText('Closing time for hours row 1').getAttribute('placeholder')).toBe('11:00 PM');
  });

  test("yesterday's event reads Yesterday to a cafe and Last night to a bar", async () => {
    const now = new Date();
    const yesterday = localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const events = [{ id: 1, title: 'Latte art class', date: yesterday, time: '10 AM', public_status: 'past' }];
    const cafe = dashboard(CAFE, { venueTab: 'events', venueEventsList: events });
    await settle();
    expect(screen.getByText('Yesterday · 10 AM')).toBeTruthy();
    cafe.unmount();
    dashboard(BAR, { venueTab: 'events', venueEventsList: events });
    await settle();
    expect(screen.getByText('Last night · 10 AM')).toBeTruthy();
  });

  test('the settings editor follows the type picked in it', async () => {
    const draft = (category) => ({ ...ANSWERS, category });
    const cafe = dashboard(BAR, { venueTab: 'settings', venueIntakeDraft: draft(CAFE) });
    await settle();
    for (const label of ['Days with an event or special', "What's on those days", 'Days you think are your busiest', 'The one day you want fuller', 'Fill slow days']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByLabelText("What's on those days").getAttribute('placeholder')).toBe('e.g. Trivia at 2');
    expect(screen.queryByText('Fill slow nights')).toBeNull();
    cafe.unmount();
    dashboard(CAFE, { venueTab: 'settings', venueIntakeDraft: draft(BAR) });
    await settle();
    for (const label of ['Nights with an event or special', "What's on those nights", 'Nights you think are your busiest', 'The one night you want fuller', 'Fill slow nights']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByLabelText("What's on those nights").getAttribute('placeholder')).toBe('e.g. Trivia at 8');
  });

  test('both editors are handed the venue type', () => {
    expect(DASH).toMatch(/<PromoModal\n\s+editing=\{editingPromo\}\n\s+category=\{venueProfile\?\.category\}/);
    expect(DASH).toMatch(/<EventModal\n\s+editing=\{editingEvent\}\n\s+category=\{venueProfile\?\.category\}/);
  });
});

const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847' };

describe('the deal and event editors', () => {
  test('a cafe gets a group deal, a bar keeps its appetizers', () => {
    const cafe = render(<PromoModal editing={{ id: 1, title: 'x', time_slot: '1 to 2pm', days: 'Daily' }} category={CAFE} colors={colors} onSave={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getByLabelText('Deal title').getAttribute('placeholder')).toBe('e.g., Group Discount');
    expect(screen.getByLabelText('Deal description').getAttribute('placeholder')).toBe('e.g., 10% off for groups of four');
    expect(screen.getByLabelText('Custom time slot').getAttribute('placeholder')).toBe('e.g., 2 to 4pm');
    cafe.unmount();
    render(<PromoModal editing={{ id: 1, title: 'x', time_slot: '1 to 2pm', days: 'Daily' }} category={BAR} colors={colors} onSave={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getByLabelText('Deal title').getAttribute('placeholder')).toBe('e.g., Half-Price Apps');
    expect(screen.getByLabelText('Deal description').getAttribute('placeholder')).toBe('e.g., 50% off all appetizers');
    expect(screen.getByLabelText('Custom time slot').getAttribute('placeholder')).toBe('e.g., 5 to 7pm');
  });

  test('a cafe gets an afternoon workshop, a bar keeps its jazz night', () => {
    const cafe = render(<EventModal editing={null} category={CAFE} colors={colors} onSave={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getByLabelText('Event title').getAttribute('placeholder')).toBe('e.g., Saturday Workshop');
    expect(screen.getByLabelText('Event time').getAttribute('placeholder')).toBe('e.g., 2 PM');
    cafe.unmount();
    render(<EventModal editing={null} category={BAR} colors={colors} onSave={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getByLabelText('Event title').getAttribute('placeholder')).toBe('e.g., Live Jazz Night');
    expect(screen.getByLabelText('Event time').getAttribute('placeholder')).toBe('e.g., 9 PM');
  });
});

describe("the type a listing's own types pick", () => {
  test('a coffee shop is a cafe, a wine bar is a bar, and a barber shop is neither', () => {
    expect(listingCategory(['coffee_shop', 'cafe', 'food'])).toBe('Cafe / Coffee');
    expect(listingCategory(['wine_bar', 'restaurant'])).toBe('Bar / Nightclub');
    expect(listingCategory(['italian_restaurant', 'bar'])).toBe('Restaurant');
    expect(listingCategory(['night_club'])).toBe('Bar / Nightclub');
    expect(listingCategory(['barber_shop', 'point_of_interest'])).toBe('');
    expect(listingCategory(['bowling_alley', 'point_of_interest'])).toBe('Activity / Games');
    expect(listingCategory(['adventure_sports_center'])).toBe('Activity / Games');
    expect(listingCategory(['live_music_venue'])).toBe('Live Music / Shows');
    expect(listingCategory(['store', 'bakery'])).toBe('Dessert / Bakery');
    expect(listingCategory(['store', 'bar'])).toBe('Bar / Nightclub');
    expect(listingCategory(['book_store'])).toBe('Shop / Market');
    expect(listingCategory(['escape_room'])).toBe('');
    expect(listingCategory(undefined)).toBe('');
  });
});

describe('a venue that is not a bar, a restaurant or a cafe', () => {
  const GAMES = 'Activity / Games';

  test('every type is offered once, and every guess from a listing is one of them', () => {
    expect(new Set(VENUE_CATEGORIES).size).toBe(VENUE_CATEGORIES.length);
    const src = read('lib', 'venueWords.js');
    const guesses = [...src.matchAll(/\['[a-z ]+', '([^']+)'\]/g)].map((m) => m[1]);
    expect(guesses.length).toBeGreaterThan(20);
    for (const g of guesses) expect(VENUE_CATEGORIES).toContain(g);
    expect(read('App.js')).toContain('const venueCategories = VENUE_CATEGORIES;');
  });

  test('every type has a word for every box', () => {
    const keys = Object.keys(venueWords(BAR)).sort();
    for (const c of VENUE_CATEGORIES) {
      expect(Object.keys(venueWords(c)).sort()).toEqual(keys);
      for (const [k, v] of Object.entries(venueWords(c))) if (k !== 'nights') expect(v).toBeTruthy();
    }
  });

  test('nothing an axe throwing place reads is about food, drink or tables', () => {
    for (const text of Object.values(venueWords(GAMES))) {
      if (typeof text === 'string') expect(text).not.toMatch(/bar\b|jazz|wings|appetizer|table|patio|seat|menu|kitchen/i);
    }
  });

  test('how people are served and seats outside are asked where people sit down, or where there is an answer', () => {
    expect(venueSeatingAsks({ category: BAR })).toEqual({ service: true, outdoor: true });
    expect(venueSeatingAsks({ category: '' })).toEqual({ service: true, outdoor: true });
    expect(venueSeatingAsks({ category: 'Event Space' })).toEqual({ service: false, outdoor: true });
    expect(venueSeatingAsks({ category: GAMES })).toEqual({ service: false, outdoor: false });
    expect(venueSeatingAsks({ category: GAMES, serviceStyle: 'mixed', hasOutdoorSeating: false })).toEqual({ service: true, outdoor: true });
  });

  test('set-up asks an axe throwing place its own questions', () => {
    const room = onboarding(6, GAMES);
    expect(screen.getByText('How many people can play at once')).toBeTruthy();
    expect(screen.queryByText('How people are served')).toBeNull();
    expect(screen.queryByText('Outdoor seating')).toBeNull();
    room.unmount();
    const groups = onboarding(7, GAMES);
    expect(screen.getByText('How long one visit lasts')).toBeTruthy();
    expect(screen.getByText('Typical price per person')).toBeTruthy();
    groups.unmount();
    const clock = onboarding(8, GAMES);
    expect(screen.getByText('Who can come in?')).toBeTruthy();
    clock.unmount();
    const bar = onboarding(6, BAR);
    expect(screen.getByText('How people are served')).toBeTruthy();
    bar.unmount();
  });
});

describe('the settings editor in the light tone', () => {
  test('every colour it names is one the app defines in both themes', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8');
    const from = app.indexOf('const venueIntakeTone = (dark) => (dark ? {');
    const light = app.slice(app.indexOf('} : {', from), app.indexOf('});', from));
    const names = [...new Set([...light.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]))];
    expect(names.length).toBeGreaterThanOrEqual(5);
    const dark = css.slice(css.indexOf('[data-theme="dark"] {'));
    for (const name of names) {
      expect(css).toMatch(new RegExp(`\\s${name}: [#r]`));
      expect(dark).toMatch(new RegExp(`\\s${name}: [#r]`));
    }
  });
});
