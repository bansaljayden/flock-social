/**
 * Each tile is a Places photo from the owner's Google listing, drawn with its
 * photographer's credit (components/ui/GoogleCredit.js).
 */
import React from 'react';
import { render, screen, fireEvent, within, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps, dashboardParams } from './helpers/tools.cjs';

function dashboard(overrides = {}) {
  const props = dashboardProps(overrides);
  return { ...render(<VenueDashboard {...props} />), props };
}
const settle = () => act(async () => {});

const PHOTO_A = 'https://api.test/api/venues/photo?ref=A&maxwidth=600';
const PHOTO_B = 'https://api.test/api/venues/photo?ref=B&maxwidth=600';
const CREDIT_A = { name: 'Dana Reyes', uri: 'https://maps.google.com/maps/contrib/111', maps_uri: 'https://www.google.com/maps/place//data=A' };

test('the harness hands the dashboard every prop it destructures', () => {
  expect(dashboardParams().length).toBeGreaterThan(50);
  expect(dashboardParams().filter((name) => !(name in dashboard().props))).toEqual([]);
});

test('each tile is all button, and its credit sits under it in a row as tall as the link\'s target', async () => {
  const { props } = dashboard({ venueLogoPicker: { photos: [PHOTO_A, PHOTO_B], credits: [CREDIT_A, null] } });
  await settle();
  const tileA = screen.getByRole('button', { name: 'Use listing photo 1 as your logo' });
  const tileB = screen.getByRole('button', { name: 'Use listing photo 2 as your logo' });
  expect(tileA.querySelector('img').getAttribute('src')).toBe(PHOTO_A);

  // One credit, for the one photo that has one, and nothing laid over a tile:
  // the credit's row is the next thing after the tile, outside its button.
  const credits = screen.getAllByTestId('photo-credit');
  expect(credits).toHaveLength(1);
  expect(credits[0].textContent).toMatch(/Dana Reyes/);
  expect(tileA.contains(credits[0])).toBe(false);
  expect(credits[0].style.position).toBe('');
  const row = credits[0].parentElement;
  expect(row.previousElementSibling).toBe(tileA);
  expect(row.style.height).toBe('44px');
  expect(row.style.alignItems).toBe('center');
  // The maps link keeps its 44px target, which that row holds.
  expect(within(credits[0]).getByRole('link', { name: 'See this photo on Google Maps' }).className).toBe('hit44');

  // A photo with no usable credit gets no row.
  expect(tileB.nextElementSibling).toBeNull();

  fireEvent.click(tileA);
  expect(props.handleVenueLogoPick).toHaveBeenCalledWith(PHOTO_A);
  fireEvent.click(tileB);
  expect(props.handleVenueLogoPick).toHaveBeenLastCalledWith(PHOTO_B);
});
