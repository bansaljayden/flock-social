/** A venue's link, https://flockcorp.com/plan/<Google place id>: what it says, and the place kept through sign-up. */
import {
  isPlaceId, planLinkFor, planFromPath, keepPlanPlace, keptPlanPlace, keptPlanEntry, keptPlanFits, keptPlanStillFits, bindPlanPlace, forgetPlanPlace,
  KEPT_PLAN_KEY, PLAN_FOR_KEY, PLAN_USED_KEY,
} from '../lib/planLink';
import { intentFromUrl } from '../services/pushNavigation';
import { clearLocalSession, signup } from '../services/api';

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
  // A stored session token whose exp is the given time, as the app keeps one.
  const storeTokenExpiring = (ms) => {
    const part = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    localStorage.setItem('flockToken', `${part({ alg: 'HS256' })}.${part({ userId: 9, exp: Math.floor(ms / 1000) })}.sig`);
  };

  test('kept in this tab, read back, and forgotten', () => {
    expect(keepPlanPlace(PLACE)).toBe(true);
    expect(keptPlanPlace()).toBe(PLACE);
    expect(JSON.parse(sessionStorage.getItem(KEPT_PLAN_KEY)).placeId).toBe(PLACE);
    expect(localStorage.length).toBe(0);
    forgetPlanPlace();
    expect(keptPlanPlace()).toBeNull();
    expect(sessionStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
  });

  test('nothing that is not a place id is kept', () => {
    expect(keepPlanPlace('not a place')).toBe(false);
    expect(keepPlanPlace(null)).toBe(false);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  test('an old, future, unreadable or wrong entry reads as nothing and goes', () => {
    const day = 24 * 60 * 60 * 1000;
    for (const raw of [
      JSON.stringify({ id: 'k1', placeId: PLACE, at: Date.now() - day - 1000 }),
      JSON.stringify({ id: 'k1', placeId: PLACE, at: Date.now() + 10 * 60 * 1000 }),
      JSON.stringify({ id: 'k1', placeId: PLACE }),
      JSON.stringify({ placeId: PLACE, at: Date.now() }),
      JSON.stringify({ id: 'k1', placeId: 'not a place', at: Date.now() }),
      '{not json',
    ]) {
      sessionStorage.setItem(KEPT_PLAN_KEY, raw);
      expect([raw, keptPlanPlace()]).toEqual([raw, null]);
      expect([raw, sessionStorage.getItem(KEPT_PLAN_KEY)]).toEqual([raw, null]);
      localStorage.setItem(PLAN_FOR_KEY, raw);
      expect([raw, keptPlanPlace()]).toEqual([raw, null]);
      expect([raw, localStorage.getItem(PLAN_FOR_KEY)]).toEqual([raw, null]);
    }
    // An account's copy that names no account is nobody's.
    localStorage.setItem(PLAN_FOR_KEY, JSON.stringify({ id: 'k1', placeId: PLACE, at: Date.now() }));
    expect(keptPlanEntry()).toBeNull();
  });

  test('a sign-out takes it, from the tab and from the account\'s copy', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(7);
    clearLocalSession();
    expect(sessionStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
    expect(localStorage.getItem(PLAN_FOR_KEY)).toBeNull();
  });

  test('a dead session swept at boot keeps a place kept after it ended, and only that', () => {
    storeTokenExpiring(Date.now() - 60 * 60 * 1000);
    keepPlanPlace(PLACE);
    clearLocalSession({ keepInviteHandoff: true });
    expect(keptPlanPlace()).toBe(PLACE);
    // Kept while that session was still alive: the account's, so it goes with it.
    storeTokenExpiring(Date.now() + 60 * 60 * 1000);
    clearLocalSession({ keepInviteHandoff: true });
    expect(keptPlanPlace()).toBeNull();
  });

  test('forgetting by its id leaves a newer keep in place', () => {
    keepPlanPlace(PLACE);
    const first = keptPlanEntry().id;
    keepPlanPlace('ChIJOtherPlace0001');
    for (const other of [first, null, undefined, 'nope']) forgetPlanPlace(other);
    expect(keptPlanPlace()).toBe('ChIJOtherPlace0001');
    forgetPlanPlace(keptPlanEntry().id);
    expect(keptPlanPlace()).toBeNull();
  });
});

describe('whose plan a kept place opens in', () => {
  test('in the tab that kept it, for whoever signs in there', () => {
    keepPlanPlace(PLACE);
    const kept = keptPlanEntry();
    expect(kept).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number) });
    expect(keptPlanFits(kept, { id: 7 })).toBe(true);
    expect(keptPlanFits(kept, { id: 8 })).toBe(true);
  });

  test('a sign-in or sign-up in that tab names the account, and another tab opens it only for that account', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(42);
    // The email confirm, opened in a new tab with none of the first tab's own storage.
    sessionStorage.clear();
    const kept = keptPlanEntry();
    expect(kept).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number), userId: '42' });
    expect(keptPlanFits(kept, { id: 42 })).toBe(true);
    expect(keptPlanFits(kept, { id: '42' })).toBe(true);
    // Someone else signing in on the same browser, whenever their account was made.
    expect(keptPlanFits(kept, { id: 43, created_at: new Date().toISOString() })).toBe(false);
    expect(keptPlanFits(kept, {})).toBe(false);
    expect(keptPlanFits(kept, null)).toBe(false);
  });

  test('the first account to sign in keeps it: a later one in the same tab does not take it over', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(42);
    // Signed out in another tab, which clears the account's copy and not this tab's own storage.
    localStorage.removeItem(PLAN_FOR_KEY);
    bindPlanPlace(43);
    const kept = keptPlanEntry();
    expect(kept).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number), userId: '42' });
    expect(keptPlanFits(kept, { id: 43 })).toBe(false);
    expect(localStorage.getItem(PLAN_FOR_KEY)).toBeNull();
    bindPlanPlace('42');
    expect(JSON.parse(localStorage.getItem(PLAN_FOR_KEY)).userId).toBe('42');
  });

  test('an email sign-up names the new account before its confirm email, for the tab that link opens', async () => {
    keepPlanPlace(PLACE);
    const body = { token: 'tok', user: { id: 77, email_verified: false }, emailVerificationRequired: true, verificationSent: true };
    const realFetch = global.fetch;
    global.fetch = jest.fn(() => Promise.resolve({
      ok: true,
      status: 201,
      headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    }));
    try {
      await signup('Jo Park', 'jo@example.com', 'a-long-password-1');
    } finally {
      global.fetch = realFetch;
    }
    sessionStorage.clear();
    const kept = keptPlanEntry();
    expect(kept).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number), userId: '77' });
    expect(keptPlanFits(kept, { id: 77 })).toBe(true);
  });

  test('a place queued at boot opens only while this tab still keeps that same place', () => {
    keepPlanPlace(PLACE);
    const queued = keptPlanEntry();
    expect(keptPlanStillFits(queued, { id: 7 })).toBe(true);
    // A session that ended after the queue read it took the place with it.
    forgetPlanPlace();
    expect(keptPlanStillFits(queued, { id: 7 })).toBe(false);
    keepPlanPlace('ChIJOtherPlace0001');
    expect(keptPlanStillFits(queued, { id: 7 })).toBe(false);
    expect(keptPlanStillFits(keptPlanEntry(), { id: 7 })).toBe(true);
    expect(keptPlanStillFits(null, { id: 7 })).toBe(false);
  });

  test('a place opened or put away in one tab does not open again in another', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(42);
    const first = keptPlanEntry();
    const own = sessionStorage.getItem(KEPT_PLAN_KEY);
    // The confirm tab has the account's copy only, and opens the place there.
    sessionStorage.clear();
    expect(keptPlanStillFits(keptPlanEntry(), { id: 42 })).toBe(true);
    forgetPlanPlace(first.id);
    expect(JSON.parse(localStorage.getItem(PLAN_USED_KEY))).toEqual([first.id]);
    // Back in the first tab, whose own copy is still there.
    sessionStorage.setItem(KEPT_PLAN_KEY, own);
    expect(keptPlanEntry()).toBeNull();
    expect(keptPlanStillFits(first, { id: 42 })).toBe(false);
    // A new scan there is a new place to keep.
    keepPlanPlace(PLACE);
    expect(keptPlanStillFits(keptPlanEntry(), { id: 42 })).toBe(true);
  });

  test('a place used earlier stays used after a later one is used too', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(42);
    const first = keptPlanEntry();
    const own = sessionStorage.getItem(KEPT_PLAN_KEY);
    forgetPlanPlace(first.id);
    keepPlanPlace('ChIJOtherPlace0001');
    bindPlanPlace(42);
    const second = keptPlanEntry();
    expect(second.id).not.toBe(first.id);
    forgetPlanPlace(second.id);
    expect(JSON.parse(localStorage.getItem(PLAN_USED_KEY))).toEqual([first.id, second.id]);
    // The first tab, reloaded with its own copy of the first place.
    sessionStorage.setItem(KEPT_PLAN_KEY, own);
    expect(keptPlanEntry()).toBeNull();
    expect(keptPlanStillFits(first, { id: 42 })).toBe(false);
  });

  test('the list of used places stays short, and one bare id written before the list still counts', () => {
    for (let i = 0; i < 20; i += 1) forgetPlanPlace(`used${i}`);
    const kept = JSON.parse(localStorage.getItem(PLAN_USED_KEY));
    expect(kept).toHaveLength(12);
    expect(kept[kept.length - 1]).toBe('used19');

    keepPlanPlace(PLACE);
    const mine = keptPlanEntry();
    localStorage.setItem(PLAN_USED_KEY, mine.id);
    expect(keptPlanEntry()).toBeNull();
    localStorage.setItem(PLAN_USED_KEY, 'not json [');
    keepPlanPlace(PLACE);
    expect(keptPlanEntry()).not.toBeNull();
  });

  test('a copied tab that still holds the place unowned does not hand it to a second account', () => {
    keepPlanPlace(PLACE);
    const unowned = sessionStorage.getItem(KEPT_PLAN_KEY);
    bindPlanPlace(42);
    // The copy of the tab, made before the sign-up: same place, nobody's yet.
    sessionStorage.setItem(KEPT_PLAN_KEY, unowned);
    bindPlanPlace(43);
    expect(JSON.parse(localStorage.getItem(PLAN_FOR_KEY)).userId).toBe('42');
    const kept = keptPlanEntry();
    expect(kept).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number), userId: '42' });
    expect(keptPlanFits(kept, { id: 43 })).toBe(false);
    expect(keptPlanFits(kept, { id: 42 })).toBe(true);
    // The same account signing in on the copy keeps it.
    sessionStorage.setItem(KEPT_PLAN_KEY, unowned);
    bindPlanPlace(42);
    expect(JSON.parse(sessionStorage.getItem(KEPT_PLAN_KEY)).userId).toBe('42');
  });

  test('a sign-up left half done leaves nothing for another tab', () => {
    keepPlanPlace(PLACE);
    sessionStorage.clear();
    expect(keptPlanEntry()).toBeNull();
  });

  test('nothing is named without a place kept in this tab, or without an account', () => {
    bindPlanPlace(42);
    expect(localStorage.getItem(PLAN_FOR_KEY)).toBeNull();
    keepPlanPlace(PLACE);
    for (const nobody of [null, undefined, '']) bindPlanPlace(nobody);
    expect(localStorage.getItem(PLAN_FOR_KEY)).toBeNull();
  });

  test('this tab\'s own place comes before an account\'s copy from another tab', () => {
    localStorage.setItem(PLAN_FOR_KEY, JSON.stringify({ id: 'k9', placeId: 'ChIJOtherPlace0001', at: Date.now(), userId: '42' }));
    keepPlanPlace(PLACE);
    expect(keptPlanEntry()).toEqual({ id: expect.any(String), placeId: PLACE, at: expect.any(Number) });
  });

  test('a place kept more than a day ago opens for nobody', () => {
    const day = 24 * 60 * 60 * 1000;
    const old = { id: 'k1', placeId: PLACE, at: Date.now() - day - 60000 };
    expect(keptPlanFits(old, { id: 1 })).toBe(false);
    expect(keptPlanFits({ ...old, userId: '1' }, { id: 1 })).toBe(false);
    expect(keptPlanFits(null, { id: 1 })).toBe(false);
  });

  test('storage that refuses every read keeps nothing and throws nothing, so the app still starts', () => {
    keepPlanPlace(PLACE);
    const refused = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    try {
      expect(keptPlanEntry()).toBeNull();
      expect(keptPlanPlace()).toBeNull();
      expect(() => bindPlanPlace(7)).not.toThrow();
      expect(() => forgetPlanPlace('k1')).not.toThrow();
    } finally {
      refused.mockRestore();
    }
  });

  test('an entry that does not parse is cleared on the next read', () => {
    sessionStorage.setItem(KEPT_PLAN_KEY, '{not json');
    localStorage.setItem(PLAN_FOR_KEY, '{not json');
    expect(keptPlanEntry()).toBeNull();
    expect(sessionStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
    expect(localStorage.getItem(PLAN_FOR_KEY)).toBeNull();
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
    const waiting = { screen: 'plan', placeId: PLACE, type: 'link', kept: { id: expect.any(String), placeId: PLACE, at: expect.any(Number) } };
    expect(nav.peekPendingNavigation()).toEqual(waiting);
    // A stored session the boot finds dead sweeps the flock keys before anyone signs in.
    clearLocalSession();
    expect(await firstScreenSeen()).toEqual([waiting]);
  });

  test('the email confirm opened in a new tab finds it, named for the account the sign-up made', () => {
    keepPlanPlace(PLACE);
    bindPlanPlace(42);
    // A new tab starts with none of the first tab's own storage.
    sessionStorage.clear();
    startAt('/verify-email');
    expect(nav.peekPendingNavigation()).toEqual({ screen: 'plan', placeId: PLACE, type: 'link', kept: { id: expect.any(String), placeId: PLACE, at: expect.any(Number), userId: '42' } });
  });

  test('read again on a reload before the sign-in, since only using it forgets it', () => {
    keepPlanPlace(PLACE);
    startAt('/app');
    startAt('/app');
    expect(nav.peekPendingNavigation()).toEqual({ screen: 'plan', placeId: PLACE, type: 'link', kept: { id: expect.any(String), placeId: PLACE, at: expect.any(Number) } });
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
