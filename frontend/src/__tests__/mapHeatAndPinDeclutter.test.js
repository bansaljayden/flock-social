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
  it('scoring is one batch call per list, never one call per pin', () => {
    const scorer = codeOnly(region('const requestCrowdScores = useCallback', '// Convert venues array to map pin format'));
    expect(scorer).toContain('getCrowdBatch(');
    expect(scorer).not.toContain('getCrowdPrediction(');
    // And it dedupes against scores already in hand instead of re-asking.
    expect(scorer).toContain('crowdPredictionsRef.current');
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
