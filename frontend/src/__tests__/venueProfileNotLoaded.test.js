/** A dashboard whose venue profile did not load says so and asks again. It draws no guess about the
 *  venue, and opens no editor: one opened blank saved the blanks over what the server held. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardStubs } from './helpers/tools.cjs';

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const NOT_LOADED = { promotions: true, events: true, reviews: true, incomingFlocks: true, incomingFlocksLocked: false };
const PROFILE = { business_name: 'Hoppers', verification_status: 'verified', google_place_id: 'place_1' };

function dashboard(overrides) {
  const all = {
    ...dashboardStubs(),
    colors: new Proxy({}, { get: () => '#2d5a87' }),
    HOUR_BAR_WELL_PX: 50,
    venueTab: 'settings', venueTier: 'free', venueTierKnown: false, venueBillingOn: true,
    venueProfile: null, venueProfileFailed: true,
    venueInfo: { name: '', address: '', phone: '' }, venueOnboardingData: {},
    venueListErrors: NOT_LOADED, venueListLoaded: {},
    venueReviewsData: { reviews: [], stats: null, loaded: false },
    realIncomingFlocks: [], promotions: [], venueEventsList: [], operatingHours: [], ownerSensorHistory: [],
    dealDescription: '', dealTimeSlot: 'All Day', dealCustomTime: '', ownerTablesSeen: false,
    showUpgradeModal: false, venuePlanPriceLabel: () => null, venueProfileToIntake: jest.fn(),
    ...overrides,
  };
  return { ...render(<VenueDashboard {...all} />), props: all };
}
const settle = () => act(async () => {});
const EDITORS = /^(Edit|Edit Hours)$/;

describe('the profile did not load', () => {
  test.each(['analytics', 'map', 'settings'])('%s says so, and one tap asks again', async (venueTab) => {
    const { container, props } = dashboard({ venueTab });
    await settle();
    expect(container.textContent).toContain("We couldn't load your venue's details. Nothing has been deleted.");
    // Not a loading shape that nothing will ever fill.
    expect(container.querySelector('.skeleton')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.retryVenueProfile).toHaveBeenCalledTimes(1);
  });

  test('Settings opens no editor, and says nothing about the venue or its plan', async () => {
    const { container } = dashboard();
    await settle();
    expect(screen.queryAllByRole('button', { name: EDITORS })).toEqual([]);
    expect(container.textContent).not.toMatch(/Not verified yet|Request verification|No hours set|Free Plan|Upgrade/);
    // What needs no profile is still here.
    expect(container.textContent).toContain('Ask us to deactivate this listing');
  });

  test.each([
    ['promotions', "We couldn't load your promotions.", 'loadVenuePromotions'],
    ['reviews', "We couldn't load your reviews.", 'loadVenueReviews'],
  ])('%s asks for the profile and the list together, and claims nothing about verification', async (venueTab, said, load) => {
    const { container, props } = dashboard({ venueTab });
    await settle();
    expect(container.textContent).toContain(said);
    expect(container.textContent).not.toMatch(/once your venue is verified|Request verification/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.retryVenueProfile).toHaveBeenCalledTimes(1);
    expect(props[load]).not.toHaveBeenCalled();
  });
});

test('while the first read is out, Settings draws shapes and opens no editor', async () => {
  const { container } = dashboard({ venueProfileFailed: false, venueListErrors: {} });
  await settle();
  expect(container.querySelector('.skeleton')).not.toBeNull();
  expect(screen.queryAllByRole('button', { name: EDITORS })).toEqual([]);
  expect(container.textContent).not.toMatch(/Not verified yet|Free Plan|couldn't load/);
});

test('with the profile here, Settings is whole and a failed list asks only for itself', async () => {
  const here = { venueProfile: PROFILE, venueProfileFailed: false, venueTier: 'pro', venueTierKnown: true };
  const { container, unmount } = dashboard(here);
  await settle();
  expect(screen.getAllByRole('button', { name: EDITORS })).toHaveLength(3);
  expect(container.textContent).toMatch(/Verified[\s\S]*Roost Plan/);
  unmount();
  const list = dashboard({ ...here, venueTab: 'promotions' });
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(list.props.loadVenuePromotions).toHaveBeenCalledTimes(1);
  expect(list.props.retryVenueProfile).not.toHaveBeenCalled();
});

test('a profile that came without its plan: Analytics offers the retry, and Settings keeps its editors but names no plan', async () => {
  const noPlan = { venueProfile: PROFILE };
  const { container, unmount } = dashboard({ ...noPlan, venueTab: 'analytics' });
  await settle();
  expect(container.textContent).toContain("We couldn't load your plan.");
  expect(container.querySelector('.skeleton')).toBeNull();
  unmount();
  const settings = dashboard(noPlan);
  await settle();
  expect(screen.getAllByRole('button', { name: EDITORS })).toHaveLength(3);
  expect(settings.container.textContent).not.toMatch(/Free Plan|Upgrade/);
});

/* The read itself, lifted from App.js and run against a server that answers as told. */
function opened(answer, { role = 'venue_owner', stillOpen = true, editing = {}, hasEvents = false } = {}) {
  const at = APP.indexOf('  // Load venue profile + all dashboard data when entering');
  const end = APP.indexOf('  }, [currentScreen, venueDashProfileLoaded, venueProfileAsk]);', at);
  const body = APP.slice(APP.indexOf('{\n', at) + 1, end);
  const none = APP.match(/const venueReadSaysNone = (.+);\n/)[1];
  const state = { tab: 'analytics', loaded: false, failed: null, onboarding: false, profile: null, errors: {}, info: { name: '', address: '', phone: '' }, hours: [], saves: [] };
  const set = (key) => (v) => { state[key] = typeof v === 'function' ? v(state[key]) : v; };
  const list = jest.fn(async () => true);
  const scope = {
    currentScreen: 'venueDashboard', venueDashProfileLoaded: false,
    venueProfileReadRef: { current: 0 }, venueEditingRef: { current: editing }, venueDashOpenRef: { current: stillOpen }, venueFirstTabRef: { current: false }, setVenueTab: set('tab'),
    venueHasEvents: async () => hasEvents,
    authUser: { role }, venueOnboardingData: {},
    venueReadSaysNone: new Function(`return ${none};`)(),
    getVenueProfile: answer,
    getVenueDetails: async () => ({ venue: { name: 'Hoppers', formatted_phone_number: '610 555 0100', opening_hours: { weekdayDescriptions: ['x'] } } }),
    updateVenueProfile: async (data) => { state.saves.push(data); },
    parseGoogleHours: () => [{ days: 'Daily', open: '5 PM', close: '11 PM' }],
    resolveVenuePhoto: (u) => u,
    setVenueProfileFailed: set('failed'), setVenueDashProfileLoaded: set('loaded'), setShowVenueOnboarding: set('onboarding'),
    setVenueProfile: set('profile'), setVenueListErrors: set('errors'), setVenueInfo: set('info'), setOperatingHours: set('hours'),
    loadVenuePromotions: list, loadVenueEvents: list, loadIncomingFlocks: list, loadVenueReviews: list,
  };
  for (const name of new Set(body.match(/\bset[A-Z]\w*(?=\()/g))) if (!scope[name]) scope[name] = () => {};
  new Function(...Object.keys(scope), body)(...Object.values(scope));
  return { state, list };
}
const answers = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const refuse = (status) => async () => { throw Object.assign(new Error('no'), { status }); };

test('a read that fails is remembered and left unread, so coming back asks again', async () => {
  const { state, list } = opened(refuse(500));
  await answers();
  expect(state).toMatchObject({ failed: true, loaded: false, onboarding: false, errors: NOT_LOADED });
  expect(list).not.toHaveBeenCalled();
});

test('reading the venue again clears the failed lists and keeps what the flocks feed said about verification', () => {
  const s = APP.indexOf('// Load venue profile + all dashboard data when entering');
  const effect = APP.slice(s, APP.indexOf('getVenueProfile().then(', s));
  const reset = effect.slice(effect.indexOf('setVenueListErrors('));
  const next = new Function(`let made; const setVenueListErrors = (fn) => { made = fn; }; ${reset} return made;`)();
  const failed = { promotions: true, events: true, reviews: true, incomingFlocks: true, incomingFlocksLocked: false };
  const clear = { promotions: false, events: false, reviews: false, incomingFlocks: false, incomingFlocksLocked: false };
  expect(next({ ...failed, incomingFlocksUnverified: true })).toEqual({ ...clear, incomingFlocksUnverified: true });
  expect(next(failed)).toEqual({ ...clear, incomingFlocksUnverified: false });
  // Nothing failed: the same object, so nothing is drawn again, and the unverified line stays.
  const unverified = { ...clear, incomingFlocksUnverified: true };
  expect(next(unverified)).toBe(unverified);
  expect(next(clear)).toBe(clear);
});

test('a server with no venue for this account opens setup, unless the dashboard has been left', async () => {
  const none = opened(refuse(404));
  await answers();
  expect(none.state).toMatchObject({ onboarding: true, failed: false });
  const left = opened(refuse(404), { stillOpen: false });
  await answers();
  expect(left.state.onboarding).toBe(false);
});

test('a profile with no plan in it counts as failed, and one with a plan does not', async () => {
  const noPlan = opened(async () => ({ ...PROFILE }));
  const whole = opened(async () => ({ ...PROFILE, tier: 'free' }));
  await answers();
  expect(noPlan.state).toMatchObject({ failed: true, loaded: true });
  expect(whole.state).toMatchObject({ failed: false, loaded: true, errors: {} });
  expect(whole.list).toHaveBeenCalledTimes(4);
});

test('a free owner lands on the events already on their page, or on promotions; Roost stays on analytics', async () => {
  const free = async () => ({ ...PROFILE, tier: 'free' });
  const some = opened(free, { hasEvents: true });
  const none = opened(free);
  const roost = opened(async () => ({ ...PROFILE, tier: 'pro' }), { hasEvents: true });
  await answers();
  expect([some.state.tab, none.state.tab, roost.state.tab]).toEqual(['events', 'promotions', 'analytics']);
});

test('an answer that lands while the owner is typing leaves the open editor alone', async () => {
  const profile = { ...PROFILE, tier: 'free' };
  const typing = opened(async () => profile, { editing: { info: true, hours: true } });
  const idle = opened(async () => profile);
  await answers();
  expect(typing.state).toMatchObject({ info: { name: '', address: '', phone: '' }, hours: [], saves: [] });
  expect(idle.state.info).toMatchObject({ name: 'Hoppers', phone: '610 555 0100' });
  expect(idle.state.hours).toHaveLength(1);
});

test("a venue saved as closed all week stays closed, and one with no saved hours shows Google's", async () => {
  const shut = [{ days: 'Mon to Sun', open: 'Closed', close: '' }];
  const closed = opened(async () => ({ ...PROFILE, tier: 'free', operating_hours: shut }));
  const none = opened(async () => ({ ...PROFILE, tier: 'free', operating_hours: [] }));
  await answers();
  expect(closed.state.hours).toEqual(shut);
  expect(none.state.hours).toEqual([{ days: 'Daily', open: '5 PM', close: '11 PM' }]);
});

test("a checked listing's hours come in under any name, and an unchecked one's only under its own", async () => {
  const named = (more) => async () => ({ ...PROFILE, tier: 'free', business_name: 'The Tavern on Main', operating_hours: [], ...more });
  const checked = opened(named({ verified: true, google_place_id: 'place_1' }));
  const claimed = opened(named({ verified: false, google_place_id: 'place_1' }));
  await answers();
  expect(checked.state.hours).toEqual([{ days: 'Daily', open: '5 PM', close: '11 PM' }]);
  expect(claimed.state.hours).toEqual([]);
});

test("a phone the owner took off stays off, and one never given is filled from the listing", async () => {
  const cleared = opened(async () => ({ ...PROFILE, tier: 'free', phone: '' }));
  const never = opened(async () => ({ ...PROFILE, tier: 'free', phone: null }));
  await answers();
  expect(cleared.state).toMatchObject({ info: { phone: '' }, saves: [] });
  expect(never.state).toMatchObject({ info: { phone: '610 555 0100' }, saves: [{ phone: '610 555 0100' }] });
});
