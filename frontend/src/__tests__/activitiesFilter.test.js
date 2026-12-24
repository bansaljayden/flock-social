import { VENUE_FILTERS, activitiesNear, filterWord, venueMatchesCategory, withMorePins } from '../lib/venueCategory';
import { categorizeVenueTypes } from '../lib/categoryGlyph';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const pin = (name, types, location) => ({ name, types, category: categorizeVenueTypes(types), location });

const escape = pin('Locked Door Escape Room', ['amusement_center', 'point_of_interest']);
const axes = pin('Sharp Hatchet Throwing', ['point_of_interest', 'establishment']);
const lanes = pin('Lane Nine', ['bowling_alley', 'bar']);
const diner = pin('Corner Diner', ['diner', 'restaurant', 'food']);
const shop = pin('Party Rentals', ['store', 'service']);

test('an escape room, an axe range and a bowling alley are activities, a diner and a shop are not', () => {
  expect(VENUE_FILTERS).toContain('Activities');
  expect([escape, axes, lanes, diner, shop].map((v) => venueMatchesCategory(v, 'Activities'))).toEqual([true, true, true, false, false]);
});

test('an activity place is not listed as food, unless it serves it', () => {
  expect(venueMatchesCategory(escape, 'Food')).toBe(false);
  expect(venueMatchesCategory(axes, 'Food')).toBe(false);
  expect(venueMatchesCategory(pin('Arcade Grill', ['video_arcade', 'restaurant']), 'Food')).toBe(true);
  expect(venueMatchesCategory(diner, 'Food')).toBe(true);
  expect(venueMatchesCategory(shop, 'Food')).toBe(true);
});

test('only activity places within reach of the point join the map', () => {
  const at = { lat: 40.62, lng: -75.37 };
  const near = { ...escape, location: { latitude: 40.63, longitude: -75.38 } };
  const far = { ...lanes, location: { latitude: 42.35, longitude: -71.55 } };
  expect(activitiesNear([near, far, { ...axes, location: null }, { ...diner, location: near.location }], at)).toEqual([near]);
  expect(activitiesNear(undefined, at)).toEqual([]);
});

test('added pins keep every id its own, and nothing new leaves the list as it was', () => {
  const pins = [{ id: 1, place_id: 'a' }, { id: 2, place_id: 'b' }];
  expect(withMorePins(pins, [{ id: 1, place_id: 'b' }, { id: 2, place_id: 'c' }])).toEqual([...pins, { id: 3, place_id: 'c' }]);
  expect(withMorePins(pins, [{ id: 1, place_id: 'a' }])).toBe(pins);
});

test('an empty filter reads as words, and waits for the search to answer', () => {
  expect(filterWord('Activities')).toBe('activity');
  expect(filterWord('Live Music')).toBe('live music');
  expect(read('components', 'map', 'MapLibreMapView.js')).toMatch(/filterHidesAll && !filterLoading && filterCategory/);
  expect(read('screens', 'ExploreScreen.js')).toContain('filterLoading={activitiesLoading === true}');
  expect(read('App.js')).toMatch(/activitiesAskRef\.current = \{ key, answer: searchVenues\(ACTIVITY_SEARCH, key\) \};/);
});
