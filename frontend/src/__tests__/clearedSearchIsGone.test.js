/** Clearing the search box takes the whole search with it: the words, the rows, and what the rows answered. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import SearchResultsOverlay from '../components/SearchResultsOverlay';
import { exploreProps } from './helpers/screenProps.cjs';
import { liftCallback } from './helpers/liftSource.cjs';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

const lift = (name, scope) => {
  const all = { useCallback: (fn) => fn, ...scope };
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(all), `${liftCallback(APP, name)}\nreturn ${name};`)(...Object.values(all));
};

function rig({ location = true, saved = null, words = 'pizza', pinsFor = words } = {}) {
  const pizza = [{ place_id: 'slice' }];
  const on = { words, rows: pizza, rowsFor: words, list: true, full: true, card: 'slice', loaded: true, pins: pizza, pinsFor };
  const did = [];
  const store = saved ? { flock_user_lat: String(saved.lat), flock_user_lng: String(saved.lng) } : {};
  const scope = {
    pinsFor,
    locationEnabledRef: { current: location },
    pendingPinsCommitRef: { current: words },
    localStorage: { getItem: (k) => (k in store ? store[k] : null) },
    setVenueQuery: (v) => { on.words = v; },
    setVenueResults: (v) => { on.rows = v; },
    setVenueResultsFor: (v) => { on.rowsFor = v; },
    setShowSearchDropdown: (v) => { on.list = v; },
    setShowSearchResults: (v) => { on.full = v; },
    setActiveVenue: (v) => { on.card = v; },
    setMapVenuesLoaded: (v) => { on.loaded = v; },
    setAllVenues: (v) => { on.pins = v; },
    setPinsFor: (v) => { on.pinsFor = v; },
    cancelPendingVenueSearch: () => did.push('cancel'),
    loadVenuesAtLocation: (lat, lng) => did.push(['load', lat, lng]),
    requestUserLocation: (fresh) => did.push(['locate', fresh]),
  };
  return { on, did, scope, clear: lift('clearVenueSearch', scope) };
}

test('the X empties the search and brings back the places around the person', () => {
  const { on, did, clear } = rig({ saved: { lat: 40.6, lng: -75.4 } });
  clear();
  expect(on).toMatchObject({ words: '', rows: [], rowsFor: '', list: false, full: false, card: null });
  expect(did).toEqual(['cancel', ['load', 40.6, -75.4]]);
});

test('with no place known, or for the crosshair, it asks where the person is', () => {
  const unknown = rig();
  unknown.clear();
  expect(unknown.did).toEqual(['cancel', ['locate', false]]);
  const crosshair = rig({ saved: { lat: 40.6, lng: -75.4 } });
  crosshair.clear(true);
  expect(crosshair.did).toEqual(['cancel', ['locate', true]]);
});

test("with Location off the search's pins leave the map with it, and the map still counts as loaded", () => {
  const { on, did, clear } = rig({ location: false });
  clear();
  expect(on).toMatchObject({ words: '', pins: [], pinsFor: '', loaded: true });
  expect(did).toEqual(['cancel']);
});

test('with Location off, words never searched leave the pins alone', () => {
  const { on, clear } = rig({ location: false, pinsFor: '' });
  clear();
  expect(on).toMatchObject({ words: '', pins: [{ place_id: 'slice' }], loaded: true });
});

test('Return on the same words after the X sends the search', () => {
  const { on, scope, clear } = rig();
  clear();
  const sent = jest.fn();
  const commitSearchPins = jest.fn();
  lift('commitVenueSearch', {
    ...scope, venueQueryRef: { current: 'pizza' }, venueResultsFor: on.rowsFor, venueResults: on.rows, venueLoadError: '',
    commitSearchPins, setVenueLoadError: () => {}, runVenueSearchNow: sent,
  })();
  expect(sent).toHaveBeenCalledTimes(1);
  expect(commitSearchPins).not.toHaveBeenCalled();
});

test("the box's X and the crosshair both clear it this way", () => {
  const p = exploreProps({ venueQuery: 'pizza', venueResultsFor: 'pizza', discoverNavOpen: true });
  render(<ExploreScreen {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(p.clearVenueSearch).toHaveBeenLastCalledWith();
  fireEvent.click(screen.getByRole('button', { name: 'Recenter the map on me' }));
  expect(p.clearVenueSearch).toHaveBeenLastCalledWith(true);
});

test("the full list's X clears it this way too", () => {
  const clearVenueSearch = jest.fn();
  const none = () => null;
  render(<SearchResultsOverlay
    DialogBehavior={none} EmptyMark={none} ListSkeleton={none} SearchInputLocal={none} crowdColorFor={none} crowdInkFor={none} ownerReportShown={none}
    allVenues={[]} budgetFilteredVenues={[]} category="All" colors={{}} crowdPredictions={{}} searchResultsSort="rating"
    clearVenueSearch={clearVenueSearch} venueQuery="pizza" venueLoadError="" venueSearching={false}
  />);
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(clearVenueSearch).toHaveBeenCalledTimes(1);
});

test('the All chip clears the search with its list', () => {
  const p = exploreProps({ venueQuery: 'pizza', venueResultsFor: 'pizza', showSearchDropdown: true, categoryExpanded: true, category: 'Food' });
  render(<ExploreScreen {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(p.setCategory).toHaveBeenCalledWith('All');
  expect(p.clearVenueSearch).toHaveBeenCalledWith(true);
});
