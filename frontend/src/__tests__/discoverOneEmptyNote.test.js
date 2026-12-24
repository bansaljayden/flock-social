/** An empty area and a search that found nothing: the screen says one thing at a time. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import { exploreProps } from './helpers/screenProps.cjs';

test('an empty area is said while nothing is typed', () => {
  render(<ExploreScreen {...exploreProps()} />);
  expect(screen.getByText(/No venues on Flock's map right here yet/)).toBeTruthy();
});

test('once a search is typed, its own note is the only one', () => {
  render(<ExploreScreen {...exploreProps({ venueQuery: 'tacos', venueResults: [], venueResultsFor: 'tacos', showSearchDropdown: true })} />);
  expect(screen.getByText(/No venues found\. Try a different search\./)).toBeTruthy();
  expect(screen.queryByText(/No venues on Flock's map right here yet/)).toBeNull();
});
