/**
 * What's on near you: the weekly nights and venues' own events around the person, on a Nest with no
 * plan, each opening its place.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, cleanup, fireEvent, within } = require('@testing-library/react');
const { default: NestNights, NIGHT_ROWS, MORE_NIGHTS } = require('../components/nest/NestNights');
const { default: Icons } = require('../components/ui/Icons');
const { nightIcon, nightRows, nightsHour, roughSpot } = require('../lib/nightsNear');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

// Tuesday, 6 PM.
const NOW = new Date(2027, 0, 5, 18, 0);
const night = (id, extra = {}) => ({
  place_id: id, name: `Place ${id}`, town: 'Bethlehem', title: 'Trivia night',
  event_date: '2027-01-05', event_time: '19:30', starts_at: '19:30', repeats_weekly: true, ...extra,
});
const draw = (nights, props = {}) => render(React.createElement(NestNights, { nights, now: NOW, onOpen: jest.fn(), ...props }));

afterEach(cleanup);

test('a row says what is on, where and when, and opens the place', () => {
  const onOpen = jest.fn();
  const { getByRole } = draw([night('a'), night('b', { event_date: '2027-01-06' }), night('c', { event_date: '2027-01-08', town: undefined })], { onOpen });
  const band = getByRole('region', { name: "What's on near you" });
  expect(within(band).getAllByRole('button').map((b) => Array.from(b.querySelectorAll('span > span')).filter((s) => !s.children.length).map((s) => s.textContent))).toEqual([
    ['Trivia night', 'Place a, Bethlehem', 'Today', '7:30 PM'],
    ['Trivia night', 'Place b, Bethlehem', 'Tomorrow', '7:30 PM'],
    ['Trivia night', 'Place c', 'Friday', '7:30 PM'],
  ]);
  fireEvent.click(within(band).getByRole('button', { name: /Place b/ }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ place_id: 'b' }));
});

test('one that has started is gone, and one with no hour to read stays', () => {
  const rows = nightRows([
    night('started', { event_time: '18:00', starts_at: '18:00' }),
    night('last-night', { event_date: '2027-01-04' }),
    night('party', { event_time: '5 PM', starts_at: '17:00', repeats_weekly: undefined }),
    night('doors', { event_time: 'doors at dusk', starts_at: undefined, repeats_weekly: undefined }),
    night('soon', { event_time: '18:15', starts_at: '18:15' }),
  ], NOW);
  expect(rows.map((e) => e.place_id)).toEqual(['doors', 'soon']);
  const { getByRole } = draw([night('doors', { event_time: 'doors at dusk', starts_at: undefined })]);
  expect(getByRole('button').textContent).toContain('doors at dusk');
});

test('just after midnight, one at 12:30 AM of last night is still tonight', () => {
  const now = new Date(2027, 0, 9, 0, 10);
  const { getByRole } = draw([night('dj', { title: 'DJ night', event_date: '2027-01-08', event_time: '12:30 AM', starts_at: '00:30' })], { now });
  expect(getByRole('button').textContent).toContain('Tonight12:30 AM');
});

test('a place takes one row, with its next night', () => {
  const rows = nightRows([night('a'), night('b'), night('a', { event_date: '2027-01-07', title: 'Karaoke night' })], NOW);
  expect(rows.map((e) => [e.place_id, e.title])).toEqual([['a', 'Trivia night'], ['b', 'Trivia night']]);
});

test('it shows a few, and more when asked', () => {
  const many = Array.from({ length: 20 }, (_, i) => night(`p${i}`));
  const { getAllByRole, getByRole, queryByRole } = draw(many);
  expect(getAllByRole('button', { name: /^Trivia night/ })).toHaveLength(NIGHT_ROWS);
  fireEvent.click(getByRole('button', { name: 'See more nights' }));
  expect(getAllByRole('button', { name: /^Trivia night/ })).toHaveLength(MORE_NIGHTS);
  expect(queryByRole('button', { name: 'See more nights' })).toBeNull();
});

test('nothing on, or an answer that is not a list, draws nothing', () => {
  for (const nights of [[], null, undefined, {}, [null, {}]]) {
    const { container } = draw(nights);
    expect(container.firstChild).toBeNull();
    cleanup();
  }
});

test('every kind of night has an icon that is in the set', () => {
  const kinds = {
    'Trivia night': 'helpCircle', Quizzo: 'helpCircle', 'Music trivia': 'helpCircle', 'Trivia or music bingo': 'helpCircle',
    'Karaoke night': 'mic', 'Open mic night': 'mic', 'Live music': 'music', 'DJ night': 'music', 'Jazz jam': 'music', 'Piano bar': 'music',
    'Bingo night': 'gamepad', 'Music bingo': 'gamepad', 'Board game night': 'gamepad', 'Cosmic bowling': 'sports', 'Roller skating': 'sports',
    'Paint and sip': 'calendar', '': 'calendar',
  };
  for (const [title, icon] of Object.entries(kinds)) expect([title, nightIcon(title)]).toEqual([title, icon]);
  for (const icon of Object.values(kinds)) expect(typeof Icons[icon]).toBe('function');
});

test('only a rough spot is sent, and not at all without one', () => {
  expect(roughSpot({ lat: 40.6259, lng: -75.3705 })).toBe('40.6,-75.4');
  expect(roughSpot({ lat: 40, lng: -75.04 })).toBe('40.0,-75.0');
  for (const none of [null, undefined, {}, { lat: 40.6 }, { lat: '40.6', lng: '-75.4' }]) expect(roughSpot(none)).toBeNull();
  expect(APP).toMatch(/const nightsSpot = locationEnabled \? roughSpot\(userLocation\) : null;/);
  expect(APP).toMatch(/if \(!nightsSpot\) return undefined;[\s\S]{0,200}?getNightsNear\(nightsSpot\)/);
});

test('a page left open reads them again each hour, as the nights that have begun drop out', () => {
  const hour = (h, min, d = 5) => nightsHour(new Date(2027, 0, d, h, min));
  expect(hour(18, 0)).toBe(hour(18, 59));
  expect(new Set([hour(18, 0), hour(19, 0), hour(18, 0, 6)]).size).toBe(3);
  expect(APP).toMatch(/const nightsRead = nightsHour\(\);/);
  expect(APP).toMatch(/\}, \[nightsSpot, nightsRead\]\);/);
});

test('on the Nest it is under Start a flock, and only with no plan, no answer open and location on', () => {
  const at = APP.indexOf('<NestNights ');
  expect(at).toBeGreaterThan(APP.indexOf('data-nest-band="empty"'));
  expect(at).toBeLessThan(APP.indexOf('{nestBirdieFirst && nestBirdieSection}'));
  expect(APP.slice(at - 200, at)).toMatch(/\{nestBirdieFirst && !nestThreadOpen && locationEnabled && \(\n\s+$/);
});
