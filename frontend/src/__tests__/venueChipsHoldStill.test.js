/**
 * Picking a chip in venue setup must not move anything: a selected chip with a
 * thicker border than an unselected one grows and pushes the rows under it down.
 */

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

describe('venue chips keep their size when picked', () => {
  test('on and off chips in the venue intake share one border width', () => {
    const widths = [...read('App.js').matchAll(/chip(?:On|Off): \{ border: '([\d.]+)px solid/g)].map((m) => m[1]);
    expect(widths).toHaveLength(4);
    expect(new Set(widths).size).toBe(1);
  });

  test('venue type and goal buttons in setup share one border width', () => {
    const pairs = [...read('screens', 'VenueOnboarding.js').matchAll(
      /border: (?:venueOnboardingData\.category === cat|selected) \? '([\d.]+)px solid [^']+' : '([\d.]+)px solid/g,
    )];
    expect(pairs.length).toBeGreaterThanOrEqual(2);
    for (const [, on, off] of pairs) expect(on).toBe(off);
  });
});
