/** Roost's two boxes on the dashboard: one of each on screen, through redraws and through the
 *  venue becoming verified. */
import React from 'react';
import { render, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
const mockMounts = { cards: 0, questions: 0 };
jest.mock('../components/VenueInsightCards', () => {
  const R = require('react');
  const Cards = () => {
    R.useEffect(() => { mockMounts.cards += 1; }, []);
    return R.createElement('div', { 'data-testid': 'roost-cards' });
  };
  return { __esModule: true, default: Cards, clearAdvisorCards: () => {} };
});
jest.mock('../components/VenueAdvisorChat', () => {
  const R = require('react');
  const Questions = () => {
    R.useEffect(() => { mockMounts.questions += 1; }, []);
    return R.createElement('div', { 'data-testid': 'roost-questions' });
  };
  return { __esModule: true, default: Questions };
});

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardStubs } from './helpers/tools.cjs';

const dashboard = (verificationStatus) => {
  return (
    <VenueDashboard
      {...dashboardStubs()}
      colors={new Proxy({}, { get: () => '#2d5a87' })}
      HOUR_BAR_WELL_PX={50}
      WEEK_BAR_WELL_PX={55}
      WEEK_BAR_WEIGHT_MIN={0.55}
      venueTab="analytics"
      venueTier="pro"
      venueTierKnown
      venueBillingOn
      venueProfile={{ business_name: 'Corner Cup', verification_status: verificationStatus, google_place_id: 'place_1' }}
      venueInfo={{ name: 'Corner Cup', address: '', phone: '' }}
      venueOnboardingData={{}}
      venueListErrors={{}}
      venueListLoaded={{ promotions: true, events: true, incomingFlocks: true }}
      venueReviewsData={{ reviews: [], stats: null, loaded: true }}
      realIncomingFlocks={[]}
      promotions={[]}
      venueEventsList={[]}
      operatingHours={[]}
      dealDescription=""
      dealTimeSlot="Happy Hour"
      dealCustomTime=""
      ownerSensorHistory={[]}
      showUpgradeModal={false}
      venuePlanPriceLabel={() => null}
      venueProfileToIntake={jest.fn()}
      ownerTablesSeen={false}
    />
  );
};
const settle = () => act(async () => {});

test('one of each, however often the tab is redrawn and when the venue becomes verified', async () => {
  const view = render(dashboard('unverified'));
  await settle();
  const onScreen = () => ['roost-cards', 'roost-questions'].map((id) => view.container.querySelectorAll(`[data-testid="${id}"]`).length);
  expect(onScreen()).toEqual([1, 1]);
  for (let i = 0; i < 3; i += 1) {
    view.rerender(dashboard('unverified'));
    await settle();
  }
  expect(onScreen()).toEqual([1, 1]);
  expect(mockMounts).toEqual({ cards: 1, questions: 1 });

  // Verified on the spot: each box mounts once more, to read again, and the old one is gone.
  for (let i = 0; i < 3; i += 1) {
    view.rerender(dashboard('verified'));
    await settle();
  }
  expect(onScreen()).toEqual([1, 1]);
  expect(mockMounts).toEqual({ cards: 2, questions: 2 });
});
