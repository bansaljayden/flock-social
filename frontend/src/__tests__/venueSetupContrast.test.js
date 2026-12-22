/** Every grey line on the venue setup steps can be read on the navy it sits on. */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

// WCAG 2.x contrast, from the spec.
const luminance = ([r, g, b]) => {
  const f = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const over = (fg, alpha, bg) => fg.map((c, i) => alpha * c + (1 - alpha) * bg[i]);

const NAVY = [15, 23, 42]; // #0f172a, the screen
const SLATE = [148, 163, 184];
const tintOn = (alpha) => over([255, 255, 255], alpha, NAVY);

test('the setup steps: every grey but the unpressable Continue passes 4.5 to 1, on the screen and on a chip', () => {
  const src = read('screens', 'VenueOnboarding.js');
  expect(src).toContain("backgroundColor: '#0f172a'");
  const found = [...src.matchAll(/(?<![A-Za-z])color: (?:[^,}\n]*? : )?'rgba\(148,163,184,(0?\.\d+)\)'/g)].map((m) => Number(m[1]));
  expect(found.length).toBeGreaterThanOrEqual(13);
  // 0.3 is Continue while it cannot be pressed.
  const live = found.filter((a) => a !== 0.3);
  expect(found.length - live.length).toBe(1);
  const chip = tintOn(0.04);
  for (const a of live) {
    expect(contrast(over(SLATE, a, NAVY), NAVY)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over(SLATE, a, chip), chip)).toBeGreaterThanOrEqual(4.5);
  }
});

test('the chips and suffixes App.js draws on the dark tone pass too', () => {
  const app = read('App.js');
  const from = app.indexOf('const venueIntakeTone = (dark) => (dark ? {');
  expect(from).toBeGreaterThan(-1);
  const tone = app.slice(from, app.indexOf('} : {', from));
  const hint = /hint: 'rgba\(148,163,184,(0?\.\d+)\)'/.exec(tone);
  const off = /chipOff: \{[^}]*backgroundColor: 'rgba\(255,255,255,(0?\.\d+)\)', color: 'rgba\(148,163,184,(0?\.\d+)\)' \}/.exec(tone);
  expect(hint).not.toBeNull();
  expect(off).not.toBeNull();
  expect(contrast(over(SLATE, Number(hint[1]), NAVY), NAVY)).toBeGreaterThanOrEqual(4.5);
  const tint = tintOn(Number(off[1]));
  expect(contrast(over(SLATE, Number(off[2]), tint), tint)).toBeGreaterThanOrEqual(4.5);
});

test('the measure itself: the old 0.7 on a chip was under the line', () => {
  const chip = tintOn(0.04);
  expect(contrast(over(SLATE, 0.7, chip), chip)).toBeLessThan(4.5);
  expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
});
