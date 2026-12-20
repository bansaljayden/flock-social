/** A photo pin is ringed while its place is open and plain again after, and the map stays where it
 *  is when the same places come back in another order. */
const React = require('react');
const { render, waitFor, act } = require('@testing-library/react');

process.env.REACT_APP_MAPTILER_KEY = 'test-maptiler-key';

jest.mock('../context/ThemeContext', () => ({ useTheme: () => ({ isDark: false }) }));
jest.mock('../services/userSettings', () => ({ queueSync: () => {} }));

const mockMaps = [];
const mockMarkers = [];
jest.mock('../components/map/mapEngine', () => {
  class FakeSource { setData(d) { this.data = d; } }
  class FakeMap {
    constructor() {
      this.handlers = {};
      this.sources = {};
      this.layers = {};
      this.fits = 0;
      mockMaps.push(this);
    }
    on(evt, fn) { (this.handlers[evt] = this.handlers[evt] || []).push(fn); return this; }
    once() { return this; }
    fire(evt, e) { (this.handlers[evt] || []).forEach((fn) => fn(e)); }
    setStyle() {}
    getStyle() { return { layers: [] }; }
    addSource(id) { this.sources[id] = new FakeSource(); }
    getSource(id) { return this.sources[id]; }
    addLayer(layer) { this.layers[layer.id] = layer; }
    getLayer(id) { return this.layers[id]; }
    addControl() {}
    getZoom() { return 12; }
    getCenter() { return { lng: 0, lat: 0 }; }
    project([lng, lat]) { return { x: lng * 1000, y: lat * 1000 }; }
    fitBounds() { this.fits += 1; }
    resize() {}
    jumpTo() {}
    flyTo() {}
    remove() {}
  }
  class FakeMarker {
    constructor(opts) { this.el = opts.element; mockMarkers.push(this); }
    setLngLat() { return this; }
    addTo() { return this; }
    remove() { this.gone = true; }
    setOpacity() { return this; }
  }
  class FakeBounds { extend() { return this; } }
  const lib = { Map: FakeMap, Marker: FakeMarker, AttributionControl: class {}, LngLatBounds: FakeBounds };
  return { __esModule: true, loadMapEngine: () => Promise.resolve({ kind: 'sdk', lib, Map: FakeMap, options: {}, locateByIp: null }) };
});

const MapLibreMapView = require('../components/map/MapLibreMapView').default;

const place = (id, over = {}) => ({
  id, place_id: id, name: `Place ${id}`, types: ['bar'], category: 'Nightlife', crowd: 40,
  location: { latitude: 40 + id.charCodeAt(0) / 100, longitude: -75 - id.charCodeAt(0) / 100 }, ...over,
});
const WITH_PHOTO = place('A', { photo_url: '/photo/A' });
const ALSO = place('B', { photo_url: '/photo/B' });
const NO_PHOTO = place('C');

const view = (props = {}) => (
  <MapLibreMapView
    venues={[WITH_PHOTO, ALSO, NO_PHOTO]}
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
    {...props}
  />
);

const inner = (id) => [...mockMarkers].reverse()
  .find((m) => !m.gone && m.el.getAttribute('aria-label').startsWith(`Place ${id}`)).el.querySelector('.mlb-marker-inner');
const picture = (id) => inner(id).style.backgroundImage;
const PLAIN = /pin:#f1ede0:/;
const RINGED = /pin:#2d5a87:/;

const loads = [];
const photosArrive = async () => {
  while (loads.length) {
    const img = loads.shift();
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { img.onload(); await Promise.resolve(); });
  }
};
const RealImage = global.Image;
beforeEach(() => {
  mockMaps.length = 0;
  mockMarkers.length = 0;
  loads.length = 0;
  global.Image = class {
    constructor() { this.width = 400; this.height = 300; }
    set src(url) { this.url = url; loads.push(this); }
  };
  // The first fill is the ring, so the drawn picture is named after it.
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function context() {
    const canvas = this;
    return {
      scale() {}, beginPath() {}, arc() {}, clip() {},
      fill() { canvas.ring = this.fillStyle; },
      drawImage(img) { canvas.from = img.url; },
    };
  });
  jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function url() { return `pin:${this.ring}:${this.from}`; });
});
afterEach(() => { global.Image = RealImage; jest.restoreAllMocks(); });

const open = async (props) => {
  const shown = render(view(props));
  await waitFor(() => expect(mockMaps).toHaveLength(1));
  act(() => { mockMaps[0].fire('load'); });
  return shown;
};

test('opening a place rings its photo, and closing it takes the ring off', async () => {
  const { rerender } = await open();
  await photosArrive();
  expect(picture('A')).toMatch(PLAIN);
  rerender(view({ activeVenue: WITH_PHOTO }));
  await photosArrive();
  expect(picture('A')).toMatch(RINGED);
  expect(picture('B')).toMatch(PLAIN);
  rerender(view({ activeVenue: ALSO }));
  await photosArrive();
  expect(picture('A')).toMatch(PLAIN);
  expect(picture('B')).toMatch(RINGED);
  rerender(view({ activeVenue: null }));
  expect(picture('B')).toMatch(PLAIN);
});

test('a place opened again, or drawn again by a new list, is ringed only while it is open', async () => {
  const { rerender } = await open();
  await photosArrive();
  rerender(view({ activeVenue: WITH_PHOTO }));
  await photosArrive();
  rerender(view({ activeVenue: null }));
  rerender(view({ activeVenue: null, venues: [{ ...WITH_PHOTO, crowd: 70 }, ALSO] }));
  expect(picture('A')).toMatch(PLAIN);
  rerender(view({ activeVenue: WITH_PHOTO, venues: [{ ...WITH_PHOTO, crowd: 70 }, ALSO] }));
  expect(picture('A')).toMatch(RINGED);
  expect(loads).toHaveLength(0);
});

test('a photo that arrives after its place was opened or closed is drawn for what it is now', async () => {
  const { rerender } = await open();
  rerender(view({ activeVenue: WITH_PHOTO }));
  await photosArrive();
  expect(picture('A')).toMatch(RINGED);
  rerender(view({ activeVenue: ALSO }));
  rerender(view({ activeVenue: null }));
  await photosArrive();
  expect(picture('A')).toMatch(PLAIN);
  expect(picture('B')).toMatch(PLAIN);
});

test('a round pin still waiting for its photo stays round when its place is opened', async () => {
  const { rerender } = await open();
  const size = (id) => { const svg = inner(id).querySelector('svg'); return [svg.getAttribute('width'), svg.getAttribute('height')]; };
  rerender(view({ activeVenue: WITH_PHOTO }));
  expect(size('A')).toEqual(['58', '58']);
  rerender(view({ activeVenue: NO_PHOTO }));
  expect(size('A')).toEqual(['48', '48']);
  expect(size('C')).toEqual(['58', '77']);
});

test('the same places in another order do not move the map', async () => {
  const { rerender } = await open();
  expect(mockMaps[0].fits).toBe(1);
  rerender(view({ venues: [NO_PHOTO, WITH_PHOTO, ALSO] }));
  expect(mockMaps[0].fits).toBe(1);
  rerender(view({ venues: [NO_PHOTO, WITH_PHOTO, place('D')] }));
  expect(mockMaps[0].fits).toBe(2);
});
