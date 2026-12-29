const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

/** One of App.js's callbacks, run against named stand-ins for what it closes over. */
function lifted(name, scope) {
  const at = APP.search(new RegExp(`  const ${name} = (React\\.)?useCallback\\(`));
  if (at === -1) throw new Error(`callback not found: ${name}`);
  const src = APP.slice(at, APP.indexOf(');', APP.indexOf('\n  }, [', at)) + 2);
  const all = { useCallback: (fn) => fn, React: { useCallback: (fn) => fn }, ...scope };
  return new Function(...Object.keys(all), `${src}\nreturn ${name};`)(...Object.values(all));
}

const HOME = { lat: 40.6, lng: -75.4 };
const AWAY = { lat: 40.7, lng: -74 };
const CITY = { lat: 39.95, lng: -75.17 };
const at = (p) => `${p.lat},${p.lng}`;
const flush = () => new Promise((r) => setTimeout(r, 0));

function rig({ saved = null, enabled = true } = {}) {
  const store = saved ? { flock_user_lat: String(saved.lat), flock_user_lng: String(saved.lng) } : {};
  const screen = { pins: null, nearby: null, pinsFor: null, loaded: false, here: null, finding: false, notice: '', failed: '', scored: [] };
  const searches = [];
  const positions = [];
  const scope = {
    pinsSeqRef: { current: 0 },
    pinsTakenRef: { current: 0 },
    nearbyReadRef: { current: null },
    locationAskRef: { current: 0 },
    locationEnabledRef: { current: enabled },
    searchCacheRef: { current: {} },
    featuredEventsFetchedRef: { current: true },
    pendingPinsCommitRef: { current: null },
    deviceFixRef: { current: null },
    localStorage: { getItem: (k) => (k in store ? store[k] : null) },
    lsSet: (k, v) => { store[k] = v; },
    lsRemove: (k) => { delete store[k]; },
    queueSync: () => {},
    setLocationEnabled: () => {},
    setAllVenues: (v) => { screen.pins = v; },
    setNearbyPlaces: (v) => { screen.nearby = v; },
    setPinsFor: (v) => { screen.pinsFor = v; },
    setMapVenuesLoaded: (v) => { screen.loaded = v; },
    setVenueLoadError: (v) => { screen.failed = v; },
    setUserLocation: (v) => { screen.here = v; },
    setLocationError: (v) => { screen.notice = v; },
    setLocationLoading: (v) => { screen.finding = v; },
    setActiveVenue: () => {},
    requestMapFit: () => {},
    requestCrowdScores: (v) => screen.scored.push(v),
    venuesToMapPins: (v) => v,
    fetchFeaturedEvents: () => {},
    userMessage: (err, fallback) => fallback,
    trackLocationError: () => {},
    stampFix: (lat, lng) => ({ lat, lng }),
    NO_LOCATION_VIEW: CITY,
    window: {},
    console: { warn: () => {}, error: () => {} },
    searchVenues: (q, where) => new Promise((resolve, reject) => {
      searches.push({ where, answer: async (venues) => { resolve({ venues }); await flush(); }, fail: async () => { reject(new Error('down')); await flush(); } });
    }),
    geolocationAvailable: () => true,
    getCurrentPosition: (ok, fail) => {
      positions.push({ lands: (p) => ok({ coords: { latitude: p.lat, longitude: p.lng } }), fails: (code) => fail({ code }) });
    },
  };
  for (const name of ['rememberLocation', 'browseVenuesAt', 'loadVenuesAtLocation', 'commitSearchPins', 'requestUserLocation']) {
    scope[name] = lifted(name, scope);
  }
  scope.loadVenuesAtLocationRef = { current: scope.loadVenuesAtLocation };
  return { screen, searches, positions, scope };
}

describe('the pins answer the newest place asked about', () => {
  test('places around the person reach the Nest, and the stand-in city does not', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    await searches[0].answer(['home']);
    expect(screen.nearby).toEqual(['home']);
    scope.loadVenuesAtLocation(CITY.lat, CITY.lng);
    await searches[1].answer(['city']);
    expect(screen.pins).toEqual(['city']);
    expect(screen.nearby).toEqual([]);
  });

  test('an older load that lands last changes nothing, and is kept for next time', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    scope.loadVenuesAtLocation(AWAY.lat, AWAY.lng);
    await searches[1].answer(['away']);
    await searches[0].answer(['home']);
    expect(screen.pins).toEqual(['away']);
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    expect(screen.pins).toEqual(['home']);
    expect(searches).toHaveLength(2);
    // The list is scored whichever way it came.
    expect(screen.scored).toEqual([['away'], ['home']]);
  });

  test('an older load that fails last takes nothing down', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    scope.loadVenuesAtLocation(AWAY.lat, AWAY.lng);
    await searches[1].answer(['away']);
    await searches[0].fail();
    expect(screen).toMatchObject({ pins: ['away'], failed: '' });
  });

  test('the newest load failing says so and shows no pins', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    await searches[0].fail();
    expect(screen).toMatchObject({ pins: [], loaded: true, failed: 'Venues are not loading right now. Try again in a moment.' });
  });
});

describe('the Nest looks at its places again once they are old', () => {
  const NEARBY_TTL_MS = 31 * 60 * 1000;
  const start = Date.now();
  let clock;
  beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(start); });
  afterEach(() => clock.mockRestore());
  const look = (scope) => lifted('refreshNearbyPlaces', { ...scope, NEARBY_TTL_MS, userLocation: HOME })();

  test('and leaves the pins of a committed search on the map', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    await searches[0].answer(['cafe']);
    scope.commitSearchPins(['pizza'], null, 'pizza');
    look(scope);
    expect(searches).toHaveLength(1);
    clock.mockReturnValue(start + NEARBY_TTL_MS);
    look(scope);
    look(scope);
    expect(searches.map((s) => s.where)).toEqual([at(HOME), at(HOME)]);
    await searches[1].answer(['bar']);
    expect(screen).toMatchObject({ nearby: ['bar'], pins: ['pizza'], pinsFor: 'pizza' });
    expect(screen.scored).toEqual([['cafe'], ['bar']]);
  });

  test('the Nest is handed the look', () => {
    expect(APP).toMatch(/<NestNearby[^]*?onSeen=\{refreshNearbyPlaces\}/);
  });

  test('a look that fails keeps the places and is tried on the next one', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    await searches[0].answer(['cafe']);
    clock.mockReturnValue(start + NEARBY_TTL_MS);
    look(scope);
    await searches[1].fail();
    expect(screen).toMatchObject({ nearby: ['cafe'], failed: '' });
    look(scope);
    expect(searches).toHaveLength(3);
  });

  test('an answer for the last place does not land over a newer one', async () => {
    const { screen, searches, scope } = rig();
    scope.loadVenuesAtLocation(HOME.lat, HOME.lng);
    await searches[0].answer(['cafe']);
    clock.mockReturnValue(start + NEARBY_TTL_MS);
    look(scope);
    scope.loadVenuesAtLocation(AWAY.lat, AWAY.lng);
    await searches[2].answer(['away']);
    await searches[1].answer(['late']);
    expect(screen.nearby).toEqual(['away']);
  });
});

describe('a search committed while the map was still finding the person', () => {
  test('keeps its pins when the nearby load and the position land', async () => {
    const { screen, searches, positions, scope } = rig({ saved: HOME });
    scope.requestUserLocation();
    scope.commitSearchPins(['pizza'], null, 'pizza');
    await searches[0].answer(['home']);
    positions[0].lands(AWAY);
    expect(searches).toHaveLength(1);
    expect(screen).toMatchObject({ pins: ['pizza'], pinsFor: 'pizza', loaded: true, here: AWAY, finding: false });
  });

  test('keeps its pins, with nothing said about the map, when the position fails', () => {
    const { screen, searches, positions, scope } = rig();
    scope.requestUserLocation();
    scope.commitSearchPins(['pizza'], null, 'pizza');
    positions[0].fails(3);
    expect(searches).toHaveLength(0);
    expect(screen).toMatchObject({ pins: ['pizza'], notice: '' });
  });

  test('keeps its pins when Location was being switched on', () => {
    const { screen, searches, positions, scope } = rig();
    lifted('toggleLocation', scope)(true);
    scope.commitSearchPins(['pizza'], null, 'pizza');
    positions[0].lands(AWAY);
    expect(searches).toHaveLength(0);
    expect(screen).toMatchObject({ pins: ['pizza'], here: AWAY });
  });

  test('gives way to the crosshair tapped after it', async () => {
    const { screen, searches, positions, scope } = rig({ saved: HOME });
    scope.commitSearchPins(['pizza'], null, 'pizza');
    scope.requestUserLocation(true);
    positions[0].lands(AWAY);
    await searches[0].answer(['away']);
    expect(screen).toMatchObject({ pins: ['away'], pinsFor: '', here: AWAY });
  });
});

describe('a fresh position that does not come', () => {
  test('goes back to the last known place and says which it is', async () => {
    const { screen, searches, positions, scope } = rig({ saved: HOME });
    scope.requestUserLocation(true);
    positions[0].fails(3);
    expect(searches.map((s) => s.where)).toEqual([at(HOME)]);
    expect(screen.here).toEqual(HOME);
    expect(screen.notice).toBe('Could not get your location just now, so this is around where you were last.');
  });

  test('refused by the device, it says where to turn it on', () => {
    const { screen, positions, scope } = rig({ saved: HOME });
    scope.requestUserLocation(true);
    positions[0].fails(1);
    expect(screen.notice).toMatch(/around where you were last\. Turn it on in Settings/);
  });

  test('with no place known, it shows the stand-in city and says that', () => {
    const { screen, searches, positions, scope } = rig();
    scope.requestUserLocation(true);
    positions[0].fails(3);
    expect(searches.map((s) => s.where)).toEqual([at(CITY)]);
    expect(screen.here).toBe(null);
    expect(screen.notice).toMatch(/this is Philadelphia/);
  });
});

test('switching Location on shows the wait until the device answers or it is switched off', () => {
  const { screen, positions, scope } = rig();
  const toggle = lifted('toggleLocation', scope);
  toggle(true);
  expect(screen.finding).toBe(true);
  positions[0].lands(AWAY);
  expect(screen).toMatchObject({ finding: false, here: AWAY });
  toggle(true);
  positions[1].fails(3);
  expect(screen.finding).toBe(false);
  toggle(true);
  toggle(false);
  // An answer to a request from before the switch-off is dropped.
  positions[2].lands(AWAY);
  expect(screen).toMatchObject({ finding: false, here: null });
});

test('with Location off in Flock, clearing a search or tapping All asks the device for nothing', () => {
  const { screen, searches, positions, scope } = rig({ enabled: false });
  scope.requestUserLocation(false);
  scope.requestUserLocation(true);
  expect(positions).toHaveLength(0);
  expect(searches).toHaveLength(0);
  expect(screen.finding).toBe(false);
});

test('pins are built with the scores in hand when the answer lands', () => {
  const crowdPredictionsRef = { current: {} };
  const pins = lifted('venuesToMapPins', { crowdPredictionsRef, categorizeVenue: () => 'Food' });
  crowdPredictionsRef.current = { a: { score: 61, label: 'Busy' } };
  expect(pins([{ place_id: 'a', name: 'A', utcOffsetMinutes: -300 }])[0]).toMatchObject({ crowd: 61, crowdLabel: 'Busy', utcOffsetMinutes: -300 });
});

test("a venue owner's map keeps its pins when the nearby load lands after it", async () => {
  const { screen, searches, positions, scope } = rig({ saved: HOME });
  scope.requestUserLocation();
  const venue = { place_id: 'mine', name: 'Mine', location: { latitude: 1, longitude: 2 } };
  const opening = lifted('loadVenueMap', {
    ...scope,
    venueProfile: { google_place_id: 'mine' },
    setVenueMapState: () => {},
    setOwnerVenueZone: () => {},
    getVenueDetails: async () => ({ venue }),
    servedReason: () => '',
  })();
  await flush();
  await searches[1].answer([{ place_id: 'next-door' }]);
  await opening;
  await searches[0].answer([{ place_id: 'home' }]);
  positions[0].lands(AWAY);
  expect(screen.pins.map((v) => v.place_id)).toEqual(['mine', 'next-door']);
  expect(searches).toHaveLength(2);
});

describe('crowd scores for a list that arrives again while they are being fetched', () => {
  function scorer() {
    const asks = [];
    const scores = { current: {} };
    const ask = lifted('requestCrowdScores', {
      CROWD_SCORE_TTL_MS: 30 * 60 * 1000,
      forecastLockedAtRef: { current: 0 },
      crowdPredictionsRef: scores,
      crowdBatchOutRef: { current: new Set() },
      setCrowdPredictions: (next) => { scores.current = next(scores.current); },
      console: { error: () => {} },
      getCrowdBatch: (payload) => new Promise((resolve, reject) => {
        asks.push({
          ids: payload.map((v) => v.place_id),
          lands: async (predictions) => { resolve({ predictions }); await flush(); },
          fails: async () => { reject(new Error('down')); await flush(); },
        });
      }),
    });
    return { ask, asks };
  }
  const place = (id) => ({ place_id: id, name: id });

  test('places a request is already out for are not sent a second time', () => {
    const { ask, asks } = scorer();
    ask([place('a'), place('b')]);
    ask([place('a'), place('b'), place('c')]);
    expect(asks.map((a) => a.ids)).toEqual([['a', 'b'], ['c']]);
  });

  test('a request that fails leaves its places free to be asked for again', async () => {
    const { ask, asks } = scorer();
    ask([place('a')]);
    await asks[0].fails();
    ask([place('a')]);
    expect(asks.map((a) => a.ids)).toEqual([['a'], ['a']]);
  });

  test('scores that landed are fresh, so the same list asks for nothing', async () => {
    const { ask, asks } = scorer();
    ask([place('a')]);
    await asks[0].lands([{ placeId: 'a', score: 40 }]);
    ask([place('a')]);
    expect(asks).toHaveLength(1);
  });
});
