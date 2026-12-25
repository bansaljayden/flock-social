/**
 * components/map/mapRecovery.js asks again for what a dropped connection left out of the map.
 * A map that never opened offers "Reload the map", and is built again when the connection returns.
 */
const React = require('react');
const { render, waitFor, act, fireEvent } = require('@testing-library/react');

process.env.REACT_APP_MAPTILER_KEY = 'test-maptiler-key';

jest.mock('../context/ThemeContext', () => ({ useTheme: () => ({ isDark: false }) }));
jest.mock('../services/userSettings', () => ({ queueSync: () => {} }));

const mockMaps = [];
const mockRefuseToStart = { times: 0 };
jest.mock('@maptiler/sdk', () => {
  class FakeSource {
    constructor(spec) { this.url = spec && spec.url; this.tiles = ['https://tiles/{z}/{x}/{y}']; this.asked = []; }
    setUrl(url) { this.asked.push(url); }
    setData(d) { this.data = d; }
  }
  class MapLibreBase { setStyle() { return this; } }
  class Map extends MapLibreBase {
    constructor(opts) {
      super();
      if (mockRefuseToStart.times > 0) { mockRefuseToStart.times -= 1; throw new Error('no drawing surface'); }
      this.handlers = {};
      this.sources = {};
      this.layers = {};
      this.refreshed = [];
      for (const [id, spec] of Object.entries((opts.style && opts.style.sources) || {})) this.sources[id] = new FakeSource(spec);
      mockMaps.push(this);
    }
    on(evt, fn) { (this.handlers[evt] = this.handlers[evt] || []).push(fn); return this; }
    once(evt, fn) { return this.on(evt, fn); }
    fire(evt, e) { (this.handlers[evt] || []).forEach((fn) => fn(e)); }
    getStyle() { return { layers: [] }; }
    isStyleLoaded() { return true; }
    addSource(id, spec) { this.sources[id] = new FakeSource(spec); }
    getSource(id) { return this.sources[id]; }
    addLayer(layer) { this.layers[layer.id] = layer; }
    getLayer(id) { return this.layers[id]; }
    refreshTiles(id, list) { this.refreshed.push([id, list]); }
    addControl() {}
    getZoom() { return 12; }
    project([lng, lat]) { return { x: lng * 1000, y: lat * 1000 }; }
    fitBounds() {}
    resize() {}
    remove() { this.removed = true; }
  }
  class Marker {
    setLngLat() { return this; }
    addTo() { return this; }
    remove() {}
    setOpacity() { return this; }
  }
  return {
    __esModule: true,
    Map, Marker, Popup: class {},
    LngLatBounds: class { extend() { return this; } },
    AttributionControl: class {},
    MapStyle: {}, MapStyleVariant: class {}, ReferenceMapStyle: class {},
    Language: { STYLE: 'style' },
    config: {},
    geolocation: { info: async () => null },
  };
});

const MapLibreMapView = require('../components/map/MapLibreMapView').default;
const { createMapRecovery } = require('../components/map/mapRecovery');

const FAILED = 'The map could not load. Search still works.';
const view = (over = {}) => (
  <MapLibreMapView
    venues={[]}
    filterCategory="All"
    userLocation={null}
    activeVenue={null}
    setActiveVenue={() => {}}
    openVenueDetail={() => {}}
    calcDistance={() => ''}
    resolveVenuePhoto={(u) => u}
    NO_LOCATION_VIEW={{ lat: 40, lng: -75, zoom: 11.5 }}
    initialCenter={{ lat: 40, lng: -75 }}
    followUser={false}
    locationAllowed={false}
    {...over}
  />
);

const dropped = new Error('Load failed');
const tile = (z, x, y) => ({ tileID: { canonical: { z, x, y } } });

let warn;
let realFetch;
beforeEach(() => {
  mockMaps.length = 0;
  mockRefuseToStart.times = 0;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  // The key check that a status-less error sets off: the key is fine.
  realFetch = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, status: 200 }));
});
afterEach(() => {
  warn.mockRestore();
  global.fetch = realFetch;
  jest.useRealTimers();
});

describe('asking again for what is missing', () => {
  const fakeMap = () => {
    const planet = { url: 'https://api/planet.json', tiles: ['https://tiles/{z}/{x}/{y}'], setUrl: jest.fn() };
    return {
      planet,
      getSource: jest.fn((id) => (id === 'planet' ? planet : undefined)),
      refreshTiles: jest.fn(),
      getSprite: jest.fn(() => [{ id: 'default', url: 'https://api/sprites/general/sprite' }]),
      setSprite: jest.fn(),
    };
  };

  test('a source that did not arrive is asked for after 2 seconds, then 5 while it keeps failing', () => {
    jest.useFakeTimers();
    const map = fakeMap();
    const recovery = createMapRecovery(map);
    recovery.missed({ sourceId: 'planet', error: dropped });
    jest.advanceTimersByTime(1999);
    expect(map.planet.setUrl).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(map.planet.setUrl).toHaveBeenCalledWith('https://api/planet.json');
    recovery.missed({ sourceId: 'planet', error: dropped });
    jest.advanceTimersByTime(4999);
    expect(map.planet.setUrl).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(map.planet.setUrl).toHaveBeenCalledTimes(2);
    // It arrived this time: nothing asks again.
    jest.advanceTimersByTime(120000);
    expect(map.planet.setUrl).toHaveBeenCalledTimes(2);
  });

  test('only the tiles that failed are asked for, once each', () => {
    jest.useFakeTimers();
    const map = fakeMap();
    const recovery = createMapRecovery(map);
    recovery.missed({ sourceId: 'planet', tile: tile(13, 2380, 3082), error: dropped });
    recovery.missed({ sourceId: 'planet', tile: tile(13, 2381, 3082), error: { status: 503 } });
    recovery.missed({ sourceId: 'planet', tile: tile(13, 2380, 3082), error: dropped });
    jest.advanceTimersByTime(2000);
    expect(map.refreshTiles.mock.calls).toEqual([['planet', [{ z: 13, x: 2380, y: 3082 }, { z: 13, x: 2381, y: 3082 }]]]);
    expect(map.planet.setUrl).not.toHaveBeenCalled();
  });

  test('a source that came back without its tile addresses is asked for whole', () => {
    const map = fakeMap();
    map.planet.tiles = undefined;
    const recovery = createMapRecovery(map);
    recovery.missed({ sourceId: 'planet', tile: tile(13, 1, 1), error: new TypeError('undefined') });
    recovery.askNow();
    expect(map.refreshTiles).not.toHaveBeenCalled();
    expect(map.planet.setUrl).toHaveBeenCalledTimes(1);
  });

  test('the icon sheet comes back too', () => {
    const map = fakeMap();
    const recovery = createMapRecovery(map);
    recovery.missed({ error: { status: 0, url: 'https://api/sprites/general/sprite@2x.json?key=k' } });
    recovery.askNow();
    expect(map.setSprite).toHaveBeenCalledWith('https://api/sprites/general/sprite');
  });

  test('a refusal and a missing file are left alone', () => {
    jest.useFakeTimers();
    const map = fakeMap();
    const recovery = createMapRecovery(map);
    [401, 403, 404].forEach((status) => recovery.missed({ sourceId: 'planet', error: { status } }));
    recovery.missed({ error: new Error('something the map said about a layer') });
    jest.advanceTimersByTime(120000);
    recovery.askNow();
    expect(map.planet.setUrl).not.toHaveBeenCalled();
  });

  test('once everything has arrived the next drop starts from the short wait again', () => {
    jest.useFakeTimers();
    const map = fakeMap();
    const recovery = createMapRecovery(map);
    recovery.missed({ sourceId: 'planet', error: dropped });
    jest.advanceTimersByTime(2000);
    recovery.settled();
    recovery.missed({ sourceId: 'planet', error: dropped });
    jest.advanceTimersByTime(2000);
    expect(map.planet.setUrl).toHaveBeenCalledTimes(2);
  });

  test('a style on its way in, or a source that is gone, throws nothing', () => {
    const map = fakeMap();
    map.planet.setUrl.mockImplementation(() => { throw new Error('Style is not done loading.'); });
    map.getSprite.mockImplementation(() => { throw new Error('Style is not done loading.'); });
    const recovery = createMapRecovery(map);
    recovery.missed({ sourceId: 'planet', error: dropped });
    recovery.missed({ sourceId: 'gone', error: dropped });
    recovery.missed({ sourceId: 'gone', tile: tile(1, 0, 0), error: dropped });
    recovery.missed({ error: { url: 'https://api/sprites/general/sprite.png' } });
    expect(() => recovery.askNow()).not.toThrow();
  });
});

describe('the map on the screen', () => {
  const built = async (over) => {
    const utils = render(view(over));
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    return { map: mockMaps[0], ...utils };
  };

  test('the connection coming back asks for the missing source at once', async () => {
    const { map, unmount } = await built();
    act(() => { map.fire('load'); });
    act(() => { map.fire('error', { sourceId: 'maptiler_planet', error: dropped }); });
    expect(map.sources.maptiler_planet.asked).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(map.sources.maptiler_planet.asked).toHaveLength(1);
    expect(map.sources.maptiler_planet.asked[0]).toContain('/tiles/v4/tiles.json');
    unmount();
  });

  test('so does coming back to Discover, and a hidden map waits for that', async () => {
    const { map, rerender, unmount } = await built();
    act(() => { map.fire('load'); });
    rerender(view({ mapVisible: false }));
    act(() => { map.fire('error', { sourceId: 'maptiler_planet', tile: tile(13, 1, 2), error: dropped }); });
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(map.refreshed).toHaveLength(0);
    rerender(view({ mapVisible: true }));
    expect(map.refreshed).toEqual([['maptiler_planet', [{ z: 13, x: 1, y: 2 }]]]);
    unmount();
  });

  test('a refused key stops the asking', async () => {
    const { map, unmount } = await built();
    act(() => { map.fire('load'); });
    act(() => { map.fire('error', { sourceId: 'maptiler_planet', error: dropped }); });
    act(() => { map.fire('error', { sourceId: 'maptiler_planet', error: { status: 403, message: 'Forbidden' } }); });
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(map.sources.maptiler_planet.asked).toHaveLength(0);
    unmount();
  });

  test('a map that could not start offers Reload the map, which builds a new one', async () => {
    mockRefuseToStart.times = 1;
    const { findByText, getByRole, queryByText, unmount } = render(view());
    await findByText(FAILED);
    fireEvent.click(getByRole('button', { name: 'Reload the map' }));
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    act(() => { mockMaps[0].fire('load'); });
    expect(queryByText(FAILED)).toBeNull();
    unmount();
  });

  test("the owner's map, which has no search beside it, does not mention one", async () => {
    mockRefuseToStart.times = 1;
    const { findByText, getByRole, queryByText, unmount } = render(view({ ownerPlaceId: 'mine' }));
    await findByText('The map could not load.');
    expect(queryByText(FAILED)).toBeNull();
    expect(getByRole('button', { name: 'Reload the map' })).toBeTruthy();
    unmount();
  });

  test('it is also built again by itself when the connection returns', async () => {
    mockRefuseToStart.times = 1;
    const { findByText, queryByText, unmount } = render(view());
    await findByText(FAILED);
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    act(() => { mockMaps[0].fire('load'); });
    expect(queryByText(FAILED)).toBeNull();
    unmount();
  });

  test('the old map is let go before the new one is built', async () => {
    const { map, getByRole, unmount } = await built();
    act(() => { map.fire('error', { error: { status: 403, message: 'Forbidden' } }); });
    fireEvent.click(getByRole('button', { name: 'Reload the map' }));
    await waitFor(() => expect(mockMaps).toHaveLength(2));
    expect(map.removed).toBe(true);
    unmount();
  });

  test("a map that opens late still carries Google's mark for its pins", async () => {
    const later = [];
    const realSetTimeout = window.setTimeout;
    const spy = jest.spyOn(window, 'setTimeout').mockImplementation((fn, ms, ...rest) => {
      if (ms === 12000) { later.push(fn); return 0; }
      return realSetTimeout(fn, ms, ...rest);
    });
    try {
      const { map, queryByText, container, unmount } = await built({ venues: [{ place_id: 'p1', name: 'Copper Finch' }] });
      expect(later).toHaveLength(1);
      act(() => { later[0](); });
      expect(queryByText(FAILED)).toBeTruthy();
      act(() => { map.fire('load'); });
      expect(queryByText(FAILED)).toBeNull();
      expect(container.textContent).toContain('Google Maps');
      unmount();
    } finally {
      spy.mockRestore();
    }
  });
});
