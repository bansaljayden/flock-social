/**
 * GET /api/venue-dashboard/public-events/:placeId decides who may see each event and puts
 * them soonest first (backend venuePublicEventsRealDb.test.js).
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, within } = require('@testing-library/react');

jest.mock('../components/ui/MapsChooser', () => ({
  __esModule: true,
  default: () => null,
  openMapsChooser: jest.fn(() => true),
  closeMapsChooser: jest.fn(),
}));
jest.mock('../services/api', () => ({
  __esModule: true,
  submitVenueReview: jest.fn(),
  getPublicReviews: jest.fn(() => Promise.resolve({ reviews: [] })),
}));

const SectionModule = require('../components/overlays/VenueEventsSection');
const VenueDetailSheet = require('../components/overlays/VenueDetailSheet').default;
const {
  parseEventDay, eventDayLabel, eventWhenLine, weeklyWhenLine, eventPlanWhen, planDayChoice, eventPickerBounds, EVENT_STATUS_LINE,
} = require('../lib/venueEvents');
const { dateKeyOf, resolveEventTime } = require('../lib/planTime');

const VenueEventsSection = SectionModule.default;
const { FIRST_SHOWN, eventPhotoIndex } = SectionModule;

const SRC = path.resolve(__dirname, '..');
const readSrc = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = readSrc('App.js');
const API = readSrc('services', 'api.js');
const SHEET = readSrc('components', 'overlays', 'VenueDetailSheet.js');
const SECTION = readSrc('components', 'overlays', 'VenueEventsSection.js');

const colors = { navy: '#0d2847', navyBg: '#0d2847', steel: '#2d5a87', amber: '#F5B942' };
const PHOTO = 'https://api.test/api/venues/photo?ref=abc&w=800';

// Dates on the test machine's own calendar, the way the card reads them.
const dayFromNow = (n) => {
  const now = new Date();
  return dateKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
};
const EVENTS = [
  { id: 31, title: 'Live jazz', event_date: dayFromNow(0), event_time: '9 PM' },
  { id: 32, title: 'Trivia night', event_date: dayFromNow(1), event_time: '8 PM' },
  { id: 33, title: 'Open mic', event_date: dayFromNow(9), event_time: null },
  { id: 34, title: 'Salsa class', event_date: dayFromNow(12), event_time: '7:30 PM' },
  { id: 35, title: 'Comedy hour', event_date: dayFromNow(20), event_time: 'doors at 8' },
];

describe('the dates read on the reader\'s own calendar', () => {
  // Wednesday 21 October 2026, 8 pm, wherever the test runs.
  const NOW = new Date(2026, 9, 21, 20, 0, 0);

  test('a calendar date is that day locally, and anything else is not a date', () => {
    expect(parseEventDay('2026-10-24').getDate()).toBe(24);
    expect(parseEventDay('2026-10-24').getHours()).toBe(0);
    for (const bad of ['Friday', '10/24', '2026-02-30', '2026-13-01', '', null, undefined, 20261024]) {
      expect(parseEventDay(bad)).toBeNull();
    }
  });

  test('today, tomorrow, the coming week by name, then the date', () => {
    expect(eventDayLabel('2026-10-21', NOW)).toBe('Today');
    expect(eventDayLabel('2026-10-22', NOW)).toBe('Tomorrow');
    expect(eventDayLabel('2026-10-24', NOW)).toBe('Saturday');
    expect(eventDayLabel('2026-10-27', NOW)).toBe('Tuesday');
    expect(eventDayLabel('2026-10-28', NOW)).toBe('Wed, Oct 28');
    expect(eventDayLabel('2027-01-15', NOW)).toBe('Fri, Jan 15, 2027');
    // The server keeps an event until the morning after it.
    expect(eventDayLabel('2026-10-20', NOW)).toBe('Last night');
    expect(eventDayLabel('2026-10-20', NOW, { nights: true })).toBe('Last night');
    expect(eventDayLabel('2026-10-20', NOW, { nights: false })).toBe('Yesterday');
    expect(eventWhenLine('2026-10-20', '10 AM', NOW, { nights: false })).toBe('Yesterday · 10 AM');
    expect(eventDayLabel('Friday', NOW)).toBeNull();
  });

  test('one line for when: the day and the owner\'s own time, or an older event\'s words as typed', () => {
    expect(eventWhenLine('2026-10-22', '9 PM', NOW)).toBe('Tomorrow · 9 PM');
    expect(eventWhenLine('2026-10-21', null, NOW)).toBe('Today');
    expect(eventWhenLine('this Friday', 'doors 9', NOW)).toBe('this Friday · doors 9');
    // The clock box saves "20:00".
    expect(eventWhenLine('2026-10-22', '20:00', NOW)).toBe('Tomorrow · 8 PM');
    expect(eventWhenLine('2026-10-22', '20:30', NOW)).toBe('Tomorrow · 8:30 PM');
    expect(eventWhenLine('2026-10-22', '25:99', NOW)).toBe('Tomorrow · 25:99');
    expect(eventWhenLine(null, null, NOW)).toBe('');
    expect(`${eventWhenLine('2026-10-22', '9 PM', NOW)}`).not.toMatch(/—/);
  });

  test('a weekly event is every Tuesday, but today on its day and tomorrow the day before', () => {
    const line = (date) => eventWhenLine(date, '19:00', NOW, { weekly: true });
    expect(line('2026-10-21')).toBe('Today · 7 PM');
    expect(line('2026-10-22')).toBe('Tomorrow · 7 PM');
    expect(line('2026-10-27')).toBe('Every Tuesday · 7 PM');
    // Still served the morning after its night.
    expect(line('2026-10-20')).toBe('Every Tuesday · 7 PM');
    // One that has not begun, or misses a holiday, says when it is on.
    expect(line('2026-10-28')).toBe('Every Wednesday from Oct 28 · 7 PM');
    expect(line('2026-11-03')).toBe('Every Tuesday from Nov 3 · 7 PM');
  });

  test('the owner\'s list says which day a weekly event is on, and from when while that is far off', () => {
    expect(weeklyWhenLine('2026-08-04', '7 PM', NOW)).toBe('Every Tuesday · 7 PM');
    expect(weeklyWhenLine('2026-10-21', null, NOW)).toBe('Every Wednesday');
    expect(weeklyWhenLine('2026-10-27', '19:30', NOW)).toBe('Every Tuesday · 7:30 PM');
    expect(weeklyWhenLine('2026-11-03', '7 PM', NOW)).toBe('Every Tuesday from Nov 3 · 7 PM');
    expect(weeklyWhenLine('Tuesdays', '7 PM', NOW)).toBe('Tuesdays · 7 PM');
  });

  test('a plan from an event starts on its next night, and never on one that has gone', () => {
    const plan = (e) => eventPlanWhen(e, NOW);
    expect(plan({ event_date: '2026-10-24', starts_at: '19:30' })).toEqual({ day: '2026-10-24', time: '7:30 PM' });
    expect(plan({ event_date: '2026-10-24', event_time: 'doors at 9' })).toEqual({ day: '2026-10-24', time: null });
    // Tonight, an hour from now, an hour ago and long ago: it is eight in the evening.
    expect(plan({ event_date: '2026-10-21', starts_at: '21:00' })).toEqual({ day: '2026-10-21', time: '9 PM' });
    expect(plan({ event_date: '2026-10-21', starts_at: '19:00' })).toEqual({ day: '2026-10-21', time: '9 PM' });
    expect(plan({ event_date: '2026-10-21', starts_at: '18:00' })).toBeNull();
    expect(eventPlanWhen({ event_date: '2026-12-31', starts_at: '21:30' }, new Date(2026, 11, 31, 23, 10))).toEqual({ day: '2026-12-31', time: '12 AM' });
    expect(plan({ event_date: '2026-10-20', starts_at: '21:00' })).toBeNull();
    expect(plan({ event_date: 'Friday', starts_at: '21:00' })).toBeNull();
    expect(plan(null)).toBeNull();
    // A weekly one that has started, or was last night, is next week's.
    const weekly = { repeats_weekly: true };
    expect(plan({ ...weekly, event_date: '2026-10-21', starts_at: '21:00' })).toEqual({ day: '2026-10-21', time: '9 PM' });
    expect(plan({ ...weekly, event_date: '2026-10-21', starts_at: '20:00' })).toEqual({ day: '2026-10-28', time: '8 PM' });
    expect(plan({ ...weekly, event_date: '2026-10-20', starts_at: '19:00' })).toEqual({ day: '2026-10-27', time: '7 PM' });
    expect(plan({ ...weekly, event_date: '2026-10-21' })).toEqual({ day: '2026-10-21', time: null });
    // The one after a holiday, and none after a season's last, as the server says.
    expect(plan({ ...weekly, event_date: '2026-10-21', starts_at: '19:00', next_date: '2026-11-04' })).toEqual({ day: '2026-11-04', time: '7 PM' });
    expect(plan({ ...weekly, event_date: '2026-10-21', starts_at: '21:00', next_date: '2026-11-04' })).toEqual({ day: '2026-10-21', time: '9 PM' });
    expect(plan({ ...weekly, event_date: '2026-10-21', starts_at: '19:00', next_date: null })).toBeNull();
  });

  test('an event after midnight is still tonight\'s until it starts', () => {
    // Friday October 23 at 12:30 AM is the end of that Friday night.
    const friday = { event_date: '2026-10-23', starts_at: '00:30' };
    const at = (d, h, min) => new Date(2026, 9, d, h, min);
    const line = (now) => eventWhenLine('2026-10-23', '12:30 AM', now);
    expect([line(at(22, 20, 0)), line(at(23, 20, 0)), line(at(24, 0, 10)), line(at(24, 5, 0))])
      .toEqual(['Tomorrow · 12:30 AM', 'Tonight · 12:30 AM', 'Tonight · 12:30 AM', 'Last night · 12:30 AM']);
    expect(eventWhenLine('2026-10-24', '12:30 AM', at(24, 0, 10))).toBe('Tomorrow · 12:30 AM');
    expect(eventWhenLine('2026-10-23', '9 PM', at(24, 0, 10))).toBe('Last night · 9 PM');

    expect(eventPlanWhen(friday, at(24, 0, 10))).toEqual({ day: '2026-10-23', time: '12:30 AM' });
    // Begun, it is planned for the next hour of the same night, or 4 AM of the day itself.
    expect(eventPlanWhen(friday, at(24, 1, 10))).toEqual({ day: '2026-10-23', time: '2 AM' });
    expect(eventPlanWhen(friday, at(24, 2, 40))).toBeNull();
    expect(eventPlanWhen({ ...friday, starts_at: '02:30' }, at(24, 3, 10))).toEqual({ day: '2026-10-24', time: '4 AM' });
    expect(eventPlanWhen(friday, at(24, 5, 0))).toBeNull();
    const weekly = { ...friday, repeats_weekly: true };
    expect(eventPlanWhen(weekly, at(24, 0, 10))).toEqual({ day: '2026-10-23', time: '12:30 AM' });
    expect(eventPlanWhen(weekly, at(24, 0, 40))).toEqual({ day: '2026-10-30', time: '12:30 AM' });

    // And the create form makes it for that hour.
    const made = (now) => resolveEventTime(planDayChoice('2026-10-23', now), '12:30 AM', now);
    expect([made(at(22, 20, 0)), made(at(23, 20, 0)), made(at(24, 0, 10))]).toEqual([at(24, 0, 30), at(24, 0, 30), at(24, 0, 30)]);
  });

  test('that day in the create form\'s own words', () => {
    expect(planDayChoice('2026-10-21', NOW)).toBe('Tonight');
    expect(planDayChoice('2026-10-22', NOW)).toBe('Tomorrow');
    expect(planDayChoice('2026-10-23', NOW)).toBe('2026-10-23');
  });

  test('the picker offers today through a year on, inside what the server takes', () => {
    expect(eventPickerBounds(NOW)).toEqual({ min: '2026-10-21', max: '2027-10-21' });
  });

  test('the owner\'s status lines are plain and carry no em dash', () => {
    expect(Object.keys(EVENT_STATUS_LINE).sort()).toEqual(['needs_date', 'other_place', 'past', 'shown', 'shown_over21']);
    for (const line of Object.values(EVENT_STATUS_LINE)) expect(line).not.toMatch(/—/);
  });
});

describe('the Happening here section', () => {
  const mount = (over = {}) => {
    const onReport = jest.fn();
    const utils = render(React.createElement(VenueEventsSection, { events: EVENTS.slice(0, 2), photos: [PHOTO], colors, onReport, ...over }));
    return { ...utils, onReport };
  };

  test('nothing to show draws nothing at all, not an empty heading', () => {
    for (const events of [[], undefined, null]) {
      const { container, unmount } = mount({ events });
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  test('each event in the order given, with its day and time over the venue\'s own photo', () => {
    const { container } = mount();
    expect(screen.getByRole('heading', { name: /Happening here/ })).toBeTruthy();
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Today · 9 PMLive jazz',
      'Tomorrow · 8 PMTrivia night',
    ]);
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(2);
    for (const img of imgs) {
      expect(img.getAttribute('src')).toBe(PHOTO);
      expect(img.getAttribute('alt')).toBe('');
    }
    expect(screen.queryByTestId('venue-event-art')).toBeNull();
  });

  test('a photo that fails to load turns the cards over it to the drawn art, never a broken image', () => {
    const { container } = mount();
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getAllByTestId('venue-event-art')).toHaveLength(2);
    // The art is drawn, hidden from screen readers, and uses the app's navy.
    const art = screen.getAllByTestId('venue-event-art')[0];
    expect(art.tagName.toLowerCase()).toBe('svg');
    expect(art.getAttribute('aria-hidden')).toBe('true');
    expect(art.querySelector('rect').getAttribute('fill')).toBe(colors.navyBg);
  });

  test('no photo at all (Places has none for the venue) is the drawn art from the start', () => {
    for (const photos of [null, undefined, [], [null], [undefined], ['']]) {
      const { container, unmount } = mount({ photos });
      expect(container.querySelectorAll('img')).toHaveLength(0);
      expect(screen.getAllByTestId('venue-event-art')).toHaveLength(2);
      unmount();
    }
  });

  test('the next venue\'s photo gets its own chance after the last one failed', () => {
    const { container, rerender, onReport } = mount();
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelectorAll('img')).toHaveLength(0);
    rerender(React.createElement(VenueEventsSection, { events: EVENTS.slice(0, 2), photos: [`${PHOTO}&next=1`], colors, onReport }));
    expect(container.querySelectorAll('img')).toHaveLength(2);
  });

  const srcs = (container) => [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));
  const FOUR = [0, 1, 2, 3].map((n) => `${PHOTO}&n=${n}`);

  test('each event is over a different photo of the venue, starting after the one the top of the card shows', () => {
    const { container } = mount({ events: EVENTS.slice(0, 3), photos: FOUR });
    expect(srcs(container)).toEqual([FOUR[1], FOUR[2], FOUR[3]]);
  });

  test('a short list of photos goes round, and a venue with one photo has it behind every event', () => {
    const { container } = mount({ events: EVENTS.slice(0, 3), photos: FOUR.slice(0, 2) });
    expect(srcs(container)).toEqual([FOUR[1], FOUR[0], FOUR[1]]);
    expect(eventPhotoIndex([PHOTO], 4)).toBe(0);
    expect(eventPhotoIndex([null, '', PHOTO], 0)).toBe(2);
    expect(eventPhotoIndex(undefined, 0)).toBe(-1);
  });

  test('one photo that fails turns only the card over it to the drawn art', () => {
    const { container } = mount({ events: EVENTS.slice(0, 3), photos: FOUR });
    fireEvent.error(container.querySelector(`img[src="${FOUR[2]}"]`));
    expect(srcs(container)).toEqual([FOUR[1], FOUR[3]]);
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(within(items[1]).getByTestId('venue-event-art')).toBeTruthy();
    expect(screen.getAllByTestId('venue-event-art')).toHaveLength(1);
  });

  test('every event can be reported, by name', () => {
    const { onReport } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Report Trivia night' }));
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport.mock.calls[0][0]).toMatchObject({ id: 32, title: 'Trivia night' });
  });

  test('an event starts a flock from its card, with its next night', () => {
    const onPlan = jest.fn();
    const events = [
      { id: 41, title: 'Quiz', event_date: dayFromNow(4), event_time: '19:00', starts_at: '19:00', repeats_weekly: true },
      { id: 42, title: 'Last night', event_date: dayFromNow(-1), event_time: '9 PM', starts_at: '21:00' },
    ];
    mount({ events, onPlan });
    // One that has gone by is still listed until the morning, with nothing to start.
    expect(screen.getAllByRole('button', { name: /^Start a flock for/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Start a flock for Quiz' }));
    expect(onPlan).toHaveBeenCalledTimes(1);
    expect(onPlan.mock.calls[0]).toEqual([events[0], { day: dayFromNow(4), time: '7 PM' }]);
  });

  test('a card that cannot start one offers none', () => {
    mount();
    expect(screen.queryByRole('button', { name: /Start a flock/ })).toBeNull();
  });

  test('a long list shows the first few and offers the rest', () => {
    mount({ events: EVENTS });
    expect(FIRST_SHOWN).toBe(3);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    const more = screen.getByRole('button', { name: 'Show all 5 events' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Comedy hour')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  test('no Places photo is part of the code: the fallback is drawn, and no image is imported', () => {
    expect(SECTION).not.toMatch(/import [^;]+ from '[^']+\.(jpe?g|png|webp|gif|avif)'/);
    expect(SECTION).toMatch(/<svg/);
    expect(SECTION).not.toMatch(/VENUE_PHOTO_PLACEHOLDER/);
  });
});

describe('on the venue card', () => {
  const PARAM_SRC = SHEET.slice(SHEET.indexOf('const VenueDetailSheet = ({'), SHEET.indexOf('}) => {'));
  const PARAMS = [...PARAM_SRC.matchAll(/^\s+([A-Za-z]+),/gm)].map((m) => m[1]);
  const props = (over = {}) => {
    const p = {};
    for (const name of PARAMS) p[name] = jest.fn();
    return Object.assign(p, {
      DialogBehavior: () => null,
      SearchInputLocal: () => null,
      httpUrl: (u) => (typeof u === 'string' && /^https?:/.test(u) ? u : null),
      colors,
      venueDetailModal: { place_id: 'ChIJcopperFinch01', name: 'The Copper Finch', formatted_address: '12 Main St', loading: false, photos: [PHOTO, `${PHOTO}&n=2`] },
      venueDetailPhotoIdx: 0,
      venueDetailPromos: [],
      venueDetailEvents: EVENTS.slice(0, 2),
      venueDetailReviews: [],
      venueDetailReviewTotal: 0,
      venueDetailReviewsError: null,
      venueDetailReturnTo: null,
      pickingVenueForDm: null,
      pickingVenueForFlockId: null,
      showReviewForm: false,
      reviewRating: 0,
      reviewText: '',
      reviewSubmitting: false,
      flocks: [],
      flocksRef: { current: [] },
      meRef: { current: null },
      // The sheet's own crowd read: none of this place, none on the way.
      venueDetailCrowd: null,
      venueOwnerView: false,
      partySize: null,
    }, over);
  };

  test('the card shows its events over its other photos, and reports them as venue events', () => {
    const p = props();
    render(React.createElement(VenueDetailSheet, p));
    const section = screen.getByRole('heading', { name: /Happening here/ }).closest('section');
    const imgs = section.querySelectorAll('img');
    expect(imgs).toHaveLength(2);
    // The top of the card shows photos[0]; the events start on the next one
    // and go round a two-photo list.
    expect([...imgs].map((img) => img.getAttribute('src'))).toEqual([`${PHOTO}&n=2`, PHOTO]);
    fireEvent.click(within(section).getByRole('button', { name: 'Report Live jazz' }));
    expect(p.setModerationTarget).toHaveBeenCalledWith({ userName: 'this venue', contentType: 'venue_event', contentId: 31 });
  });

  test('a card with only a seed photo uses that one', () => {
    render(React.createElement(VenueDetailSheet, props({
      venueDetailModal: { place_id: 'ChIJcopperFinch01', name: 'The Copper Finch', loading: false, photos: [], photo_url: `${PHOTO}&seed=1` },
    })));
    const section = screen.getByRole('heading', { name: /Happening here/ }).closest('section');
    for (const img of section.querySelectorAll('img')) expect(img.getAttribute('src')).toBe(`${PHOTO}&seed=1`);
  });

  test('Start a flock on an event opens the create form with the place, the event and its night', () => {
    const p = props();
    render(React.createElement(VenueDetailSheet, p));
    fireEvent.click(screen.getByRole('button', { name: 'Start a flock for Trivia night' }));
    expect(p.planVenueEvent).toHaveBeenCalledTimes(1);
    const [venue, when] = p.planVenueEvent.mock.calls[0];
    expect(venue).toMatchObject({ name: 'The Copper Finch', place_id: 'ChIJcopperFinch01', event_name: 'Trivia night' });
    // The day and hour stay the person's to change, so no fixed event time goes with them.
    expect(Object.keys(venue).filter((k) => /^event_(date|time)/.test(k))).toEqual([]);
    expect(when).toEqual({ day: dayFromNow(1), time: null });
    expect(p.setVenueDetailModal).toHaveBeenCalledWith(null);
    expect(p.setCurrentScreen).toHaveBeenCalledWith('create');
    // The place on its own is not picked as well.
    expect(p.setSelectedVenueForCreate).not.toHaveBeenCalled();
  });

  test('a card opened to pick a place for something else, or by the owner, starts no flock from an event', () => {
    for (const over of [{ pickingVenueForDm: true }, { pickingVenueForFlockId: 7 }, { venueDetailReturnTo: { tab: 'chat', screen: 'chatDetail', flockId: 7 } }, { venueOwnerView: true }]) {
      const { unmount } = render(React.createElement(VenueDetailSheet, props(over)));
      expect(screen.getByRole('heading', { name: /Happening here/ })).toBeTruthy();
      expect([over, screen.queryAllByRole('button', { name: /^Start a flock/ }).length]).toEqual([over, 0]);
      unmount();
    }
  });

  test('a venue with no events looks exactly as it did', () => {
    render(React.createElement(VenueDetailSheet, props({ venueDetailEvents: [] })));
    expect(screen.queryByText(/Happening here/)).toBeNull();
  });

  test('moving to another venue starts its list over, folded', () => {
    const p = props({ venueDetailEvents: EVENTS });
    const { rerender } = render(React.createElement(VenueDetailSheet, p));
    fireEvent.click(screen.getByRole('button', { name: 'Show all 5 events' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    rerender(React.createElement(VenueDetailSheet, { ...p, venueDetailModal: { ...p.venueDetailModal, place_id: 'ChIJnextVenue0002', name: 'Juniper Bowl' } }));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });
});

describe('App.js loads, retracts and hands over the list', () => {
  test('the call is the public events read for that place', () => {
    expect(API).toContain('export async function getPublicEvents(placeId) {');
    expect(API).toContain('`/api/venue-dashboard/public-events/${encodeURIComponent(placeId)}`');
  });

  // That the card's effect empties it first and drops a late answer is run in
  // venueSheetOnePlaceAtATime.test.js.

  test('a moderator\'s takedown and the reader\'s own report both drop it live', () => {
    const branch = APP.slice(APP.indexOf("        case 'venue_event':"), APP.indexOf("        case 'venue_review':"));
    expect(branch).toContain('if (hidden) setVenueDetailEvents(prev => dropContentById(prev, ev.contentId));');
    expect(APP).toContain("if (ev.contentType === 'venue_event') setVenueDetailEvents(prev => dropContentById(prev, ev.contentId));");
  });

  // App.js's own handler, run against spies.
  test('the create form takes the event\'s night, and an event with no hour starts on the place\'s usual one', () => {
    const { hoursForVenue } = require('../lib/planHours');
    const at = APP.indexOf('  const planVenueEvent = useCallback(');
    const src = APP.slice(at, APP.indexOf('  }, []);', at) + '  }, []);'.length);
    const calls = {};
    const spy = (name) => (v) => { calls[name] = v; };
    const planAutoWhenRef = { current: { date: 'Tonight', time: '9 PM' } };
    // eslint-disable-next-line no-new-func
    const run = new Function('useCallback', 'planAutoWhenRef', 'setSelectedVenueForCreate', 'setFlockDate', 'setFlockTime', 'planDayChoice', 'hoursForVenue', `${src}\nreturn planVenueEvent;`)(
      (fn) => fn, planAutoWhenRef, spy('venue'), spy('day'), spy('hour'), planDayChoice, hoursForVenue
    );
    const bar = { name: 'The Copper Finch', type: 'Bar', event_name: 'Quiz' };
    run(bar, { day: dayFromNow(4), time: '7 PM' });
    expect(calls).toEqual({ venue: { ...bar, event_hour: '7 PM' }, day: dayFromNow(4), hour: '7 PM' });
    // The form no longer takes an hour it had moved to by itself for one nobody picked.
    expect(planAutoWhenRef.current).toBeNull();
    run({ name: 'Juniper Beans', type: 'Cafe' }, { day: dayFromNow(1), time: null });
    expect([calls.day, calls.hour]).toEqual(['Tomorrow', '11 AM']);
    // A bakery is for the morning, ice cream for after dinner.
    expect([['bakery', 'store'], ['ice_cream_shop', 'bakery'], ['dessert_shop']].map((types) => hoursForVenue({ types }).first)).toEqual(['11 AM', '6 PM', '6 PM']);
    expect(hoursForVenue({ type: 'Bakery' }).first).toBe('11 AM');
    expect(hoursForVenue({ types: ['italian_restaurant', 'restaurant'] }).first).toBe('7 PM');
    expect(APP).toContain('planVenueEvent={planVenueEvent}');
  });

  test('the sheet is handed the list', () => {
    expect(APP).toContain('venueDetailEvents={venueDetailEvents}');
    expect(SHEET).toContain('events={venueDetailEvents}');
    // The seed photo goes under the events only with its Google credit
    // (googlePhotoCredit.test.js): without one, the events go on the art.
    expect(SHEET).toContain('photos={(venueDetailModal.photos && venueDetailModal.photos.length > 0) ? venueDetailModal.photos : (seedCredit ? [venueDetailModal.photo_url] : [])}');
  });
});
