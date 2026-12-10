/**
 * A venue signup's answers survive the app being closed part way through
 * (lib/venueOnboardingDraft.js), come back only to the account that gave
 * them, and leave the device once the profile is saved.
 */
import fs from 'fs';
import path from 'path';
import {
  VENUE_DRAFT_KEY,
  DRAFT_MAX_AGE_MS,
  VENUE_ONBOARDING_LAST_STEP,
  blankVenueOnboarding,
  saveVenueDraft,
  readVenueDraft,
  clearVenueDraft,
} from '../lib/venueOnboardingDraft';

const SRC = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(SRC, 'App.js'), 'utf8');
const ONBOARDING = fs.readFileSync(path.join(SRC, 'screens', 'VenueOnboarding.js'), 'utf8');

const read = (userId, now) => readVenueDraft(userId, blankVenueOnboarding(), VENUE_ONBOARDING_LAST_STEP, now);

beforeEach(() => localStorage.clear());

describe('the draft itself', () => {
  test('answers saved part way through come back to the same account, step and all', () => {
    const data = { ...blankVenueOnboarding(), businessName: 'The Blue Heron', googlePlaceId: 'ChIJ_heron', location: '12 Main St', category: 'Bar / Nightclub', goals: ['fill_slow_nights'], capacity: '220', hasOutdoorSeating: true, eventNights: ['fri', 'sat'] };
    expect(saveVenueDraft(7, 6, data)).toBe(true);
    const back = read(7);
    expect(back.step).toBe(6);
    expect(back.data).toEqual(data);
  });

  test('another account on the same device gets nothing', () => {
    saveVenueDraft(7, 3, { ...blankVenueOnboarding(), businessName: 'The Blue Heron', googlePlaceId: 'ChIJ_heron' });
    expect(read(8)).toBeNull();
    expect(read(null)).toBeNull();
  });

  test('a draft a month old is dropped, a day old is kept', () => {
    saveVenueDraft(7, 3, { ...blankVenueOnboarding(), googlePlaceId: 'ChIJ_heron' });
    const saved = JSON.parse(localStorage.getItem(VENUE_DRAFT_KEY)).savedAt;
    expect(read(7, saved + 24 * 60 * 60 * 1000)).not.toBeNull();
    expect(read(7, saved + DRAFT_MAX_AGE_MS + 1)).toBeNull();
  });

  test('a field of the wrong shape, or one the form does not have, is not restored', () => {
    localStorage.setItem(VENUE_DRAFT_KEY, JSON.stringify({
      userId: '7', step: 2, savedAt: Date.now(),
      data: { businessName: 42, capacity: '180', goals: 'all', eventNights: ['fri', 3], hasOutdoorSeating: 'yes', isAdmin: true, googlePlaceId: 'ChIJ_x' },
    }));
    const back = read(7);
    expect(back.data).toEqual({ capacity: '180', googlePlaceId: 'ChIJ_x' });
  });

  test('the step stays inside the flow, and past step 1 only with a venue picked', () => {
    saveVenueDraft(7, 40, { ...blankVenueOnboarding(), googlePlaceId: 'ChIJ_heron' });
    expect(read(7).step).toBe(VENUE_ONBOARDING_LAST_STEP);
    saveVenueDraft(7, -3, { ...blankVenueOnboarding(), googlePlaceId: 'ChIJ_heron' });
    expect(read(7).step).toBe(0);
    saveVenueDraft(7, 8, { ...blankVenueOnboarding(), businessName: 'Typed, never picked' });
    expect(read(7).step).toBe(1);
  });

  test('a value that is not JSON, or storage that throws, means no draft rather than a crash', () => {
    localStorage.setItem(VENUE_DRAFT_KEY, '{not json');
    expect(read(7)).toBeNull();
    const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      expect(saveVenueDraft(7, 2, blankVenueOnboarding())).toBe(false);
      expect(read(7)).toBeNull();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  test('clearing removes it', () => {
    saveVenueDraft(7, 2, { ...blankVenueOnboarding(), googlePlaceId: 'ChIJ_heron' });
    clearVenueDraft();
    expect(localStorage.getItem(VENUE_DRAFT_KEY)).toBeNull();
  });

  test('each blank form is its own object, so one owner\'s chips never land in the next form', () => {
    const a = blankVenueOnboarding();
    a.eventNights.push('fri');
    expect(blankVenueOnboarding().eventNights).toEqual([]);
  });
});

describe('the wiring', () => {
  test('the last-step index matches the steps the screen draws', () => {
    const steps = ONBOARDING.match(/\/\/ Step \d+:/g) || [];
    expect(steps.length).toBe(VENUE_ONBOARDING_LAST_STEP + 1);
  });

  test('App starts the form from the shared blank and saves before it restores', () => {
    expect(APP).toContain('useState(blankVenueOnboarding)');
    const save = APP.indexOf('saveVenueDraft(venueDraftOwner, venueOnboardingStep, venueOnboardingData)');
    const restore = APP.indexOf('readVenueDraft(venueDraftOwner, blankVenueOnboarding(), VENUE_ONBOARDING_LAST_STEP)');
    expect(save).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(save);
  });

  test('Launch Dashboard removes the draft only after the profile saved', () => {
    const create = ONBOARDING.indexOf('created = await createVenueProfile(venueOnboardingData)');
    const refused = ONBOARDING.indexOf('return; // stay on the last step with every answer still filled in');
    const clear = ONBOARDING.indexOf('clearVenueDraft();');
    expect(create).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(refused);
  });
});
