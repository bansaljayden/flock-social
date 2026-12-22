/** A venue's link, https://flockcorp.com/plan/<place id>, on the website and in the app. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import PlanLink from '../website/PlanLink';
import PlanLinkSheet, { planVenueFrom } from '../components/PlanLinkSheet';
import { keptPlanPlace, keepPlanPlace, forgetPlanPlace, isPlaceId, KEPT_PLAN_KEY } from '../lib/planLink';

jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  BirdieStill: () => null,
  BirdNote: () => null,
  WARM_BIRD: {},
  BIRDIE: {},
}));

const fs = require('fs');
const path = require('path');

const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';
const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const realLocation = window.location;

function at(pathname) {
  const assign = jest.fn();
  const replace = jest.fn();
  delete window.location;
  window.location = {
    href: `https://flockcorp.com${pathname}`,
    origin: 'https://flockcorp.com',
    pathname,
    search: '',
    hash: '',
    assign,
    replace,
  };
  return { assign, replace };
}

afterEach(() => {
  window.location = realLocation;
  localStorage.clear();
  sessionStorage.clear();
  document.head.querySelectorAll('meta[name="robots"]').forEach((m) => m.remove());
});

describe("the website's page for a venue's link", () => {
  test('signed out: a plain heading, Start a plan here, and a way in for an account', () => {
    at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan a night here with your friends');
    expect(screen.getByRole('button', { name: 'Start a plan here' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeTruthy();
    expect(document.title).toBe('Plan a night | Flock');
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex');
    // Nothing is kept until a button asks.
    expect(keptPlanPlace()).toBeNull();
  });

  test('both ways in keep the place for this tab first, then go to sign-up or sign-in', () => {
    const { assign } = at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    fireEvent.click(screen.getByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/signup');
    sessionStorage.removeItem(KEPT_PLAN_KEY);
    fireEvent.click(screen.getByRole('button', { name: 'I already have an account' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/app');
    // This tab alone: nothing in the browser's shared storage.
    expect(localStorage.length).toBe(0);
  });

  test('a browser already signed in keeps the place and goes straight to the app', () => {
    localStorage.setItem('flockToken', 'a.b.c');
    const { replace } = at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    expect(replace).toHaveBeenCalledWith('/app');
    expect(keptPlanPlace()).toBe(PLACE);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Opening Flock.');
  });

  test('a bad id says it could not find the place, offers the app, and keeps nothing', () => {
    for (const bad of ['/plan/abc', '/plan/not%20a%20place', '/plan/a/b']) {
      localStorage.setItem('flockToken', 'a.b.c');
      const { assign, replace } = at(bad);
      const { unmount } = render(React.createElement(PlanLink));
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe("We couldn't find that place");
      expect(screen.getByRole('link', { name: 'Open Flock' }).getAttribute('href')).toBe('/app');
      expect(document.title).toBe('Place not found | Flock');
      expect(keptPlanPlace()).toBeNull();
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      unmount();
    }
  });

  test('the place id is read as it was written, since place ids are case sensitive', () => {
    const { assign } = at(`/plan/${PLACE}/`);
    render(React.createElement(PlanLink));
    fireEvent.click(screen.getByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenCalledWith('/signup');
  });

  test('the page looks nothing up and sends nothing', () => {
    const src = read('website', 'PlanLink.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/fetch\(|services\/api|XMLHttpRequest|maps\.googleapis/);
  });

  test('no dashes and no exclamation marks in what either state says', () => {
    for (const where of [`/plan/${PLACE}`, '/plan/abc']) {
      at(where);
      const { container, unmount } = render(React.createElement(PlanLink));
      expect([where, /[\u2013\u2014!]/.test(container.textContent)]).toEqual([where, false]);
      unmount();
    }
  });

  test('src/index.js serves it for /plan/<place id> on the web, never in the native shell', () => {
    expect(read('index.js')).toMatch(/id: 'plan-link',\n\s*test: \(p\) => p\.startsWith\('\/plan\/'\) && !isNativeShell,\n\s*load: \(\) => import\('\.\/website\/PlanLink'\),/);
  });

  test('the host serves the shell there, not indexed', () => {
    const redirects = read('..', 'cloudflare', '_redirects');
    expect(redirects.split('\n')).toContain('/plan/* / 200');
    const headers = read('..', 'cloudflare', '_headers');
    expect(headers).toMatch(/\n\/plan\/\*\n {2}X-Robots-Tag: noindex\n {2}Cache-Control: public, max-age=0, must-revalidate\n/);
  });

  test('not claimed in the association file yet: an installed app that cannot read it would open it', () => {
    expect(read('..', 'api', 'apple-app-site-association.js')).not.toMatch(/\/plan/);
  });
});

describe('in the app', () => {
  const APP = read('App.js');
  const DETAILS = {
    name: 'The Copper Finch',
    formatted_address: '12 Main St, Bethlehem, PA',
    place_id: PLACE,
    rating: 4.6,
    price_level: 2,
    photos: ['https://api.flockcorp.com/api/venues/photo?ref=a', 'https://api.flockcorp.com/api/venues/photo?ref=b'],
    photo_attributions: [{ name: 'Sam Lee', uri: 'https://maps.google.com/maps/contrib/1' }, null],
    types: ['night_club', 'bar'],
    location: { latitude: 40.62, longitude: -75.38 },
  };

  // App.js's own openPlanLink, closePlanLink and retryPlanLink, run against spies.
  function planLinkHandlers({ getVenueDetails }) {
    const from = APP.indexOf('  const planLinkSeqRef = useRef(0);');
    const to = APP.indexOf('  }, [openPlanLink]);', from) + '  }, [openPlanLink]);'.length;
    expect(from).toBeGreaterThan(-1);
    const calls = [];
    const spy = (name) => (v) => calls.push([name, v]);
    const scope = {
      useRef: (v) => ({ current: v }),
      useCallback: (fn) => fn,
      planLinkSheet: null,
      getVenueDetails,
      isPlaceId,
      planVenueFrom,
      forgetPlanPlace: () => { calls.push(['forgetPlanPlace']); forgetPlanPlace(); },
      setPlanLinkSheet: spy('setPlanLinkSheet'),
      setSelectedVenueForCreate: spy('setSelectedVenueForCreate'),
      setCurrentTab: spy('setCurrentTab'),
      setCurrentScreen: spy('setCurrentScreen'),
    };
    // eslint-disable-next-line no-new-func
    const made = new Function(...Object.keys(scope), `${APP.slice(from, to)}\nreturn { openPlanLink, closePlanLink, retryPlanLink, planLinkSheetRef };`)(...Object.values(scope));
    return { ...made, calls };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const named = (calls, name) => calls.filter(([n]) => n === name).map(([, v]) => v);

  test('the push router hands a plan link to openPlanLink, after the check-in branch', () => {
    const start = APP.indexOf('useEffect(() => onPushNavigate((intent) => {');
    const handler = APP.slice(start, APP.indexOf('}), [showToast, loadFlocks, authUser?.id]);', start));
    const branch = handler.slice(handler.indexOf("} else if (intent.screen === 'plan') {"), handler.indexOf("} else if (intent.screen === 'admin') {"));
    expect(branch).toContain('openPlanLinkRef.current(intent.placeId);');
    expect(handler.indexOf("intent.screen === 'checkin'")).toBeLessThan(handler.indexOf("intent.screen === 'plan'"));
  });

  test('signed in, the link opens Start a flock with that place set, the way the place sheet does', async () => {
    keepPlanPlace(PLACE);
    const getVenueDetails = jest.fn().mockResolvedValue({ venue: DETAILS });
    const app = planLinkHandlers({ getVenueDetails });
    app.openPlanLink(PLACE);
    expect(getVenueDetails).toHaveBeenCalledWith(PLACE);
    expect(named(app.calls, 'setPlanLinkSheet')).toEqual([{ placeId: PLACE, phase: 'loading' }]);
    await settle();
    const [venue] = named(app.calls, 'setSelectedVenueForCreate');
    expect(venue).toMatchObject({ name: 'The Copper Finch', addr: '12 Main St, Bethlehem, PA', place_id: PLACE, price: '$$', type: 'Night Club', lat: 40.62, lng: -75.38 });
    expect(named(app.calls, 'setCurrentTab')).toEqual(['home']);
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);
    expect(named(app.calls, 'setPlanLinkSheet').pop()).toBeNull();
    // Used, so forgotten.
    expect(keptPlanPlace()).toBeNull();
  });

  test('signed out, the place kept through the sign-in comes back the same way, and is cleared once used', async () => {
    keepPlanPlace(PLACE);
    let nav;
    jest.isolateModules(() => { nav = require('../services/pushNavigation'); });
    window.history.replaceState({}, '', '/app');
    try {
      nav.startPushNavigation();
    } finally {
      window.history.replaceState({}, '', '/');
    }
    // Still kept until it is used: a reload before the sign-in reads it again.
    expect(keptPlanPlace()).toBe(PLACE);
    const getVenueDetails = jest.fn().mockResolvedValue({ venue: DETAILS });
    const app = planLinkHandlers({ getVenueDetails });
    // The signed-in app subscribing is the sign-in finishing.
    nav.onPushNavigate((intent) => { if (intent.screen === 'plan') app.openPlanLink(intent.placeId); });
    await settle();
    await settle();
    expect(getVenueDetails).toHaveBeenCalledWith(PLACE);
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);
    expect(named(app.calls, 'setSelectedVenueForCreate')[0].place_id).toBe(PLACE);
    expect(sessionStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
  });

  test('a bad id says the place could not be found, and asks nothing', () => {
    keepPlanPlace(PLACE);
    const getVenueDetails = jest.fn();
    const app = planLinkHandlers({ getVenueDetails });
    for (const bad of [null, '', 'not a place']) app.openPlanLink(bad);
    expect(getVenueDetails).not.toHaveBeenCalled();
    expect(named(app.calls, 'setPlanLinkSheet')).toEqual([
      { placeId: null, phase: 'missing' }, { placeId: null, phase: 'missing' }, { placeId: null, phase: 'missing' },
    ]);
    expect(named(app.calls, 'setCurrentScreen')).toEqual([]);
    expect(keptPlanPlace()).toBeNull();
  });

  test('an id the server does not know says the same, and the kept place goes', async () => {
    for (const status of [404, 400]) {
      keepPlanPlace(PLACE);
      const app = planLinkHandlers({ getVenueDetails: jest.fn().mockRejectedValue(Object.assign(new Error('gone'), { status })) });
      app.openPlanLink(PLACE);
      await settle();
      expect([status, named(app.calls, 'setPlanLinkSheet').pop()]).toEqual([status, { placeId: null, phase: 'missing' }]);
      expect(named(app.calls, 'setCurrentScreen')).toEqual([]);
      expect(keptPlanPlace()).toBeNull();
    }
  });

  test('a read that failed offers Try again and keeps the place; closing forgets it', async () => {
    keepPlanPlace(PLACE);
    const getVenueDetails = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 0 }))
      .mockResolvedValueOnce({ venue: DETAILS });
    const app = planLinkHandlers({ getVenueDetails });
    app.openPlanLink(PLACE);
    await settle();
    expect(named(app.calls, 'setPlanLinkSheet').pop()).toEqual({ placeId: PLACE, phase: 'error' });
    expect(keptPlanPlace()).toBe(PLACE);
    app.planLinkSheetRef.current = { placeId: PLACE, phase: 'error' };
    app.retryPlanLink();
    await settle();
    expect(getVenueDetails).toHaveBeenCalledTimes(2);
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);

    keepPlanPlace(PLACE);
    app.closePlanLink();
    expect(named(app.calls, 'setPlanLinkSheet').pop()).toBeNull();
    expect(keptPlanPlace()).toBeNull();
  });

  test('a read that lands after the sheet was closed changes nothing', async () => {
    let answer;
    const app = planLinkHandlers({ getVenueDetails: () => new Promise((resolve) => { answer = resolve; }) });
    app.openPlanLink(PLACE);
    app.closePlanLink();
    answer({ venue: DETAILS });
    await settle();
    expect(named(app.calls, 'setSelectedVenueForCreate')).toEqual([]);
    expect(named(app.calls, 'setCurrentScreen')).toEqual([]);
  });

  test('any other tap closes the sheet; a second plan link replaces it itself', () => {
    const at = APP.indexOf('  clearTopRef.current = (asked) => {');
    const closer = APP.slice(at, APP.indexOf('\n  };\n', at));
    expect(closer).toContain("if (asked !== 'plan') closePlanLink();");
  });

  test('the sheet is drawn over the app with its two answers', () => {
    expect(APP).toMatch(/<PlanLinkSheet\n\s+DialogBehavior=\{DialogBehavior\}\n\s+sheet=\{planLinkSheet\}\n\s+isDark=\{isDark\}\n\s+onClose=\{closePlanLink\}\n\s+onRetry=\{retryPlanLink\}\n\s+\/>/);
  });

  test("Start a flock gets the same fields the place sheet's Start a plan here gives it", () => {
    const sheet = read('components', 'overlays', 'VenueDetailSheet.js');
    const from = sheet.indexOf('const startPlanHere = () => {');
    const literal = sheet.slice(sheet.indexOf('setSelectedVenueForCreate({', from), sheet.indexOf('});', from));
    const keys = [...literal.matchAll(/[{,]\s*([A-Za-z_]+):/g)].map((m) => m[1]).sort();
    expect(keys.length).toBeGreaterThan(10);
    expect(Object.keys(planVenueFrom(DETAILS)).sort()).toEqual(keys);
  });

  test("the photo and its credit are Google's first photo and that photo's credit", () => {
    const venue = planVenueFrom(DETAILS);
    expect(venue.photo_url).toBe(DETAILS.photos[0]);
    expect(venue.photo_attribution).toEqual({ name: 'Sam Lee', uri: 'https://maps.google.com/maps/contrib/1', maps_uri: null });
    const seedOnly = planVenueFrom({ ...DETAILS, photos: [], photo_url: 'https://api.flockcorp.com/api/venues/photo?ref=c', photo_attribution: { name: 'Ana' } });
    expect(seedOnly.photo_url).toBe('https://api.flockcorp.com/api/venues/photo?ref=c');
    expect(seedOnly.photo_attribution).toEqual({ name: 'Ana', uri: null, maps_uri: null });
    expect(planVenueFrom({ ...DETAILS, photos: undefined, photo_url: undefined }).photo_url).toBeNull();
  });

  test('a place with no name is not a place to plan at', () => {
    expect(planVenueFrom({ ...DETAILS, name: '  ' })).toBeNull();
    expect(planVenueFrom(null)).toBeNull();
    // The asked id stands in for one the answer left out.
    expect(planVenueFrom({ ...DETAILS, place_id: undefined }, PLACE).place_id).toBe(PLACE);
  });

  describe('its sheet', () => {
    const props = (sheet) => ({ DialogBehavior: () => null, sheet, isDark: false, onClose: jest.fn(), onRetry: jest.fn() });

    test('nothing at all without a link', () => {
      const { container } = render(React.createElement(PlanLinkSheet, props(null)));
      expect(container.innerHTML).toBe('');
    });

    test('loading: shapes, said as finding the place, and Not now', () => {
      const p = props({ placeId: PLACE, phase: 'loading' });
      render(React.createElement(PlanLinkSheet, p));
      expect(screen.getByRole('status', { name: 'Finding that place' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(p.onClose).toHaveBeenCalledTimes(1);
    });

    test("an unknown place: We couldn't find that place, and Done back into the app", () => {
      const p = props({ placeId: null, phase: 'missing' });
      render(React.createElement(PlanLinkSheet, p));
      expect(screen.getByRole('heading').textContent).toBe("We couldn't find that place");
      expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(p.onClose).toHaveBeenCalledTimes(1);
    });

    test("a failed read: That place didn't load, Try again, and Not now", () => {
      const p = props({ placeId: PLACE, phase: 'error' });
      render(React.createElement(PlanLinkSheet, p));
      expect(screen.getByRole('heading').textContent).toBe("That place didn't load");
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(p.onRetry).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(p.onClose).toHaveBeenCalledTimes(1);
    });

    test('a tap outside the sheet closes it, a tap on it does not', () => {
      const p = props({ placeId: null, phase: 'missing' });
      const { container } = render(React.createElement(PlanLinkSheet, p));
      fireEvent.click(screen.getByTestId('plan-link-sheet'));
      expect(p.onClose).not.toHaveBeenCalled();
      fireEvent.click(container.firstChild);
      expect(p.onClose).toHaveBeenCalledTimes(1);
    });
  });
});
