/**
 * Return also searches at once instead of waiting out the typing pause, and the frame
 * comes with that search's pins (App.js commitSearchPins).
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import { framePoints, clusterPoints, COMMITTED_FIT_RADIUS_KM } from '../lib/fitResults';
import { exploreProps } from './helpers/screenProps.cjs';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const MAP_SRC = read('components', 'map', 'MapLibreMapView.js');
const APP_SRC = read('App.js');

const ME = [-75.3705, 40.6259];
const COPPER = [-75.3702, 40.6262]; // next door
const TORRE = [-75.4072, 40.5512]; // 9 km
const CHIMNEY = [-75.1299, 40.3101]; // ~40 km
const HIGH_TOR = [-73.9898, 41.1476]; // ~130 km

describe('which results a committed search frames', () => {
  test('the ones within 25 km of the person', () => {
    expect(COMMITTED_FIT_RADIUS_KM).toBe(25);
    expect(framePoints([CHIMNEY, TORRE, HIGH_TOR, COPPER], { center: ME })).toEqual([TORRE, COPPER]);
  });
  test('with none that close, the cluster the map always used', () => {
    expect(framePoints([CHIMNEY, HIGH_TOR], { center: ME })).toEqual(clusterPoints([CHIMNEY, HIGH_TOR]));
  });
  test('with no location, the cluster', () => {
    expect(framePoints([COPPER, TORRE, HIGH_TOR])).toEqual(clusterPoints([COPPER, TORRE, HIGH_TOR]));
    // The cluster drops the far outlier from three.
    expect(clusterPoints([COPPER, TORRE, HIGH_TOR])).toEqual([COPPER, TORRE]);
  });
  test('nothing to frame, nothing framed', () => {
    expect(framePoints([], { center: ME })).toEqual([]);
  });
});

const screenProps = (over) => exploreProps({
  MapLibreMapView: (p) => <div data-testid="map" data-fit={p.fitRequest ? String(p.fitRequest.seq) : ''} />,
  showSearchDropdown: true,
  mapFitRequest: null,
  ...over,
});
const box = () => screen.getByRole('textbox', { name: 'Search venues' });
const ROW = { place_id: 'p1', name: 'Copper Finch Cantina', formatted_address: '214 Main St' };

describe('what commits a search', () => {
  test('Return in the box searches now and asks for the frame, and the keyboard is told it is a search box', () => {
    const commitVenueSearch = jest.fn();
    render(<ExploreScreen {...screenProps({ venueQuery: 'copper', commitVenueSearch })} />);
    expect(box().getAttribute('enterkeyhint')).toBe('search');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(commitVenueSearch).toHaveBeenCalledTimes(1);
  });

  test('Return with one letter does nothing', () => {
    const commitVenueSearch = jest.fn();
    render(<ExploreScreen {...screenProps({ venueQuery: 'c', commitVenueSearch })} />);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(commitVenueSearch).not.toHaveBeenCalled();
  });

  test('See all commits the answer on screen, and the count chip frames the pins already there', () => {
    const requestMapFit = jest.fn();
    const commitVenueResults = jest.fn();
    const { unmount } = render(<ExploreScreen {...screenProps({ venueQuery: 'copper', venueResults: [ROW], venueResultsFor: 'copper', requestMapFit, commitVenueResults })} />);
    fireEvent.click(screen.getByRole('button', { name: /See 1 result/ }));
    // commitVenueResults makes the rows the pins and asks for the frame with
    // them (App.js commitSearchPins).
    expect(commitVenueResults).toHaveBeenCalledTimes(1);
    unmount();
    render(<ExploreScreen {...screenProps({ showSearchDropdown: false, budgetFilteredVenues: [ROW], allVenues: [ROW], requestMapFit, commitVenueResults })} />);
    fireEvent.click(screen.getByRole('button', { name: '1 result' }));
    expect(requestMapFit).toHaveBeenCalledTimes(1);
    expect(commitVenueResults).toHaveBeenCalledTimes(1);
  });

  test('the map is handed the request', () => {
    render(<ExploreScreen {...screenProps({ mapFitRequest: { seq: 7, center: null, radiusKm: 25 } })} />);
    expect(screen.getByTestId('map').getAttribute('data-fit')).toBe('7');
  });
});

describe('the wiring', () => {
  test('App asks for the frame in the same render as the pins it frames', () => {
    const pins = APP_SRC.slice(APP_SRC.indexOf('const commitSearchPins = useCallback('), APP_SRC.indexOf('const doVenueSearch = useCallback('));
    expect(pins).toMatch(/setAllVenues\(venues\.length > 0 \? venuesToMapPins\(venues\) : \[\]\);\s*setActiveVenue\(null\);\s*requestMapFit\(focus\);/);
    const commit = APP_SRC.slice(APP_SRC.indexOf('const commitVenueSearch = useCallback('), APP_SRC.indexOf('const commitVenueResults = useCallback('));
    expect(commit).toMatch(/pendingPinsCommitRef\.current = q;\s*setVenueLoadError\(''\);\s*runVenueSearchNow\(\);/);
    expect(APP_SRC).not.toMatch(/mapFitRequestReady|waitFor: waitFor/);
  });

  test('the map frames a request once, after its marker effect, with the 25 km rule', () => {
    expect(MAP_SRC).toMatch(/fitRequest = null \}\) => \{/);
    const effect = MAP_SRC.slice(MAP_SRC.indexOf('const lastFitSeqRef = useRef(null);'), MAP_SRC.indexOf('}, [fitRequest, venues, mapReady]);'));
    expect(effect).toMatch(/fitRequest\.seq === lastFitSeqRef\.current\) return;/);
    expect(effect).toMatch(/framePoints\(points, \{ center: at, radiusKm: fitRequest\.radiusKm \|\| COMMITTED_FIT_RADIUS_KM \}\)/);
    expect(MAP_SRC.indexOf('const lastFitSeqRef')).toBeGreaterThan(MAP_SRC.indexOf('const core = clusterPoints(points);'));
  });
});
