/** Looking for a place for a plan starts on the places around you, whatever Discover was left showing. */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const OPEN = "  // Looking for a place for a plan starts clean, not in an earlier search's words, pins or filter.\n  useLayoutEffect(() => {";
const from = APP.indexOf(OPEN) + OPEN.length;
const BODY = APP.slice(from, APP.indexOf('\n  }, [pickingVenueForCreate]);', from));

const CALLS = ['setCategory', 'setActiveVenue', 'setShowSearchDropdown', 'setShowSearchResults', 'cancelPendingVenueSearch', 'setVenueQuery', 'setVenueResults', 'setVenueResultsFor', 'setMapVenuesLoaded', 'requestUserLocation'];

function open({ words = '', pinsFor = '', location = true, picking = true } = {}) {
  const did = {};
  const scope = { pickingVenueForCreate: picking, pinsFor, venueQueryRef: { current: words }, locationEnabledRef: { current: location } };
  CALLS.forEach((name) => { scope[name] = (...args) => { did[name] = args; }; });
  // eslint-disable-next-line no-new-func
  new Function(...Object.keys(scope), BODY)(...Object.values(scope));
  return did;
}

test('the lift found the real effect', () => {
  expect(APP.indexOf(OPEN)).toBeGreaterThan(0);
  expect(BODY).toContain('requestUserLocation();');
});

test("an earlier search leaves the box, and the places around take its pins' place", () => {
  expect(open({ words: 'restaurant', pinsFor: 'restaurant' })).toEqual({
    setCategory: ['All'], setActiveVenue: [null], setShowSearchDropdown: [false], setShowSearchResults: [false],
    cancelPendingVenueSearch: [], setVenueQuery: [''], setVenueResults: [[]], setVenueResultsFor: [''], setMapVenuesLoaded: [false], requestUserLocation: [],
  });
});

test('words typed and never searched leave the box, and nothing is asked again', () => {
  const did = open({ words: 'tap ro' });
  expect(did.setVenueQuery).toEqual(['']);
  expect(did.cancelPendingVenueSearch).toEqual([]);
  expect(did.requestUserLocation).toBeUndefined();
});

test('a map already on the places around stays as it is, without its filter', () => {
  expect(open()).toEqual({ setCategory: ['All'], setActiveVenue: [null], setShowSearchDropdown: [false], setShowSearchResults: [false] });
});

test('with location off, the places from the earlier search stay on the map', () => {
  const did = open({ words: 'ramen', pinsFor: 'ramen', location: false });
  expect(did.setVenueQuery).toEqual(['']);
  expect(did.setMapVenuesLoaded).toBeUndefined();
  expect(did.requestUserLocation).toBeUndefined();
});

test('the end of a pick changes nothing', () => {
  expect(open({ picking: false, words: 'ramen', pinsFor: 'ramen' })).toEqual({});
});
