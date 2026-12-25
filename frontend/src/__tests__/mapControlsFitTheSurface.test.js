/**
 * Discover's map is the flex remainder under a search bar, whatever banners happen to be
 * up, and the filter row, and it has no floor.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, waitFor, act, screen } = require('@testing-library/react');

process.env.REACT_APP_MAPTILER_KEY = 'test-maptiler-key';

jest.mock('../context/ThemeContext', () => ({ useTheme: () => ({ isDark: false }) }));
jest.mock('../services/userSettings', () => ({ queueSync: () => {} }));

const mockMaps = [];
const mockEngine = { gate: null, refuses: false };
jest.mock('../components/map/mapEngine', () => {
  class FakeMap {
    constructor(options) {
      if (mockEngine.refuses) throw new Error('no drawing surface');
      this.container = options.container;
      this.handlers = {};
      this.sources = {};
      this.layers = {};
      mockMaps.push(this);
    }
    on(evt, fn) { (this.handlers[evt] = this.handlers[evt] || []).push(fn); return this; }
    fire(evt) { (this.handlers[evt] || []).forEach((fn) => fn()); }
    getStyle() { return { layers: [] }; }
    addSource(id) { this.sources[id] = { setData() {} }; }
    getSource(id) { return this.sources[id]; }
    addLayer(layer) { this.layers[layer.id] = layer; }
    getLayer(id) { return this.layers[id]; }
    // As MapLibre does: the credit goes in a corner of the map's own box.
    addControl() {
      const corner = this.container.ownerDocument.createElement('div');
      corner.className = 'maplibregl-ctrl-bottom-left';
      corner.innerHTML = '<a href="#credit">Map credit</a>';
      this.container.appendChild(corner);
    }
    getZoom() { return 12; }
    resize() {}
    remove() {}
  }
  const lib = { Map: FakeMap, Marker: class {}, AttributionControl: class {}, LngLatBounds: class {} };
  const engine = { kind: 'sdk', lib, Map: FakeMap, options: {}, locateByIp: null };
  return {
    __esModule: true,
    loadMapEngine: () => (mockEngine.gate ? mockEngine.gate.then(() => engine) : Promise.resolve(engine)),
  };
});

const MapLibreMapView = require('../components/map/MapLibreMapView').default;

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8'
).replace(/\r\n/g, '\n');

/** `const NAME = 80 + 44 + 8;` -> 132 */
const constant = (name) => {
  const m = SRC.match(new RegExp(`const ${name} = ([^;]+);`));
  expect(m).toBeTruthy();
  // Only sums of plain numbers, so this evaluates nothing it did not read.
  const terms = m[1].split('+').map((t) => t.trim());
  expect(terms.every((t) => /^\d+$/.test(t))).toBe(true);
  return { total: terms.reduce((a, t) => a + Number(t), 0), terms: terms.map(Number) };
};

/** The `bottom: 'NNNpx'` on the block that follows a marker. */
const bottomAfter = (marker) => {
  const at = SRC.indexOf(marker);
  expect(at).toBeGreaterThan(-1);
  const m = SRC.slice(at).match(/bottom: '(\d+)px'/);
  expect(m).toBeTruthy();
  return Number(m[1]);
};

describe('every control is withheld when it would be clipped', () => {
  test('an unmeasured surface still draws everything, and a measured one only what fits', () => {
    /* The first paint happens before the observer fires, and on a platform with no
       ResizeObserver it never fires at all. */
    const line = SRC.match(/\n\s*const roomFor = [^;\n]+;/);
    expect(line).toBeTruthy();
    const roomAt = (surfaceHeight, mapReady = true) => new Function('surfaceHeight', 'mapReady', `${line[0]}\nreturn roomFor;`)(surfaceHeight, mapReady);
    for (const name of ['FITS_MY_LOCATION', 'FITS_SATELLITE', 'FITS_ZOOM']) {
      const { total } = constant(name);
      expect(roomAt(null)(total)).toBe(true);
      expect(roomAt(total)(total)).toBe(true);
      expect(roomAt(total - 1)(total)).toBe(false);
      expect(roomAt(null, false)(total)).toBe(false);
    }
  });

  test.each([
    ['FITS_MY_LOCATION', '{/* My Location button', 44],
    ['FITS_SATELLITE', '{/* Map / Satellite toggle', 44],
    // Two 40px buttons with a 1px rule between them.
    ['FITS_ZOOM', '{/* Zoom controls */}', 81],
  ])('%s is the control\'s own offset plus its own height', (name, marker, height) => {
    const { total, terms } = constant(name);
    const bottom = bottomAfter(marker);
    expect(terms[0]).toBe(bottom);
    expect(terms[1]).toBe(height);
    // Whatever margin is chosen, the control must clear the top edge.
    expect(total).toBeGreaterThan(bottom + height);
  });

  test('a 131px surface hides the two that did not fit', () => {
    // My Location needs 132 and does not
    // fit either, which is the honest answer at that height: none of them do.
    const measured = 131;
    for (const name of ['FITS_MY_LOCATION', 'FITS_SATELLITE', 'FITS_ZOOM']) {
      expect(constant(name).total).toBeGreaterThan(measured);
    }
  });

  test('a normal Discover surface still shows all three', () => {
    // 390x844 less a search bar, the filter row and the tab bar leaves ~480.
    const ordinary = 480;
    for (const name of ['FITS_MY_LOCATION', 'FITS_SATELLITE', 'FITS_ZOOM']) {
      expect(constant(name).total).toBeLessThan(ordinary);
    }
  });
});

describe('what the map offers on the screen', () => {
  const ALL = ['My Location', 'Zoom in', 'Zoom out', 'Switch to satellite view'];
  const offered = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent);
  const view = () => (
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
      locationAllowed={false}
    />
  );

  let observers;
  let realObserver;
  beforeEach(() => {
    mockMaps.length = 0;
    mockEngine.gate = null;
    mockEngine.refuses = false;
    observers = [];
    realObserver = window.ResizeObserver;
    window.ResizeObserver = class {
      constructor(report) { this.report = report; observers.push(this); }
      observe() {}
      disconnect() {}
    };
  });
  afterEach(() => { window.ResizeObserver = realObserver; });
  const measured = (height) => act(() => { observers.forEach((o) => o.report([{ contentRect: { height } }])); });

  test('an open map offers each control only where it fits', async () => {
    const { unmount } = render(view());
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    act(() => { mockMaps[0].fire('load'); });
    measured(480);
    expect(offered()).toEqual(ALL);
    measured(272);
    expect(offered()).toEqual(['My Location', 'Switch to satellite view']);
    measured(131);
    expect(offered()).toEqual([]);
    unmount();
  });

  // The surface is measured once the engine has built the map, and a cover is up until it opens.
  test('nothing is offered before the map opens', async () => {
    let arrive;
    mockEngine.gate = new Promise((resolve) => { arrive = resolve; });
    const { unmount } = render(view());
    expect(offered()).toEqual([]);
    await act(async () => { arrive(); });
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    expect(offered()).toEqual([]);
    act(() => { mockMaps[0].fire('load'); });
    expect(offered()).toEqual(ALL);
    unmount();
  });

  test('the map credit comes after every control in the tab order', async () => {
    const { unmount } = render(view());
    await waitFor(() => expect(mockMaps).toHaveLength(1));
    act(() => { mockMaps[0].fire('load'); });
    const beforeCredit = () => screen.getAllByRole('button').map((b) => (
      (b.compareDocumentPosition(screen.getByRole('link', { name: 'Map credit' })) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ));
    expect(beforeCredit()).toEqual([true, true, true, true]);
    // Controls that come back after a short spell are drawn after the credit was moved, too.
    measured(131);
    measured(480);
    expect(beforeCredit()).toEqual([true, true, true, true]);
    unmount();
  });

  test('a map that could not start offers its reload and nothing under the panel', async () => {
    mockEngine.refuses = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { unmount } = render(view());
    await screen.findByText('The map could not load. Search still works.');
    expect(offered()).toEqual(['Reload the map']);
    warn.mockRestore();
    unmount();
  });
});
