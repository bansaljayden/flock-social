/** A venue's link, https://flockcorp.com/plan/<Google place id>: what it says, and the place kept through sign-up. */
import {
  isPlaceId, planLinkFor, planFromPath, keepPlanPlace, keptPlanPlace, keptPlanEntry, keptPlanFits, forgetPlanPlace, KEPT_PLAN_KEY,
} from '../lib/planLink';
import { intentFromUrl } from '../services/pushNavigation';
import { clearLocalSession } from '../services/api';

const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe('reading the link', () => {
  test('the place id comes out as it was written, with or without a slash after it', () => {
    expect(planFromPath(`/plan/${PLACE}`)).toEqual({ placeId: PLACE });
    expect(planFromPath(`/plan/${PLACE}/`)).toEqual({ placeId: PLACE });
    // Place ids are case sensitive; only the word plan may come in capitals.
    expect(planFromPath(`/PLAN/${PLACE}`)).toEqual({ placeId: PLACE });
    expect(planFromPath(`/plan/${encodeURIComponent(PLACE).replace('C', '%43')}`)).toEqual({ placeId: PLACE });
  });

  test('a /plan/ link without a place id in it names no place', () => {
    for (const bad of ['/plan/', '/plan/abc', '/plan/not%20a%20place', '/plan/a/b', '/plan/%E0%A4%A', `/plan/${'x'.repeat(129)}`, '/plan/ChIJ<script>']) {
      expect([bad, planFromPath(bad)]).toEqual([bad, { placeId: null }]);
    }
  });

  test('any other path is not a /plan/ link at all', () => {
    for (const other of ['/plan', '/plans/x', '/planner/ChIJabc123', `/checkin/${PLACE}`, '/', '', null, undefined]) {
      expect([other, planFromPath(other)]).toEqual([other, null]);
    }
  });

  test('the link for a place, and none for anything else', () => {
    expect(planLinkFor(PLACE)).toBe(`https://flockcorp.com/plan/${PLACE}`);
    expect(planLinkFor(PLACE, 'http://localhost:3000/')).toBe(`http://localhost:3000/plan/${PLACE}`);
    for (const bad of [null, undefined, '', 'abc', 'two words here', 42]) {
      expect([bad, planLinkFor(bad)]).toEqual([bad, '']);
      expect(isPlaceId(bad)).toBe(false);
    }
    expect(isPlaceId(PLACE)).toBe(true);
  });

  test('the app reads it as an intent, from the web, a universal link or its own scheme', () => {
    const want = { screen: 'plan', placeId: PLACE, type: 'link' };
    expect(intentFromUrl(`https://flockcorp.com/plan/${PLACE}`)).toEqual(want);
    expect(intentFromUrl(`https://www.flockcorp.com/plan/${PLACE}/`)).toEqual(want);
    expect(intentFromUrl(`flock://plan/${PLACE}`)).toEqual(want);
    // A bad id still opens the app, which says it couldn't find that place.
    expect(intentFromUrl('https://flockcorp.com/plan/not%20a%20place')).toEqual({ screen: 'plan', placeId: null, type: 'link' });
    // The paths beside it are untouched.
    expect(intentFromUrl(`https://flockcorp.com/checkin/${PLACE}`)).toEqual({ screen: 'checkin', placeId: PLACE, sig: null, type: 'link' });
    expect(intentFromUrl('https://flockcorp.com/plans')).toBeNull();
  });
});

describe('the place kept through sign-up', () => {
  test('kept on this browser, read back, and forgotten', () => {
    expect(keepPlanPlace(PLACE)).toBe(true);
    expect(keptPlanPlace()).toBe(PLACE);
    expect(JSON.parse(localStorage.getItem(KEPT_PLAN_KEY)).placeId).toBe(PLACE);
    forgetPlanPlace();
    expect(keptPlanPlace()).toBeNull();
    expect(localStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
  });

  test('nothing that is not a place id is kept', () => {
    expect(keepPlanPlace('not a place')).toBe(false);
    expect(keepPlanPlace(null)).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  test('an old, future, unreadable or wrong entry reads as nothing and goes', () => {
    const day = 24 * 60 * 60 * 1000;
    for (const raw of [
      JSON.stringify({ placeId: PLACE, at: Date.now() - day - 1000 }),
      JSON.stringify({ placeId: PLACE, at: Date.now() + 10 * 60 * 1000 }),
      JSON.stringify({ placeId: PLACE }),
      JSON.stringify({ placeId: 'not a place', at: Date.now() }),
      '{not json',
    ]) {
      localStorage.setItem(KEPT_PLAN_KEY, raw);
      expect([raw, keptPlanPlace()]).toEqual([raw, null]);
      expect([raw, localStorage.getItem(KEPT_PLAN_KEY)]).toEqual([raw, null]);
    }
  });

  test('a sign-out takes it, with everything else the account left on the browser', () => {
    keepPlanPlace(PLACE);
    clearLocalSession();
    expect(localStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
  });

  test('forgetting one place leaves another that was kept since', () => {
    keepPlanPlace(PLACE);
    forgetPlanPlace('ChIJOtherPlace0001');
    forgetPlanPlace(null);
    forgetPlanPlace(undefined);
    expect(keptPlanPlace()).toBe(PLACE);
    forgetPlanPlace(PLACE);
    expect(keptPlanPlace()).toBeNull();
  });

  test('the tab that kept it knows it; another tab on the browser does not', () => {
    keepPlanPlace(PLACE);
    expect(keptPlanEntry()).toEqual({ placeId: PLACE, at: expect.any(Number), sameTab: true });
    sessionStorage.clear();
    expect(keptPlanEntry()).toEqual({ placeId: PLACE, at: expect.any(Number), sameTab: false });
    // An entry from before the tab mark reads as another tab's.
    localStorage.setItem(KEPT_PLAN_KEY, JSON.stringify({ placeId: PLACE, at: Date.now() }));
    expect(keptPlanEntry().sameTab).toBe(false);
  });
});

describe('whose plan a kept place opens in', () => {
  const now = Date.now();
  const minute = 60 * 1000;
  const madeAt = (ms) => ({ id: 7, created_at: new Date(ms).toISOString() });

  test('the tab that kept it opens it for whoever signs in there', () => {
    expect(keptPlanFits({ at: now - minute, sameTab: true }, madeAt(now - 400 * 24 * 60 * minute))).toBe(true);
    expect(keptPlanFits({ at: now - minute, sameTab: true }, null)).toBe(true);
  });

  test('another tab opens it only for an account made after it was kept', () => {
    // The email confirm, opened in a new tab by the account the sign-up made.
    expect(keptPlanFits({ at: now - 5 * minute, sameTab: false }, madeAt(now - 4 * minute))).toBe(true);
    // A phone clock a little ahead of the server's.
    expect(keptPlanFits({ at: now - 5 * minute, sameTab: false }, madeAt(now - 20 * minute))).toBe(true);
    // Someone else signing in on the same browser later, with an account they already had.
    expect(keptPlanFits({ at: now - 5 * minute, sameTab: false }, madeAt(now - 3 * 24 * 60 * minute))).toBe(false);
    expect(keptPlanFits({ at: now - 5 * minute, sameTab: false }, { id: 7 })).toBe(false);
    expect(keptPlanFits({ at: now - 5 * minute, sameTab: false }, null)).toBe(false);
  });

  test('a place kept more than a day ago opens for nobody, even in its own tab', () => {
    const day = 24 * 60 * minute;
    expect(keptPlanFits({ at: now - day - minute, sameTab: true }, madeAt(now))).toBe(false);
    expect(keptPlanFits({ at: now - day - minute, sameTab: false }, madeAt(now))).toBe(false);
    expect(keptPlanFits({ sameTab: true }, madeAt(now))).toBe(false);
    expect(keptPlanFits(null, madeAt(now))).toBe(false);
  });
});

describe('the app reads the kept place back when it starts', () => {
  let nav;
  const startAt = (pathname) => {
    window.history.replaceState({}, '', pathname);
    jest.resetModules();
    nav = require('../services/pushNavigation');
    nav.startPushNavigation();
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const firstScreenSeen = async () => {
    const seen = [];
    nav.onPushNavigate((intent) => seen.push(intent));
    await flush();
    return seen;
  };

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  test('it waits in the queue a universal link waits in, and a dead session swept at boot does not lose it', async () => {
    keepPlanPlace(PLACE);
    startAt('/signup');
    const waiting = { screen: 'plan', placeId: PLACE, type: 'link', kept: { at: expect.any(Number), sameTab: true } };
    expect(nav.peekPendingNavigation()).toEqual(waiting);
    // A stored session the boot finds dead sweeps the flock keys before anyone signs in.
    clearLocalSession();
    expect(await firstScreenSeen()).toEqual([waiting]);
  });

  test('the email confirm opened in a new tab still finds it', () => {
    keepPlanPlace(PLACE);
    // A new tab starts with none of the first tab's own storage.
    sessionStorage.clear();
    startAt('/verify-email');
    expect(nav.peekPendingNavigation()).toEqual({ screen: 'plan', placeId: PLACE, type: 'link', kept: { at: expect.any(Number), sameTab: false } });
  });

  test('read again on a reload before the sign-in, since only using it forgets it', () => {
    keepPlanPlace(PLACE);
    startAt('/app');
    startAt('/app');
    expect(nav.peekPendingNavigation()).toEqual({ screen: 'plan', placeId: PLACE, type: 'link', kept: { at: expect.any(Number), sameTab: true } });
    expect(keptPlanPlace()).toBe(PLACE);
  });

  test('a URL that brought its own link wins, and leaves the kept place for the tab that kept it', async () => {
    keepPlanPlace(PLACE);
    startAt('/f/12');
    expect(await firstScreenSeen()).toEqual([{ screen: 'flock', flockId: 12, type: 'link' }]);
    expect(keptPlanPlace()).toBe(PLACE);
  });

  test('nothing kept, nothing waiting', async () => {
    startAt('/app');
    expect(nav.peekPendingNavigation()).toBeNull();
    expect(await firstScreenSeen()).toEqual([]);
  });
});
