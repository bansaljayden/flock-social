/**
 * Fix: every venue list goes through requestCrowdScores, and a sync effect writes
 * resolved scores back into the pin list.
 */

const fs = require('fs');
const path = require('path');
const { liftCallback } = require('./helpers/liftSource.cjs');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
// Defect 1 below is App.js's: the venue list, the batch scorer and the write-back effect
// all still live there, because FlockAppInner owns that state.
const MAP = fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8');
function codeOnly(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

// The source is a parameter now that the map is a second file.
function region(startMarker, endMarker, source = APP) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}


describe('first-load heat', () => {
  it('search paths go through the same scorer (cache hit included)', async () => {
    const venues = [{ place_id: 'p1', name: 'Hoppers' }];
    const set = () => {};
    const scope = {
      useCallback: (fn) => fn,
      venueQueryRef: { current: 'tacos' },
      venueSearchSeqRef: { current: 0 },
      venueSearchAbortRef: { current: null },
      pendingPinsCommitRef: { current: null },
      searchResultsOpenRef: { current: false },
      searchCacheRef: { current: { 'tacos|': { data: venues, timestamp: Date.now() } } },
      enhanceQuery: (q) => q,
      userLocation: null,
      showToast: set,
      commitSearchPins: set,
      setVenueSearching: set,
      setVenueResults: set,
      setVenueResultsFor: set,
      setVenueLoadError: set,
      setShowSearchDropdown: set,
      searchVenues: jest.fn(),
      requestCrowdScores: jest.fn(),
    };
    const source = `${liftCallback(APP, 'doVenueSearch')}\nreturn doVenueSearch;`;
    const search = new Function(...Object.keys(scope), source)(...Object.values(scope));
    await search('tacos');
    expect(scope.searchVenues).not.toHaveBeenCalled();
    expect(scope.requestCrowdScores).toHaveBeenCalledWith(venues);

    const fresh = [{ place_id: 'p2', name: 'Slice' }];
    scope.venueQueryRef.current = 'pizza';
    scope.searchVenues.mockResolvedValue({ venues: fresh });
    await search('pizza');
    expect(scope.searchVenues).toHaveBeenCalledTimes(1);
    expect(scope.requestCrowdScores).toHaveBeenLastCalledWith(fresh);
  });

  it('scoring is one batch call per list, never one call per pin', () => {
    const scorer = codeOnly(region('const requestCrowdScores = useCallback', 'const venuesToMapPins = useCallback('));
    expect(scorer).toContain('getCrowdBatch(');
    expect(scorer).not.toContain('getCrowdPrediction(');
    // And it dedupes against scores already in hand instead of re-asking.
    expect(scorer).toContain('crowdPredictionsRef.current');
  });

  it('resolved scores are written back into the pin list the map reads', () => {
    // Without this effect the heatmap stayed empty until a SECOND search
    // rebuilt the list. Guarded against looping: unchanged returns prev.
    const sync = codeOnly(region('// Write freshly landed batch scores back into the pin list', 'const requestUserLocation = useCallback('));
    expect(sync).toContain('setAllVenues(prev');
    expect(sync).toContain('return changed ? next : prev;');
    expect(sync).toContain('}, [crowdPredictions]);');
  });
});


describe('heat paint', () => {
  const paint = region('const VENUE_HEAT_PAINT = {', '\n};', MAP);
  const paintCode = codeOnly(paint);

  it('the heat hands over to the pins at street zoom', () => {
    const m = paintCode.match(/'heatmap-opacity': \['interpolate', \['linear'\], \['zoom'\],([^\]]+)\]/);
    expect(m).not.toBeNull();
    const stops = m[1].split(',').map((s) => parseFloat(s.trim()));
    const opacities = stops.filter((_, i) => i % 2 === 1);
    expect(opacities[0]).toBeGreaterThan(0.5);
    expect(opacities[opacities.length - 1]).toBe(0);
    for (let i = 1; i < opacities.length; i++) expect(opacities[i]).toBeLessThan(opacities[i - 1]);
  });

  it('weights stay the real crowd score', () => {
    expect(paintCode).toContain("'heatmap-weight': ['coalesce', ['get', 'weight'], 0.5]");
    // Features carry score/100 and exist ONLY for venues with a real score —
    // both places that build them gate on typeof crowd === 'number'.
    expect(MAP).toContain('properties: { weight: v.crowd / 100 }');
    const gates = MAP.match(/typeof v\.crowd === 'number'/g) || [];
    expect(gates.length).toBeGreaterThanOrEqual(2);
  });

  /* MapLibre's kernel is exp(-4.5 d^2) / sqrt(2 pi) for a distance d in radii. */
  it('heat shows past the edge of the pin standing on it, and a packed place far more than a quiet one', () => {
    const nums = (prop) => paintCode.match(new RegExp(`'${prop}': \\['interpolate', [^z]*\\['zoom'\\],([^\\]]+)\\]`))[1]
      .split(',').map((n) => parseFloat(n)).filter(Number.isFinite);
    const at = (stops, x, base = 1) => {
      for (let i = 0; i + 3 < stops.length; i += 2) {
        const [x0, y0, x1, y1] = stops.slice(i, i + 4);
        if (x <= x1) {
          const span = x1 - x0;
          const t = base === 1 ? (x - x0) / span : (base ** (x - x0) - 1) / (base ** span - 1);
          return y0 + (y1 - y0) * Math.max(0, t);
        }
      }
      return stops[stops.length - 1];
    };
    const ramp = [...paintCode.matchAll(/([\d.]+),\s*'rgba\(\d+, \d+, \d+, ([\d.]+)\)'/g)]
      .flatMap((m) => [parseFloat(m[1]), parseFloat(m[2])]);
    const radius = nums('heatmap-radius');
    const intensity = nums('heatmap-intensity');
    const opacity = nums('heatmap-opacity');
    const pinPx = (z) => 48 * Math.min(1, 0.74 + Math.max(0, z - 12) * (0.26 / 2.5));
    const seen = (score, z) => {
      const d = (pinPx(z) / 2 + 2) / at(radius, z, 1.75);
      const density = (score / 100) * at(intensity, z) * Math.exp(-4.5 * d * d) / Math.sqrt(2 * Math.PI);
      return at(ramp, Math.min(1, density)) * at(opacity, z);
    };
    for (const z of [12, 13, 14]) {
      expect(seen(10, z)).toBeGreaterThan(0.1);
      expect(seen(46, z)).toBeGreaterThan(0.25);
      expect(seen(90, z)).toBeGreaterThan(seen(10, z) * 2);
    }
  });
});


describe('pin overlaps', () => {
  // The end anchor is the component below it.
  const hide = codeOnly(region('function setPinHidden(', '\nconst MapLibreMapView = React.memo(', MAP));
  const mapCode = codeOnly(MAP);
  it('the active venue, then the owner, then the busier place keeps the spot', () => {
    const pri = codeOnly(region('function pinPriority(', '\nfunction resolvePinOverlaps(', MAP));
    const act = pri.indexOf('act(bv) - act(av)');
    const own = pri.indexOf('own(bv) - own(av)');
    const crowd = pri.indexOf('crowd(bv) - crowd(av)');
    expect(act).toBeGreaterThan(-1);
    expect(own).toBeGreaterThan(act);
    expect(crowd).toBeGreaterThan(own);
    expect(pri).toContain('.localeCompare(');
  });

  it('a covered pin fades through the marker, stops taking taps, and leaves the tree; the survivor counts it', () => {
    expect(hide).toContain("marker.setOpacity('0')");
    expect(hide).toContain("marker.setOpacity('1')");
    expect(hide).toContain("el.style.pointerEvents = 'none'");
    expect(hide).toContain("el.setAttribute('aria-hidden', 'true')");
    expect(hide).toContain("badge.className = 'mlb-cluster-badge'");
    expect(hide).toContain('const text = `+${behind}`;');
    expect(MAP).toContain('.mlb-cluster-badge {');
    expect(MAP).toContain('.mlb-venue-marker { user-select: none; -webkit-user-select: none; transition: opacity 0.16s ease; }');
  });

  it('runs after markers are built, throttled while the map moves, and once more when it settles', () => {
    expect(mapCode).toContain('if (overlapPassRef.current) overlapPassRef.current();');
    expect(mapCode).toContain("map.on('move', scheduleOverlapPass);");
    expect(mapCode).toContain("map.on('moveend', overlapPass);");
    expect(mapCode).toContain('window.requestAnimationFrame(overlapPass)');
    expect(mapCode).toContain('PIN_OVERLAP_MIN_INTERVAL_MS - (performance.now() - lastOverlapAt)');
  });
});

describe('pin size and anchor', () => {
  it('the label and the owner chip sit outside the box MapLibre anchors', () => {
    const scope = {
      useCallback: (fn) => fn,
      PIN_PX: 48,
      PIN_ACTIVE_PX: 58,
      photoCacheRef: { current: {} },
      photoKey: () => 'photo',
      paintPhoto: () => {},
      buildPinSvg: () => '<svg></svg>',
      buildDiscSvg: () => '<svg></svg>',
      glyphCategoryFor: () => 'Food',
      starSvgString: () => '<svg></svg>',
      escapeHtml: (text) => String(text),
    };
    const source = `${liftCallback(MAP.replace(/\r\n/g, '\n'), 'buildMarkerEl')}\nreturn buildMarkerEl;`;
    const el = new Function(...Object.keys(scope), source)(...Object.values(scope))({ id: 1, name: 'Hoppers', rating: 4.5 }, false);
    const [pin, under] = el.children;
    expect(pin.className).toBe('mlb-marker-inner');
    expect(under.className).toBe('mlb-marker-under');
    expect(under.querySelector('.mlb-marker-label .mlb-label-name').textContent).toBe('Hoppers');
    expect(under.querySelector('.mlb-marker-label .mlb-label-rating').textContent.trim()).toBe('4.5');
  });
});
