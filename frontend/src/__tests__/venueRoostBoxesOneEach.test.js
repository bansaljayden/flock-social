/** Roost's two boxes on the dashboard: one of each on screen, through redraws and through the
 *  venue becoming verified. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, act } from '@testing-library/react';

jest.mock('../services/api', () => ({
  getVenueBillingStatus: jest.fn(() => Promise.resolve(null)),
  startVenueCheckout: jest.fn(),
  openVenuePortal: jest.fn(),
  deleteVenuePromotion: jest.fn(),
  deleteVenueEvent: jest.fn(),
  replyToReview: jest.fn(),
  updateVenueProfile: jest.fn(),
  updateSensorTableSettings: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../components/ui/BirdieBird', () => {
  const R = require('react');
  const Stub = () => null;
  const BirdNote = ({ body, action }) => R.createElement('div', null, body, action || null);
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote, WARM_BIRD: {}, BIRDIE: {} };
});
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

const DASH = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');
const PARAMS = (() => {
  const s = DASH.indexOf('export default function VenueDashboard({');
  const block = DASH.slice(s, DASH.indexOf('}) {', s));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const STUB_COMPONENTS = new Set(['DialogBehavior', 'EventModal', 'MapLibreMapView', 'ModerationHiddenNotice', 'PromoModal', 'SearchInputLocal']);
const FUNCTIONS = /^(set|handle|load|open|render|retry|cancel|switch|calc|get|crowd|is|member)[A-Za-z]/;

const dashboard = (verificationStatus) => {
  const props = {};
  for (const name of PARAMS) {
    if (STUB_COMPONENTS.has(name)) props[name] = () => null;
    else if (FUNCTIONS.test(name)) props[name] = jest.fn();
    else props[name] = undefined;
  }
  return (
    <VenueDashboard
      {...props}
      showToast={jest.fn()}
      onLogout={jest.fn()}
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
