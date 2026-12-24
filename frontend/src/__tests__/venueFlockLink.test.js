/** A claimed venue's own /plan/ link on its dashboard: the link, Copy, and its QR code. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import VenueDashboard from '../screens/VenueDashboard';

const mockQrDrawn = [];
jest.mock('qrcode.react', () => ({
  QRCodeSVG: (props) => {
    mockQrDrawn.push(props);
    return require('react').createElement('svg', { 'data-testid': 'qr', 'aria-label': props.title });
  },
}));
const mockSaved = jest.fn();
jest.mock('../lib/qrImage', () => ({ ...jest.requireActual('../lib/qrImage'), qrCardFile: async () => ({}), saveQrFile: (...a) => mockSaved(...a) }));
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

const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';
const LINK = `https://flockcorp.com/plan/${PLACE}`;
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('screens', 'VenueDashboard.js');
const PARAMS = (() => {
  const s = DASH.indexOf('export default function VenueDashboard({');
  const block = DASH.slice(s, DASH.indexOf('}) {', s));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const STUBS = new Set(['DialogBehavior', 'EventModal', 'MapLibreMapView', 'ModerationHiddenNotice', 'PromoModal', 'SearchInputLocal']);
const FUNCTIONS = /^(set|handle|load|open|render|retry|cancel|switch|calc|get|crowd|is|member)[A-Za-z]/;

function dashboard(overrides) {
  const props = {};
  for (const name of PARAMS) props[name] = STUBS.has(name) ? () => null : FUNCTIONS.test(name) ? jest.fn() : undefined;
  const all = {
    ...props,
    showToast: jest.fn(), onLogout: jest.fn(),
    colors: new Proxy({}, { get: () => '#2d5a87' }),
    HOUR_BAR_WELL_PX: 50,
    venueTab: 'promotions', venueTier: 'free', venueTierKnown: true, venueBillingOn: true,
    venueProfile: { business_name: 'Hoppers', verification_status: 'verified', google_place_id: PLACE },
    venueProfileFailed: false,
    venueInfo: { name: 'Hoppers', address: '', phone: '' }, venueOnboardingData: {},
    venueListErrors: {}, venueListLoaded: { promotions: true },
    venueReviewsData: { reviews: [], stats: null, loaded: false },
    realIncomingFlocks: [], promotions: [], venueEventsList: [], operatingHours: [], ownerSensorHistory: [],
    dealDescription: '', dealTimeSlot: 'All Day', dealCustomTime: '', ownerTablesSeen: false,
    showUpgradeModal: false, venuePlanPriceLabel: () => null, venueProfileToIntake: jest.fn(),
    ...overrides,
  };
  return { ...render(<VenueDashboard {...all} />), props: all };
}
const settle = () => act(async () => {});

beforeEach(() => { mockQrDrawn.length = 0; });
afterEach(() => { delete window.navigator.clipboard; });

describe("a claimed venue's plan-a-visit link", () => {
  test('Promotions shows the link, a Copy button and its QR code', async () => {
    dashboard();
    await settle();
    expect(screen.getByRole('heading', { name: 'Your plan-a-visit link' })).toBeTruthy();
    expect(screen.getByTestId('flock-link').textContent).toBe(LINK);
    expect(screen.getByRole('button', { name: 'Copy your plan-a-visit link' }).textContent.trim()).toBe('Copy');
    expect(screen.getByTestId('qr').getAttribute('aria-label')).toBe('QR code for your plan-a-visit link');
    // The friend code's drawing, with the link in it.
    expect(mockQrDrawn[mockQrDrawn.length - 1]).toMatchObject({
      value: LINK, size: 208, level: 'M', marginSize: 4, bgColor: '#ffffff', fgColor: '#1e293b',
    });
  });

  test('Copy puts the link on the clipboard and says so', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { props } = dashboard();
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy your plan-a-visit link' })); });
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(props.showToast).toHaveBeenCalledWith('Link copied');
  });

  test('a clipboard that refuses is said, not swallowed', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { props } = dashboard();
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy your plan-a-visit link' })); });
    expect(props.showToast).toHaveBeenCalledWith("Couldn't copy. The link is selected, so you can copy it yourself.", 'error');
    // The link itself is left selected, so the system's Copy still works.
    expect(String(window.getSelection())).toBe(LINK);
  });

  test('the QR code has a Save button under it', async () => {
    dashboard();
    await settle();
    expect(screen.getByRole('button', { name: 'Save QR code to print' })).toBeTruthy();
  });

  test('a saved card says where it went, and a shared one does not', async () => {
    for (const [how, said] of [['saved', [['Saved to your downloads']]], ['shared', []]]) {
      mockSaved.mockResolvedValueOnce(how);
      const { unmount, props } = dashboard();
      await settle();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save QR code to print' })); });
      expect(props.showToast.mock.calls).toEqual(said);
      unmount();
    }
  });

  test('says the page has no name yet only while that is so', async () => {
    const LINE = 'The page shows your name once your venue is verified.';
    const waiting = { venueProfile: { business_name: 'Hoppers', verification_status: 'pending', google_place_id: PLACE } };
    const real = global.fetch;
    for (const [over, ok, shown] of [[waiting, false, true], [waiting, true, false], [undefined, false, false]]) {
      global.fetch = jest.fn(async () => ({ ok, json: async () => ({ name: 'Hoppers', events: [] }) }));
      const { unmount } = dashboard(over);
      await settle();
      await settle();
      expect(screen.queryByText(LINE) !== null).toBe(shown);
      expect(global.fetch).toHaveBeenCalledTimes(over ? 1 : 0);
      unmount();
    }
    global.fetch = real;
  });

  test('the place id from onboarding stands in while the profile has none', async () => {
    dashboard({ venueProfile: { business_name: 'Hoppers', verification_status: 'pending' }, ownerVenuePlaceId: PLACE });
    await settle();
    expect(screen.getByTestId('flock-link').textContent).toBe(LINK);
  });

  test('no place id, or one that is not a place id: no link at all', async () => {
    for (const over of [
      { venueProfile: { business_name: 'Hoppers', verification_status: 'verified' } },
      { venueProfile: { business_name: 'Hoppers', verification_status: 'verified', google_place_id: 'not a place' } },
    ]) {
      const { unmount } = dashboard(over);
      await settle();
      expect(screen.getByRole('button', { name: /Create promotion/ })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Your plan-a-visit link' })).toBeNull();
      expect(screen.queryByTestId('qr')).toBeNull();
      unmount();
    }
  });

  test('it lives on Promotions, not on the other tabs', async () => {
    for (const venueTab of ['settings', 'events', 'reviews']) {
      const { unmount } = dashboard({ venueTab });
      await settle();
      expect([venueTab, screen.queryByRole('heading', { name: 'Your plan-a-visit link' })]).toEqual([venueTab, null]);
      unmount();
    }
  });
});

describe('a claim that is waiting', () => {
  const waiting = (at) => ({ business_name: 'Hoppers', verification_status: 'pending', google_place_id: PLACE, verification_requested_at: at });

  test('its card says the day it was asked for, and that an email follows', async () => {
    dashboard({ venueTab: 'settings', venueProfile: waiting('2026-12-23T17:00:00.000Z') });
    await settle();
    expect(screen.getByText('Requested Dec 23')).toBeTruthy();
    expect(screen.getByText(/We confirm ownership by hand and email you either way\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request verification' })).toBeNull();
  });

  test('with no day on file it says Requested', async () => {
    dashboard({ venueTab: 'settings', venueProfile: waiting(null) });
    await settle();
    expect(screen.getByText('Requested')).toBeTruthy();
  });
});
