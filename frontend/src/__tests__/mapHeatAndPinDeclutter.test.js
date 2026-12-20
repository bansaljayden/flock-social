/**
 * Fix: every venue list goes through requestCrowdScores, and a sync effect writes
 * resolved scores back into the pin list.
 */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
// Defect 1 below is App.js's: the venue list, the batch scorer and the write-back effect
// all still live there, because FlockAppInner owns that state.
const MAP = fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8');
// Both at once, for the negatives only: a pin displacement scheme that came
// back is a regression wherever it is written.
const BOTH = `${APP}\n${MAP}`;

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
  const loadFn = region('const loadVenuesAtLocation = useCallback', 'const requestUserLocation');
  const loadCode = codeOnly(loadFn);

  it('the initial nearby load scores its venues on every path', () => {
    // Cache hit and fresh fetch, which are now the only two paths that produce venues at
    // all.
    const calls = loadCode.match(/requestCrowdScores\(/g) || [];
    expect(calls.length).toBe(2);
  });

  it('search paths go through the same scorer (cache hit included)', () => {
    const searchFn = codeOnly(region('const doVenueSearch = useCallback', 'const openVenueDetail'));
    const calls = searchFn.match(/requestCrowdScores\(/g) || [];
    expect(calls.length).toBe(2);
  });

  it('scoring is one batch call per list, never one call per pin', () => {
    const scorer = codeOnly(region('const requestCrowdScores = useCallback', '// Convert venues array to map pin format'));
    expect(scorer).toContain('getCrowdBatch(');
    expect(scorer).not.toContain('getCrowdPrediction(');
    // And it dedupes against scores already in hand instead of re-asking.
    expect(scorer).toContain('crowdPredictionsRef.current');
  });

  it('resolved scores are written back into the pin list the map reads', () => {
    // Without this effect the heatmap stayed empty until a SECOND search
    // rebuilt the list. Guarded against looping: unchanged returns prev.
    const sync = codeOnly(region('// Write freshly landed batch scores back into the pin list', '// Request user geolocation'));
    expect(sync).toContain('setAllVenues(prev');
    expect(sync).toContain('return changed ? next : prev;');
    expect(sync).toContain('}, [crowdPredictions]);');
  });
});


describe('heat paint', () => {
  const paint = region('const VENUE_HEAT_PAINT = {', '\n};', MAP);
  const paintCode = codeOnly(paint);

  it('radius and intensity follow zoom', () => {
    expect(paintCode).toContain("'heatmap-radius': ['interpolate', ['exponential', 1.75], ['zoom']");
    expect(paintCode).toContain("'heatmap-intensity': ['interpolate', ['linear'], ['zoom']");
  });

  it('the pixel radius grows with zoom, so the field stays on the ground instead of collapsing into the pin', () => {
    const m = paintCode.match(/'heatmap-radius': \['interpolate', \['exponential', 1\.75\], \['zoom'\],([^\]]+)\]/);
    expect(m).not.toBeNull();
    const stops = m[1].split(',').map((s) => parseFloat(s.trim()));
    const radii = stops.filter((_, i) => i % 2 === 1);
    for (let i = 1; i < radii.length; i++) expect(radii[i]).toBeGreaterThan(radii[i - 1]);
  });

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

  it('low scores render visibly cool instead of invisible', () => {
    // A color stop well below the old 0.1 floor keeps quiet venues on the map.
    const m = paintCode.match(/\['heatmap-density'\],\s*0,\s*'rgba\(0, 0, 0, 0\)',\s*([\d.]+),/);
    expect(m).not.toBeNull();
    expect(parseFloat(m[1])).toBeLessThan(0.1);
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
  const fn = codeOnly(region('function resolvePinOverlaps(', '\nfunction setPinHidden(', MAP));
  // The end anchor is the component below it.
  const hide = codeOnly(region('function setPinHidden(', '\nconst MapLibreMapView = React.memo(', MAP));
  const mapCode = codeOnly(MAP);
  const bothCode = codeOnly(BOTH);

  it('a pin is never moved off its venue: the resolver reads positions and writes none', () => {
    expect(fn).toContain('map.project([venue.location.longitude, venue.location.latitude])');
    expect(fn).not.toContain('setLngLat');
    expect(fn).not.toContain('unproject');
    expect(bothCode).not.toContain('GOLDEN_ANGLE');
    expect(bothCode).not.toContain('declutterMarkers');
  });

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

  it('every marker is positioned at subpixel precision, so pins glide instead of stepping', () => {
    const pinned = (MAP.match(/subpixelPositioning: true/g) || []).length;
    expect(pinned).toBeGreaterThanOrEqual(4);
    // The venue pin, the flock pin, the member pin and the viewer's own dot.
    expect(MAP).toContain("new ml.Marker({ element: el, anchor, subpixelPositioning: true })");
    expect(MAP).toContain("new mlMod.Marker({ element: el, anchor: 'center', subpixelPositioning: true })");
  });
});

describe('pin size and anchor', () => {
  it('size follows zoom continuously through one CSS variable, not three tiers on a transition', () => {
    const mapCode = codeOnly(MAP);
    expect(mapCode).toContain("container.style.setProperty('--pin-scale', scale.toFixed(3));");
    expect(MAP).toContain('.mlb-marker-inner { transform: scale(var(--pin-scale, 1)); }');
    expect(MAP).not.toContain('[data-zoom-tier="lo"] .mlb-marker-inner');
    expect(MAP).not.toContain('transition: transform 0.18s ease');
    // The curve: full size by 14.5, PIN_SCALE_MIN at 12 and below.
    expect(mapCode).toContain('const PIN_SCALE_MIN = 0.74;');
    expect(mapCode).toContain('const PIN_SCALE_FROM = 12;');
    expect(mapCode).toContain('const PIN_SCALE_TO = 14.5;');
  });

  it('scales about the point pinned to the coordinate', () => {
    expect(MAP).toContain("inner.style.transformOrigin = roundPin ? 'center center' : 'bottom center';");
    // The builder still draws full size; scale is a transform.
    const mapCode = codeOnly(MAP);
    expect(mapCode).toContain('const PIN_PX = 48;');
    expect(mapCode).toContain('const PIN_ACTIVE_PX = 58;');
    expect(mapCode).toContain('const PIN_OVERLAP_PX = PIN_PX + 2;');
    expect((mapCode.match(/const size = isActive \? PIN_ACTIVE_PX : PIN_PX;/g) || []).length).toBe(3);
    expect(mapCode).not.toContain('isActive ? 54 : 44');
  });

  it('the label and the owner chip sit outside the box MapLibre anchors', () => {
    const build = codeOnly(region('const buildMarkerEl = useCallback(', '\n  useEffect(() => {', MAP));
    expect(build).toContain("under.className = 'mlb-marker-under';");
    expect(build).toContain('under.appendChild(label);');
    expect(build).not.toContain('el.appendChild(label);');
    expect(MAP).toContain(".mlb-marker-under {");
    expect(MAP).toMatch(/\.mlb-marker-under \{\s*position: absolute;\s*top: 100%;/);
    expect(codeOnly(MAP)).toContain("(el.querySelector('.mlb-marker-under') || el).appendChild(chip);");
    const under = MAP.slice(MAP.indexOf('.mlb-marker-under {'), MAP.indexOf('.mlb-marker-under {') + 700);
    expect(under).toContain('width: max-content;');
  });

  it('a photo pin waits behind a disc, not a teardrop, so nothing jumps when the photo lands', () => {
    const build = codeOnly(region('const buildMarkerEl = useCallback(', '\n  useEffect(() => {', MAP));
    const photoBranch = build.slice(build.indexOf('} else if (venue.photo_url) {'), build.indexOf('} else {', build.indexOf('} else if (venue.photo_url) {')));
    expect(photoBranch).toContain('buildDiscSvg(isActive, glyphCategoryFor(venue.types))');
    expect(photoBranch).not.toContain('buildPinSvg(');
  });
});

describe('a pin carries no colour that could be read as a crowd', () => {
  it('a photo pin has a neutral edge, whatever kind of place it is', () => {
    const build = codeOnly(region('const buildMarkerEl = useCallback(', '\n  }, [buildPinSvg', MAP));
    expect(build).toContain("rgba(30,41,59,0.28)");
    expect(build).not.toMatch(/venue\.category/);
    expect(codeOnly(MAP)).not.toMatch(/categoryRingColor|mapPalette/);
  });
});
