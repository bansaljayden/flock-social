/** Week ahead — the chart that painted over its own heading, locked shut. */

const fs = require('fs');
const path = require('path');

const readApp = (...p) => fs
  .readFileSync(path.join(__dirname, '..', ...p), 'utf8')
  .replace(/\r\n/g, '\n');

const APP = readApp('App.js') + readApp('screens', 'VenueDashboard.js');

/** The IIFE that draws the chart, from the heading down to the card's close. */
function chartBlock() {
  const start = APP.indexOf('Week Ahead (projected evening peak)');
  expect(start).toBeGreaterThan(-1);
  const end = APP.indexOf('Your Strip Tonight', start);
  expect(end).toBeGreaterThan(start);
  return APP.slice(start, end);
}

/** A `const NAME = <number>;` from App.js, so the test reads the real value. */
function numericConst(name) {
  const m = APP.match(new RegExp(`const ${name} = ([0-9.]+);`));
  expect(m).not.toBeNull();
  return Number(m[1]);
}

describe('nothing in the card has a height its contents can overflow', () => {
  test('the day-column row does not declare a fixed height', () => {
    // The whole defect in one assertion.
    const row = chartBlock().match(
      /<div style=\{\{ display: 'flex', gap: '4px', alignItems: 'flex-end'[^}]*\}\}>/
    );
    expect(row).not.toBeNull();
    expect(row[0]).not.toMatch(/height:/);
  });

  test('the bar sits in a well sized so no score can overflow it', () => {
    const block = chartBlock();
    const well = numericConst('WEEK_BAR_WELL_PX');

    // The well is a real fixed-height box — that is what keeps the six bars on
    // one baseline now that the row is free to grow.
    expect(block).toMatch(/height: `\$\{WEEK_BAR_WELL_PX\}px`/);

    // Read the scale out of the source rather than restating it, so tuning the chart
    // cannot silently make the well too short.
    const scale = block.match(/\(d\.peakScore \|\| 0\) \* ([0-9.]+)/);
    expect(scale).not.toBeNull();
    expect(well).toBeGreaterThanOrEqual(100 * Number(scale[1]));

    // And the drawn height is clamped to the well regardless, so a score the
    // server should never send cannot reach back over the heading either.
    expect(block).toMatch(/Math\.min\(WEEK_BAR_WELL_PX, Math\.max\(3,/);
  });
});

describe('the week is drawn in the deep weight of the shared crowd bands', () => {
  test('the chart asks for the deep colour, not the standard one', () => {
    const block = chartBlock();
    expect(block).toMatch(/crowdColorDeepFor\(d\.peakScore\)/);
    expect(block).not.toMatch(/crowdColorFor\(/);
  });

  test('deep and standard read the same thresholds from one place', () => {
    // Going darker must not reintroduce a second set of thresholds — both colour
    // functions route through crowdBandFor, and only crowdBandFor names the numbers.
    const band = APP.match(/const crowdBandFor = \(score\) => \{[\s\S]*?\n\};/);
    expect(band).not.toBeNull();
    expect(band[0]).toMatch(/score > 84/);
    expect(band[0]).toMatch(/score > 39/);

    for (const name of ['crowdColorFor', 'crowdInkFor']) {
      const fn = APP.match(new RegExp(`const ${name} = \\([^)]*\\) => \\{[\\s\\S]*?\\n\\};`));
      expect(fn).not.toBeNull();
      expect(fn[0]).toMatch(/crowdBandFor\(score\)/);
      expect(fn[0]).not.toMatch(/score > /);
    }
  });

  test('the deep end is theme tokens, not hardcoded hex', () => {
    // A literal hex here would be a light-mode-only decision.
    const fn = APP.match(/const crowdInkFor = \(score, c\) => \{[\s\S]*?\n\};/);
    expect(APP).toContain('const crowdColorDeepFor = (score) => crowdInkFor(score);');
    expect(fn).not.toBeNull();
    expect(fn[0]).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    for (const token of ['--accent-red-text', '--accent-amber-text', '--accent-green-text']) {
      expect(fn[0]).toContain(`var(${token})`);
    }
  });

  test('a flat week still reads, and a week with spread still shows it', () => {
    const block = chartBlock();
    const floor = numericConst('WEEK_BAR_WEIGHT_MIN');

    // Every bar is drawn in the deep colour now, so the faint end of the ramp has to stay
    // heavy or the quiet nights wash out to pink.
    expect(floor).toBeGreaterThanOrEqual(0.6);
    expect(floor).toBeLessThan(1);

    // A week whose evenings are all within rounding of each other has no quietest night
    // to draw faint, and dividing by that zero range would give every bar NaN opacity.
    expect(block).toMatch(/if \(hi === lo\) return 1;/);
    expect(block).toMatch(
      /return WEEK_BAR_WEIGHT_MIN \+ \(1 - WEEK_BAR_WEIGHT_MIN\) \* \(\(s - lo\) \/ \(hi - lo\)\);/
    );
  });
});
