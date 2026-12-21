/** An empty area and a search that found nothing: the screen says one thing at a time. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';

const fs = require('fs');
const path = require('path');

const EXPLORE_SRC = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8').replace(/\r\n/g, '\n');
const EXPLORE_PARAMS = (() => {
  const start = EXPLORE_SRC.indexOf('export default function ExploreScreen({');
  const end = EXPLORE_SRC.indexOf('}) {', start);
  return EXPLORE_SRC.slice(start, end).split('\n').map((l) => l.trim())
    .filter((l) => /^[A-Za-z_]\w*(\s*=.*)?,$/.test(l))
    .map((l) => l.replace(/\s*=.*$/, '').replace(/,$/, ''));
})();
const none = () => null;
const exploreProps = (over = {}) => {
  const p = {};
  for (const name of EXPLORE_PARAMS) p[name] = jest.fn();
  return Object.assign(p, {
    DialogBehavior: none, EmptyMark: none, MapLibreMapView: none, BottomNav: none, SafetyButton: none, SearchInputLocal: none,
    renderConsumerVenueCard: none, REVIEW_HIDE_LOCATION_BANNER: false, fmtMoney: String, ListSkeleton: none,
    activeVenue: null, allVenues: [], budgetFilteredVenues: [], budgetStatus: null, category: 'All', categoryExpanded: false,
    colors: {}, connectResults: [], connectSearch: '', connectSearchError: '', connectSearching: false, discoverNavOpen: false,
    eventsSearchQuery: '', eventsSearchTimerRef: { current: null }, featuredEvents: null, featuredEventsError: '', featuredEventsLoading: false,
    flockMemberLocations: {}, friendStatuses: {}, isDark: false, isExploreVisible: true, locationEnabled: true, locationError: '',
    locationLoading: false, mapVenuesLoaded: true, pickingVenueForCreate: false, pickingVenueForDm: false, pickingVenueForFlockId: null,
    sharingLocationForFlock: null, showConnectPanel: false, showEventsView: false, showSearchDropdown: false, tableParty: 2,
    userLocation: null, venueLoadError: '', venueQuery: '', venueResults: [], venueResultsFor: '', venueSearching: false,
  }, over);
};

test('an empty area is said while nothing is typed', () => {
  render(<ExploreScreen {...exploreProps()} />);
  expect(screen.getByText(/No venues on Flock's map right here yet/)).toBeTruthy();
});

test('once a search is typed, its own note is the only one', () => {
  render(<ExploreScreen {...exploreProps({ venueQuery: 'tacos', venueResults: [], venueResultsFor: 'tacos', showSearchDropdown: true })} />);
  expect(screen.getByText(/No venues found\. Try a different search\./)).toBeTruthy();
  expect(screen.queryByText(/No venues on Flock's map right here yet/)).toBeNull();
});
