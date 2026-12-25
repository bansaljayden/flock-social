/** Under a category filter a search's button, rows and count chip hold what the list they open holds. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import ExploreScreen, { resultsChipLabel } from '../screens/ExploreScreen';
import SearchResultsOverlay from '../components/SearchResultsOverlay';
import { VENUE_FILTERS } from '../lib/venueCategory';
import { categorizeVenueTypes } from '../lib/categoryGlyph';
import { exploreProps } from './helpers/screenProps.cjs';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const LIST_SRC = read('components', 'SearchResultsOverlay.js');
const none = () => null;

// App.js's own pin builder, so the list is handed what the app hands it.
const venuesToMapPins = (() => {
  const at = APP.indexOf('  const venuesToMapPins = useCallback(');
  if (at === -1) throw new Error('venuesToMapPins not found in App.js');
  const src = APP.slice(at, APP.indexOf(');', APP.indexOf('\n  }, [', at)) + 2);
  return new Function('useCallback', 'crowdPredictionsRef', 'categorizeVenue', `${src}\nreturn venuesToMapPins;`)((fn) => fn, { current: {} }, categorizeVenueTypes);
})();

const LIST_PARAMS = LIST_SRC.slice(LIST_SRC.indexOf('export default function SearchResultsOverlay({'), LIST_SRC.indexOf('}) {'))
  .split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z_]\w*,$/.test(l)).map((l) => l.replace(/,$/, ''));

// What the list says it holds once this answer is its pins.
function listed(answer, { category = 'All', maxLevel = 4 } = {}) {
  const pins = venuesToMapPins(answer);
  const props = Object.assign(Object.fromEntries(LIST_PARAMS.map((n) => [n, jest.fn()])), {
    DialogBehavior: none, EmptyMark: none, ListSkeleton: none, SearchInputLocal: none, colors: {}, crowdPredictions: {},
    searchResultsInputRef: { current: null }, searchResultsSort: 'recommended', tableParty: 2, userLocation: null,
    venueLoadError: '', venueQuery: 'bar', venueSearching: false, category,
    allVenues: pins, budgetFilteredVenues: pins.filter((v) => !v.price_level || v.price_level <= maxLevel),
  });
  const { container, unmount } = render(<SearchResultsOverlay {...props} />);
  const count = Number(screen.getByText(/^\d+ results?$/).textContent.split(' ')[0]);
  const words = container.textContent;
  unmount();
  return { count, words };
}

const box = (over) => exploreProps({ showSearchDropdown: true, venueQuery: 'bar', venueResultsFor: 'bar', pinsFor: '', mapFitRequest: null, ...over });
const seeAll = () => screen.queryByRole('button', { name: /See (all \d+|1 result)/ });
const promised = () => (seeAll() ? Number(seeAll().textContent.match(/\d+/)[0]) : 0);

const row = (id, name, types, more) => ({ place_id: id, name, formatted_address: `${id} Main St`, types, ...more });
const ANCHOR = row('p_anchor', 'The Anchor', ['bar', 'restaurant']);
// A pub is nightlife, and a park is food, only by the category their pins are given.
const PUB = row('p_pub', 'Fox and Hound', ['pub']);
const PARK = row('p_park', 'Sand Island', ['park']);
const NOODLE = row('p_noodle', 'Riverbend Noodles', ['restaurant', 'food']);
const JAZZ = row('p_jazz', 'Blue Note Jazz', ['bar']);
const HALL = row('p_hall', 'Steel Stage', ['concert_hall']);
const GYM = row('p_gym', 'Iron Works', ['gym']);
const LANES = row('p_lanes', 'Town Lanes', ['bowling_alley']);
const STEAK = row('p_steak', 'Prime Cut', ['steak_house', 'restaurant'], { price_level: 4 });
const ANSWER = [ANCHOR, PUB, PARK, NOODLE, JAZZ, HALL, GYM, LANES, STEAK];
const NAMES = ANSWER.map((v) => v.name);
const rows = () => screen.getAllByRole('button').map((b) => NAMES.find((n) => b.textContent.startsWith(n))).filter(Boolean);

const IN_FILTER = {
  All: NAMES,
  Food: ['The Anchor', 'Sand Island', 'Riverbend Noodles', 'Blue Note Jazz', 'Prime Cut'],
  Nightlife: ['The Anchor', 'Fox and Hound', 'Blue Note Jazz'],
  Activities: ['Town Lanes'],
  'Live Music': ['Blue Note Jazz', 'Steel Stage'],
  Sports: ['Iron Works', 'Town Lanes'],
};

test('every filter is covered', () => {
  expect(Object.keys(IN_FILTER)).toEqual(VENUE_FILTERS);
});

describe.each(VENUE_FILTERS)('%s', (category) => {
  test('the button promises what the list it opens holds', () => {
    const list = listed(ANSWER, { category });
    expect(list.count).toBe(IN_FILTER[category].length);
    render(<ExploreScreen {...box({ category, venueResults: ANSWER })} />);
    expect(promised()).toBe(list.count);
  });

  test('the rows under it are places of that filter, in the search\'s order', () => {
    render(<ExploreScreen {...box({ category, venueResults: ANSWER })} />);
    expect(rows()).toEqual(IN_FILTER[category].slice(0, 4));
  });
});

describe('a filter none of the answer is in', () => {
  const NO_MUSIC = [ANCHOR, PUB, NOODLE, PARK, GYM, LANES];
  const said = 'No live music spots here. Pick another filter.';

  test('the list would open empty, so there is no button to open it and no rows', () => {
    expect(listed(NO_MUSIC, { category: 'Live Music' }).count).toBe(0);
    render(<ExploreScreen {...box({ category: 'Live Music', venueResults: NO_MUSIC })} />);
    expect(seeAll()).toBeNull();
    expect(rows()).toEqual([]);
  });

  test('the box says what the list says: the filter left nothing, not the search', () => {
    expect(listed(NO_MUSIC, { category: 'Live Music' }).words).toContain(said);
    render(<ExploreScreen {...box({ category: 'Live Music', venueResults: NO_MUSIC })} />);
    expect(screen.getByText(said)).toBeTruthy();
    expect(screen.queryByText(/Try a different search/)).toBeNull();
  });

  test('it stays, under the progress line, while the box is asked again, as rows do', () => {
    render(<ExploreScreen {...box({ category: 'Live Music', venueResults: NO_MUSIC, venueQuery: 'bars', venueSearching: true })} />);
    expect(screen.getByText(said)).toBeTruthy();
    expect(document.querySelector('[data-search-progress]')).not.toBeNull();
  });

  test('a search that found nothing still says so', () => {
    render(<ExploreScreen {...box({ category: 'Live Music', venueResults: [] })} />);
    expect(screen.getByText('No venues found. Try a different search.')).toBeTruthy();
    expect(screen.queryByText(/Pick another filter/)).toBeNull();
  });
});

describe('under the group\'s budget', () => {
  const budget = { budgetStatus: { isReady: true, ceiling: 30 }, getMaxPriceLevel: () => 2 };

  test('the budget is the one App.js puts on the pins', () => {
    expect(APP).toMatch(/const budgetFilteredVenues = useMemo\(\s*\(\) => allVenues\.filter\(v => !v\.price_level \|\| v\.price_level <= budgetMaxPL\),/);
  });

  test.each(['All', 'Food'])('%s: a place above it is not promised or drawn, as it is not listed', (category) => {
    // Leading the answer, it would lead the rows.
    const answer = [STEAK, ...ANSWER.filter((v) => v !== STEAK)];
    const affordable = IN_FILTER[category].filter((n) => n !== 'Prime Cut');
    const list = listed(answer, { category, maxLevel: 2 });
    expect(list.count).toBe(affordable.length);
    render(<ExploreScreen {...box({ category, venueResults: answer, ...budget })} />);
    expect(promised()).toBe(list.count);
    expect(rows()).toEqual(affordable.slice(0, 4));
  });

  test.each([
    ['one place', [STEAK], "The one spot here is above your group's budget, so it does not show. The search worked."],
    ['two places', [STEAK, { ...STEAK, place_id: 'p_steak2', name: 'Prime Cut Two' }], "All 2 spots here are above your group's budget, so none show. The search worked."],
  ])('an answer of %s, all above it, says so as the list does', (_, answer, said) => {
    expect(listed(answer, { maxLevel: 2 }).words).toContain(said);
    render(<ExploreScreen {...box({ venueResults: answer, ...budget })} />);
    expect(seeAll()).toBeNull();
    expect(screen.getByText(said)).toBeTruthy();
  });
});

test('a place the answer repeats is one pin, so it is promised once and drawn once', () => {
  const answer = [ANCHOR, JAZZ, ANCHOR];
  expect(listed(answer).count).toBe(2);
  render(<ExploreScreen {...box({ venueResults: answer })} />);
  expect(promised()).toBe(2);
  expect(rows()).toEqual(['The Anchor', 'Blue Note Jazz']);
});

describe('the count chip over the map, while the pins still answer older words', () => {
  // Pins of another search: one of them is live music, none of the box's answer below is.
  const older = venuesToMapPins([NOODLE, GYM, LANES, HALL]);
  const map = (over) => box({ showSearchDropdown: false, budgetFilteredVenues: older, allVenues: older, ...over });
  const chip = () => screen.queryByRole('button', { name: /^(1 result|All \d+ results)$/ });

  test.each(VENUE_FILTERS)('%s: it counts the box\'s answer as the list its tap opens holds it', (category) => {
    const list = listed(ANSWER, { category });
    render(<ExploreScreen {...map({ category, venueResults: ANSWER })} />);
    expect(chip().textContent).toBe(resultsChipLabel(list.count));
  });

  test('it is not drawn for an answer the filter leaves nothing of', () => {
    expect(listed([ANCHOR, PUB, NOODLE], { category: 'Live Music' }).count).toBe(0);
    render(<ExploreScreen {...map({ category: 'Live Music', venueResults: [ANCHOR, PUB, NOODLE] })} />);
    expect(chip()).toBeNull();
  });
});
