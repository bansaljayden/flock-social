/**
 * The events drawer's search box commits upward and the Ticketmaster search goes out
 * 280ms behind that (screens/ExploreScreen.js).
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import { exploreProps } from './helpers/screenProps.cjs';

// The box itself is App.js's; this one hands its commit to the test.
const commits = {};
const SearchInputLocal = (props) => {
  commits[props['aria-label']] = props.onCommit;
  return <input aria-label={props['aria-label']} readOnly value="" />;
};

const HERE = { lat: 39.95, lng: -75.16 };
const screenProps = (over) => exploreProps({
  SearchInputLocal,
  featuredEvents: [],
  showEventsView: true,
  userLocation: HERE,
  ...over,
});

const searchedFor = (fetch, word) => fetch.mock.calls.some(([, q]) => q === word);

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('the X cancels a search still waiting to go out', () => {
  const props = screenProps();
  const { rerender } = render(<ExploreScreen {...props} />);
  act(() => { commits['Search events']('jazz'); });
  // App.js now holds the word, so the X is drawn.
  rerender(<ExploreScreen {...props} eventsSearchQuery="jazz" />);
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(props.fetchFeaturedEvents).toHaveBeenLastCalledWith(`${HERE.lat},${HERE.lng}`);
  act(() => { jest.advanceTimersByTime(1000); });
  expect(searchedFor(props.fetchFeaturedEvents, 'jazz')).toBe(false);
});

test('a box emptied by hand cancels it too', () => {
  const props = screenProps();
  render(<ExploreScreen {...props} />);
  act(() => { commits['Search events']('jazz'); });
  act(() => { commits['Search events'](''); });
  act(() => { jest.advanceTimersByTime(1000); });
  expect(searchedFor(props.fetchFeaturedEvents, 'jazz')).toBe(false);
  expect(props.fetchFeaturedEvents).toHaveBeenLastCalledWith(`${HERE.lat},${HERE.lng}`);
});

test("opening the drawer asks for what is nearby even while an earlier search is still out", () => {
  const props = screenProps({ showEventsView: false, discoverNavOpen: true, featuredEvents: null, featuredEventsLoading: true });
  render(<ExploreScreen {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Events' }));
  expect(props.fetchFeaturedEvents).toHaveBeenCalledTimes(1);
  expect(props.fetchFeaturedEvents).toHaveBeenLastCalledWith(`${HERE.lat},${HERE.lng}`);
});

test('a search left alone still goes out after the pause', () => {
  const props = screenProps();
  render(<ExploreScreen {...props} />);
  act(() => { commits['Search events']('jazz'); });
  act(() => { jest.advanceTimersByTime(280); });
  expect(props.fetchFeaturedEvents).toHaveBeenLastCalledWith(`${HERE.lat},${HERE.lng}`, 'jazz');
});
