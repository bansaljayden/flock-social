/** A venue's link, https://flockcorp.com/plan/<place id>, on the website and in the app. */
import React from 'react';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import PlanLink from '../website/PlanLink';
import PlanLinkSheet, { planVenueFrom } from '../components/PlanLinkSheet';
import { localDayString } from '../lib/venueEvents';
import { keptPlanPlace, keptPlanEntry, keepPlanPlace, forgetPlanPlace, isPlaceId, KEPT_PLAN_KEY } from '../lib/planLink';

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
const dayFromNow = (n) => {
  const now = new Date();
  return localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
};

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
  test('signed out: a plain heading, Start a plan here, and a way in for an account', async () => {
    at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Plan a meetup here with your friends');
    expect(screen.getByRole('button', { name: 'Start a plan here' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeTruthy();
    expect(document.title).toBe('Plan a meetup | Flock');
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex');
    // Nothing is kept until a button asks.
    expect(keptPlanPlace()).toBeNull();
  });

  test('both ways in keep the place first, then go to the start form or sign-in', async () => {
    const { assign } = at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    fireEvent.click(await screen.findByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/start');
    forgetPlanPlace();
    fireEvent.click(screen.getByRole('button', { name: 'I already have an account' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/app');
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

  test('the place id is read as it was written, since place ids are case sensitive', async () => {
    const { assign } = at(`/plan/${PLACE}/`);
    render(React.createElement(PlanLink));
    fireEvent.click(await screen.findByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenCalledWith('/start');
  });

  test('only the headline waits for the name, in room kept for three lines, and nothing is hidden from a screen reader', () => {
    const src = read('website', 'PlanLink.js') + read('website', 'PlanLink.css');
    expect(src).toContain('.pl-title { height: calc(3 * 1.15em); overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; opacity: 0; }');
    expect(src).not.toMatch(/visibility:\s*hidden|aria-hidden|aria-busy/);
  });

  test("the one thing the page asks for is the venue's name, from Flock's own server", () => {
    const src = (read('website', 'PlanLink.js') + read('lib', 'publicVenue.js')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/services\/api|XMLHttpRequest|googleapis/);
    expect(src.match(/fetch\(/g)).toHaveLength(1);
    expect(src).toMatch(/fetch\(`\$\{API\}\/api\/venues\/public-name\/\$\{encodeURIComponent\(placeId\)\}`, \{ signal, credentials: 'omit' \}\)/);
  });

  describe('the venue named on the page', () => {
    const blocked = global.fetch;
    afterEach(() => { global.fetch = blocked; jest.useRealTimers(); });
    const answer = (status, body) => jest.fn(() => Promise.resolve({
      ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body),
    }));

    test('a verified venue is named in the headline', async () => {
      global.fetch = answer(200, { name: 'Copper Kettle Tap Room' });
      at(`/plan/${PLACE}`);
      render(React.createElement(PlanLink));
      expect(await screen.findByRole('heading', { level: 1, name: 'Plan a meetup at Copper Kettle Tap Room with your friends' })).toBeTruthy();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      const [url, opts] = global.fetch.mock.calls[0];
      expect(url.endsWith(`/api/venues/public-name/${PLACE}`)).toBe(true);
      expect(opts.credentials).toBe('omit');
      expect(screen.getByRole('button', { name: 'Start a plan here' })).toBeTruthy();
    });

    test('any other place, or an answer that fails, keeps the plain headline', async () => {
      const answers = [
        answer(404, { error: 'Not found' }), answer(200, { name: '   ' }), answer(200, {}),
        answer(200, { name: 42 }), jest.fn(() => Promise.reject(new TypeError('offline'))),
      ];
      for (const fetchImpl of answers) {
        global.fetch = fetchImpl;
        at(`/plan/${PLACE}`);
        const { unmount } = render(React.createElement(PlanLink));
        await screen.findByRole('button', { name: 'Start a plan here' });
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan a meetup here with your friends');
        unmount();
      }
    });

    test('a slow answer holds only the headline, and a name that comes later moves nothing', async () => {
      jest.useFakeTimers();
      let reply;
      global.fetch = jest.fn(() => new Promise((resolve) => { reply = resolve; }));
      at(`/plan/${PLACE}`);
      render(React.createElement(PlanLink));
      // Both buttons can be reached and tapped from the first paint; the headline is in the page, unseen.
      for (const name of ['Start a plan here', 'I already have an account']) {
        expect(screen.getByRole('button', { name }).disabled).toBe(false);
      }
      expect(screen.getByRole('heading', { level: 1, name: 'Plan a meetup here with your friends' }).className).toBe('pl-title');
      act(() => { jest.advanceTimersByTime(699); });
      expect(screen.getByRole('heading', { level: 1 }).className).toBe('pl-title');
      act(() => { jest.advanceTimersByTime(1); });
      expect(screen.getByRole('heading', { level: 1 }).className).toBe('pl-title is-ready');
      // What is on there goes under the buttons, so it can still come.
      expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
      await act(async () => { reply({ ok: true, status: 200, json: () => Promise.resolve({ name: 'Copper Kettle Tap Room', events: [{ title: 'Quiz', event_date: '2099-01-01', event_time: '7 PM' }, { title: 'Open mic', event_date: dayFromNow(3), event_time: null }] }) }); });
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan a meetup here with your friends');
      // One further off than a plan can be is left out.
      expect(screen.getAllByRole('listitem').map((li) => li.querySelector('.pl-event-title').textContent)).toEqual(['Open mic']);
    });

    test('an answer that never comes is given up on', () => {
      jest.useFakeTimers();
      global.fetch = jest.fn(() => new Promise(() => {}));
      at(`/plan/${PLACE}`);
      const { unmount } = render(React.createElement(PlanLink));
      act(() => { jest.advanceTimersByTime(9999); });
      expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
      act(() => { jest.advanceTimersByTime(1); });
      expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(true);
      unmount();
    });

    describe('what is on there', () => {
      const answerWith = (events) => { global.fetch = answer(200, { name: 'Copper Kettle Tap Room', events }); };
      const events = () => screen.getAllByRole('listitem').map((li) => within(li).getByRole('button').textContent);
      // What the start form is given. It goes after a #, which a browser sends to no server.
      const filled = (to) => Object.fromEntries(new URLSearchParams(to.split('/start#')[1]));

      test('each event is under the two buttons, and starts a plan with its name, day and hour', async () => {
        const quizDay = dayFromNow(5);
        answerWith([
          { title: 'Open mic', event_date: dayFromNow(1), event_time: 'doors at 9' },
          { title: 'Pub quiz & pizza', event_date: quizDay, event_time: '7 PM', starts_at: '19:00', repeats_weekly: true },
        ]);
        const { assign } = at(`/plan/${PLACE}`);
        render(React.createElement(PlanLink));
        expect(await screen.findByRole('heading', { level: 2, name: 'Happening here' })).toBeTruthy();
        const weekday = new Date(`${quizDay}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
        expect(events()).toEqual(['Open micTomorrow · doors at 9Start a plan', `Pub quiz & pizzaEvery ${weekday} · 7 PMStart a plan`]);
        const account = screen.getByRole('button', { name: 'I already have an account' });
        expect(account.compareDocumentPosition(screen.getByRole('list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /Pub quiz/ }));
        expect(keptPlanPlace()).toBe(PLACE);
        expect(filled(assign.mock.calls[0][0])).toEqual({ plan: 'Pub quiz & pizza', on: quizDay, at: '19:00' });
        // No hour that can be read: the start form picks its own.
        fireEvent.click(screen.getByRole('button', { name: /Open mic/ }));
        expect(filled(assign.mock.calls[1][0])).toEqual({ plan: 'Open mic', on: dayFromNow(1) });
      });

      test('a party already under way is planned for the next hour of the same night', async () => {
        const evening = new Date(2026, 11, 31, 21, 10).getTime();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(evening);
        const RealDate = Date;
        global.Date = class extends RealDate { constructor(...args) { super(...(args.length > 0 ? args : [evening])); } };
        try {
          answerWith([{ title: "New Year's Eve party", event_date: '2026-12-31', event_time: '9 PM', starts_at: '21:00' }]);
          const { assign } = at(`/plan/${PLACE}`);
          render(React.createElement(PlanLink));
          fireEvent.click(await screen.findByRole('button', { name: /New Year's Eve party/ }));
          expect(filled(assign.mock.calls[0][0])).toEqual({ plan: "New Year's Eve party", on: '2026-12-31', at: '22:00' });
        } finally {
          global.Date = RealDate;
          clock.mockRestore();
        }
      });

      test('its newest deal is under what is on, and starts a plan with its name', async () => {
        const withDeal = (deal, list) => { global.fetch = answer(200, { name: 'Copper Kettle Tap Room', deal, events: list }); };
        withDeal({ title: ' Half-price wings ', time_slot: 'All Day', days: 'Tuesdays' }, [{ title: 'Open mic', event_date: dayFromNow(1), event_time: 'doors at 9' }]);
        const { assign } = at(`/plan/${PLACE}`);
        const first = render(React.createElement(PlanLink));
        await screen.findByRole('heading', { level: 2, name: 'Happening here' });
        expect(events()).toEqual(['Open micTomorrow · doors at 9Start a plan', 'Half-price wingsAll Day · TuesdaysStart a plan']);
        fireEvent.click(screen.getByRole('button', { name: /Half-price wings/ }));
        expect(keptPlanPlace()).toBe(PLACE);
        // The next Tuesday. On any other days the form asks which.
        const asked = () => filled(assign.mock.calls.pop()[0]);
        expect(asked()).toEqual({ plan: 'Half-price wings', on: 'tue' });
        first.unmount();
        for (const [days, on] of [['Sunday', 'sun'], ['Weekdays'], ['Fri-Sun'], ['Daily'], ['Sundays in summer']]) {
          withDeal({ title: 'Wings', days }, []);
          const { unmount } = render(React.createElement(PlanLink));
          fireEvent.click(await screen.findByRole('button', { name: /^Wings/ }));
          expect([days, asked()]).toEqual([days, on ? { plan: 'Wings', on } : { plan: 'Wings' }]);
          unmount();
        }

        // The one thing there, with no words on when.
        withDeal({ title: 'Free soup', time_slot: null, days: null }, []);
        const second = render(React.createElement(PlanLink));
        await screen.findByRole('heading', { level: 2, name: 'Happening here' });
        expect(events()).toEqual(['Free soupStart a plan']);
        second.unmount();

        for (const none of ['Half-price wings', { title: '  ' }, { time_slot: 'All Day' }, 7]) {
          withDeal(none, []);
          const { unmount } = render(React.createElement(PlanLink));
          await screen.findByRole('heading', { level: 1, name: /Copper Kettle/ });
          expect(screen.queryByText('Happening here')).toBeNull();
          unmount();
        }
      });

      test('nothing on, or a list that is not one, draws nothing', async () => {
        for (const none of [undefined, [], 'quiz', [null, { title: '  ' }, { title: 'Quiz', event_date: 'Friday' }, { title: 'Quiz', event_date: dayFromNow(-1) }]]) {
          answerWith(none);
          at(`/plan/${PLACE}`);
          const { unmount } = render(React.createElement(PlanLink));
          await screen.findByRole('heading', { level: 1, name: /Copper Kettle/ });
          expect(screen.queryByText('Happening here')).toBeNull();
          unmount();
        }
      });
    });

    test('signed in, or a bad id, asks nothing', () => {
      global.fetch = jest.fn(() => Promise.reject(new Error('not expected')));
      localStorage.setItem('flockToken', 'a.b.c');
      at(`/plan/${PLACE}`);
      render(React.createElement(PlanLink)).unmount();
      localStorage.removeItem('flockToken');
      at('/plan/abc');
      render(React.createElement(PlanLink));
      expect(global.fetch).not.toHaveBeenCalled();
    });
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
    expect(read('index.js')).toMatch(/id: 'plan-link',\n\s*test: \(p\) => p\.startsWith\('\/plan\/'\) && !isNativeShell,\n\s*load: \(\) => import\(\/\* webpackChunkName: "planlink" \*\/ '\.\/website\/PlanLink'\),/);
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
      forgetPlanPlace: (...only) => { calls.push(['forgetPlanPlace', ...only]); forgetPlanPlace(...only); },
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
    expect(branch).toContain('openPlanLinkRef.current(intent.placeId, intent.kept ? intent.kept.id : undefined);');
    expect(handler.indexOf("intent.screen === 'checkin'")).toBeLessThan(handler.indexOf("} else if (intent.screen === 'plan') {"));
    // A place kept for another account is turned away before the launch is marked as chosen or
    // anything on top is cleared.
    const refuse = handler.indexOf("if (intent.screen === 'plan' && intent.kept && !keptPlanStillFits(intent.kept, meRef.current)) return;");
    expect(refuse).toBeGreaterThan(-1);
    expect(refuse).toBeLessThan(handler.indexOf('launchChoseScreenRef.current = true'));
    expect(refuse).toBeLessThan(handler.indexOf('clearTopRef.current(intent.screen)'));
    // The signed-in account the check reads is set before the router subscribes.
    expect(APP.indexOf('  meRef.current = authUser;')).toBeGreaterThan(-1);
    expect(APP.indexOf('  meRef.current = authUser;')).toBeLessThan(start);
  });

  test('every session start makes this tab\'s kept place that account\'s', () => {
    const begin = APP.slice(APP.indexOf('  const beginSession = useCallback((user) => {'), APP.indexOf('pullSettings().catch(() => {});', APP.indexOf('  const beginSession = useCallback((user) => {')));
    expect(begin.indexOf('setAuthUser(user);')).toBeGreaterThan(-1);
    expect(begin.indexOf('bindPlanPlace(user && user.id);')).toBeGreaterThan(begin.indexOf('setAuthUser(user);'));
  });

  test('signed in, the link opens Start a flock with that place set, the way the place sheet does', async () => {
    keepPlanPlace(PLACE);
    const { id } = keptPlanEntry();
    const getVenueDetails = jest.fn().mockResolvedValue({ venue: DETAILS });
    const app = planLinkHandlers({ getVenueDetails });
    app.openPlanLink(PLACE, id);
    expect(getVenueDetails).toHaveBeenCalledWith(PLACE);
    expect(named(app.calls, 'setPlanLinkSheet')).toEqual([{ placeId: PLACE, keptId: id, phase: 'loading' }]);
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
    nav.onPushNavigate((intent) => { if (intent.screen === 'plan') app.openPlanLink(intent.placeId, intent.kept && intent.kept.id); });
    await settle();
    await settle();
    expect(getVenueDetails).toHaveBeenCalledWith(PLACE);
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);
    expect(named(app.calls, 'setSelectedVenueForCreate')[0].place_id).toBe(PLACE);
    expect(sessionStorage.getItem(KEPT_PLAN_KEY)).toBeNull();
  });

  test('a bad id says the place could not be found, asks nothing, and leaves a place kept by another link', () => {
    keepPlanPlace(PLACE);
    const getVenueDetails = jest.fn();
    const app = planLinkHandlers({ getVenueDetails });
    for (const bad of [null, '', 'not a place', undefined]) app.openPlanLink(bad);
    expect(getVenueDetails).not.toHaveBeenCalled();
    expect(named(app.calls, 'setPlanLinkSheet')).toEqual([
      { placeId: null, phase: 'missing' }, { placeId: null, phase: 'missing' }, { placeId: null, phase: 'missing' }, { placeId: null, phase: 'missing' },
    ]);
    expect(named(app.calls, 'setCurrentScreen')).toEqual([]);
    expect(keptPlanPlace()).toBe(PLACE);
  });

  test('a place opened after another was kept forgets only its own keep', async () => {
    const OTHER = 'ChIJOtherPlace0001';
    keepPlanPlace(PLACE);
    const first = keptPlanEntry().id;
    // A second scan in the same tab, while the first read is still out.
    keepPlanPlace(OTHER);
    const app = planLinkHandlers({ getVenueDetails: jest.fn().mockResolvedValue({ venue: DETAILS }) });
    app.openPlanLink(PLACE, first);
    await settle();
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);
    expect(keptPlanPlace()).toBe(OTHER);
    app.planLinkSheetRef.current = { placeId: PLACE, keptId: first, phase: 'error' };
    app.closePlanLink();
    expect(keptPlanPlace()).toBe(OTHER);
    // A universal link opened in the app carries no keep, and forgets nothing.
    app.openPlanLink(PLACE);
    await settle();
    expect(keptPlanPlace()).toBe(OTHER);
  });

  test('an id the server does not know says the same, and the kept place goes', async () => {
    for (const status of [404, 400]) {
      keepPlanPlace(PLACE);
      const app = planLinkHandlers({ getVenueDetails: jest.fn().mockRejectedValue(Object.assign(new Error('gone'), { status })) });
      app.openPlanLink(PLACE, keptPlanEntry().id);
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
    const { id } = keptPlanEntry();
    app.openPlanLink(PLACE, id);
    await settle();
    const failed = { placeId: PLACE, keptId: id, phase: 'error' };
    expect(named(app.calls, 'setPlanLinkSheet').pop()).toEqual(failed);
    expect(keptPlanPlace()).toBe(PLACE);
    app.planLinkSheetRef.current = failed;
    app.retryPlanLink();
    await settle();
    expect(getVenueDetails).toHaveBeenCalledTimes(2);
    expect(named(app.calls, 'setCurrentScreen')).toEqual(['create']);
    expect(keptPlanPlace()).toBeNull();

    keepPlanPlace(PLACE);
    app.planLinkSheetRef.current = { placeId: PLACE, keptId: keptPlanEntry().id, phase: 'error' };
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
    expect(sheet).toContain('const startPlanHere = () => { setSelectedVenueForCreate(venueForPlan()); openCreateForm(); };');
    const from = sheet.indexOf('const venueForPlan = () => ({');
    const literal = sheet.slice(from, sheet.indexOf('});', from));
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
