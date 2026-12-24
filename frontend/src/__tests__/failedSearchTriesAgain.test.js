/** A failed search can be asked again wherever it is shown, and it is that search, not "near me". */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import SearchResultsOverlay from '../components/SearchResultsOverlay';
import NewDmModal from '../components/NewDmModal';
import { searchRetryHelps } from '../lib/searchRetry';
import { exploreProps } from './helpers/screenProps.cjs';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const DOWN = 'Search is not responding. Try again in a moment.';
const none = () => null;

const paramsOf = (src, head) => src.slice(src.indexOf(head), src.indexOf('}) {', src.indexOf(head)))
  .split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z_]\w*(\s*=.*)?,$/.test(l)).map((l) => l.replace(/\s*=.*$/, '').replace(/,$/, ''));
const mocked = (names, over) => Object.assign(Object.fromEntries(names.map((n) => [n, jest.fn()])), over);

const explore = (over) => exploreProps({
  showSearchDropdown: true, mapFitRequest: null, pinsFor: '', venueLoadError: DOWN, venueQuery: 'torre', venueResultsFor: 'torre', ...over,
});
const tryAgain = () => screen.queryAllByRole('button', { name: 'Try again' });

describe('Discover', () => {
  test('the list under the box says it once, with one button that asks for the same words', () => {
    const p = explore();
    render(<ExploreScreen {...p} />);
    expect(screen.getAllByText(DOWN)).toHaveLength(1);
    expect(tryAgain()).toHaveLength(1);
    fireEvent.click(tryAgain()[0]);
    expect(p.commitVenueSearch).toHaveBeenCalledTimes(1);
    expect(p.requestUserLocation).not.toHaveBeenCalled();
  });

  test('with the list put away, the banner over the map asks for the same words too', () => {
    const p = explore({ showSearchDropdown: false });
    render(<ExploreScreen {...p} />);
    fireEvent.click(tryAgain()[0]);
    expect(p.commitVenueSearch).toHaveBeenCalledTimes(1);
    expect(p.requestUserLocation).not.toHaveBeenCalled();
  });

  test('places near you that did not load are asked for near you', () => {
    const p = explore({ showSearchDropdown: false, venueQuery: '', venueResultsFor: '' });
    render(<ExploreScreen {...p} />);
    fireEvent.click(tryAgain()[0]);
    expect(p.requestUserLocation).toHaveBeenCalledWith(true);
    expect(p.commitVenueSearch).not.toHaveBeenCalled();
  });

  test.each([
    'That was a lot of searches. Try again in 12 minutes.',
    'Venue search is turned off right now.',
  ])('%s: no button that could only be refused again, in the list or over the map', (venueLoadError) => {
    const { rerender } = render(<ExploreScreen {...explore({ venueLoadError })} />);
    expect(screen.getAllByText(venueLoadError)).toHaveLength(1);
    expect(tryAgain()).toHaveLength(0);
    rerender(<ExploreScreen {...explore({ venueLoadError, showSearchDropdown: false })} />);
    expect(screen.getAllByText(venueLoadError)).toHaveLength(1);
    expect(tryAgain()).toHaveLength(0);
  });

  test('looking for friends: the same name is searched again', () => {
    const p = explore({ showConnectPanel: true, connectSearch: 'sam', connectSearchError: DOWN, showSearchDropdown: false, venueLoadError: '', venueQuery: '', venueResultsFor: '' });
    render(<ExploreScreen {...p} />);
    fireEvent.click(tryAgain()[0]);
    expect(p.handleConnectSearch).toHaveBeenCalledWith('sam');
  });
});

test('New Message: the same name is searched again', () => {
  const p = mocked(paramsOf(read('components', 'NewDmModal.js'), 'const NewDmModal = ({'), {
    DialogBehavior: none, SearchInputLocal: none, colors: {}, dmModalResults: [], dmModalSearching: false, dmSearchError: DOWN, dmSearchText: 'sam',
    showNewDmModal: true, suggestedUsers: [],
  });
  render(<NewDmModal {...p} />);
  fireEvent.click(tryAgain()[0]);
  expect(p.handleDmSearch).toHaveBeenCalledWith('sam');
});

test('the full results list offers it too, and an empty answer does not', () => {
  const names = paramsOf(read('components', 'SearchResultsOverlay.js'), 'export default function SearchResultsOverlay({');
  const p = mocked(names, {
    DialogBehavior: none, EmptyMark: none, ListSkeleton: none, SearchInputLocal: none, allVenues: [], budgetFilteredVenues: [], category: 'All', colors: {},
    crowdPredictions: {}, searchResultsInputRef: { current: null }, searchResultsSort: 'recommended', tableParty: 2, userLocation: null,
    venueLoadError: DOWN, venueQuery: 'torre', venueSearching: false,
  });
  const { rerender } = render(<SearchResultsOverlay {...p} />);
  expect(screen.getByText('Search is not answering')).toBeTruthy();
  fireEvent.click(tryAgain()[0]);
  expect(p.commitVenueSearch).toHaveBeenCalledTimes(1);
  rerender(<SearchResultsOverlay {...p} venueLoadError="" />);
  expect(screen.getByText('No venues found')).toBeTruthy();
  expect(tryAgain()).toHaveLength(0);
});

test('which failures a second tap can change', () => {
  expect(searchRetryHelps(DOWN)).toBe(true);
  expect(searchRetryHelps('')).toBe(false);
  expect(searchRetryHelps('Try again in 40 seconds.')).toBe(false);
  expect(searchRetryHelps('Venue search is turned off right now.')).toBe(false);
});
