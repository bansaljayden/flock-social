/** Every dashboard tab is drawn in one scroll box, so each one opens at its top. */
import React from 'react';
import { render, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps } from './helpers/tools.cjs';

// The props the dashboard takes, stubbed from its own parameter list
// (venueDashboardPendingAndSkeletons.test.js builds them the same way).

function dashboard(overrides = {}) {
  const props = dashboardProps(overrides);
  return { ...render(<VenueDashboard {...props} />), props };
}
const settle = () => act(async () => {});
const scrollBox = (container) => container.querySelector('[data-kb-scroll]');

test('a tab opened from far down another one starts at its top', async () => {
  const { container, rerender, props } = dashboard({ venueTab: 'promotions' });
  await settle();
  const box = scrollBox(container);
  box.scrollTop = 300;

  rerender(<VenueDashboard {...props} venueTab="events" />);
  await settle();
  // The same box draws the next tab, so nothing but the reset moves it.
  expect(scrollBox(container)).toBe(box);
  expect(container.textContent).toContain('Flocks with you in their vote');
  expect(box.scrollTop).toBe(0);
});

test('going back to the first tab starts at its top too', async () => {
  const { container, rerender, props } = dashboard({ venueTab: 'events' });
  await settle();
  const box = scrollBox(container);
  box.scrollTop = 120;
  rerender(<VenueDashboard {...props} venueTab="promotions" />);
  await settle();
  expect(box.scrollTop).toBe(0);
});

test('the open tab drawn again keeps its place', async () => {
  const { container, rerender, props } = dashboard({ venueTab: 'events' });
  await settle();
  const box = scrollBox(container);
  box.scrollTop = 300;

  rerender(<VenueDashboard {...props} realIncomingFlocks={[{ id: 7, title: 'Friday crew', status: 'voting' }]} />);
  await settle();
  expect(container.textContent).toContain('Friday crew');
  expect(scrollBox(container)).toBe(box);
  expect(box.scrollTop).toBe(300);
});
