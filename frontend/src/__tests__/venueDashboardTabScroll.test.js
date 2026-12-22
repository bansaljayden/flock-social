/** Every dashboard tab is drawn in one scroll box, so each one opens at its top. */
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
  createVenuePromotion: jest.fn(),
  updateVenuePromotion: jest.fn(),
  createVenueEvent: jest.fn(),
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
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';

// The props the dashboard takes, stubbed from its own parameter list
// (venueDashboardPendingAndSkeletons.test.js builds them the same way).
const DASH = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');
const PARAMS = (() => {
  const s = DASH.indexOf('export default function VenueDashboard({');
  const block = DASH.slice(s, DASH.indexOf('}) {', s));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const STUB_COMPONENTS = new Set(['DialogBehavior', 'EventModal', 'MapLibreMapView', 'ModerationHiddenNotice', 'PromoModal', 'SearchInputLocal']);
const FUNCTIONS = /^(set|handle|load|open|render|retry|cancel|switch|calc|get|crowd|is|member)[A-Za-z]/;

const BASE = {
  colors: new Proxy({}, { get: () => '#2d5a87' }),
  HOUR_BAR_WELL_PX: 50,
  venueTab: 'promotions',
  venueTier: 'pro',
  venueTierKnown: true,
  venueBillingOn: true,
  venueProfile: { business_name: 'Hoppers', verification_status: 'verified', google_place_id: 'place_1' },
  venueInfo: { name: 'Hoppers', address: '', phone: '' },
  venueOnboardingData: {},
  venueListErrors: {},
  venueListLoaded: { promotions: true, events: true, incomingFlocks: true },
  venueReviewsData: { reviews: [], stats: null, loaded: true },
  realIncomingFlocks: [],
  promotions: [],
  venueEventsList: [],
  operatingHours: [],
  dealDescription: '',
  dealTimeSlot: 'Happy Hour',
  dealCustomTime: '',
  ownerSensorHistory: [],
  showUpgradeModal: false,
  venuePlanPriceLabel: () => null,
  venueProfileToIntake: jest.fn(),
  ownerTablesSeen: false,
};

function dashboard(overrides = {}) {
  const props = {};
  for (const name of PARAMS) {
    if (STUB_COMPONENTS.has(name)) props[name] = () => null;
    else if (FUNCTIONS.test(name)) props[name] = jest.fn();
    else props[name] = undefined;
  }
  const all = { ...props, showToast: jest.fn(), onLogout: jest.fn(), ...BASE, ...overrides };
  return { ...render(<VenueDashboard {...all} />), props: all };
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
