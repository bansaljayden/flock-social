/** GET /api/venue-dashboard/strip compares a venue with its own kind of place. */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

/** The strip card, from its opening line to the card after it. */
function stripCard() {
  const start = DASH.indexOf('{venueStrip?.available && (');
  expect(start).toBeGreaterThan(-1);
  const end = DASH.indexOf('{/* Embeddable crowd badge', start);
  expect(end).toBeGreaterThan(start);
  return DASH.slice(start, end);
}

describe('the card reads the window the server ranked on', () => {
  test("only a 'day' answer is read as the whole day", () => {
    expect(DASH).toMatch(/const stripAllDay = venueStrip\?\.peakWindow === 'day';/);
  });

  // The note under the card went with the fine print (2026-11-28); its
  // "projected" moved into the heading, which follows the window too.
  test('the heading says today for a whole-day strip and tonight otherwise, and that the peaks are projected', () => {
    expect(stripCard()).toMatch(/\{stripAllDay \? 'Your Strip Today \(projected peak\)' : 'Your Strip Tonight \(projected evening peak\)'\}<\/h3>/);
  });

  test('the ranking sentence under a row says the same', () => {
    expect(stripCard()).toMatch(/Projected \{v\.orderingClaim\} than you \{stripAllDay \? 'today' : 'tonight'\}/);
    expect(stripCard()).not.toMatch(/than you tonight\n/);
  });

  test('no other words on the card name the evening whatever the window', () => {
    const card = stripCard();
    expect(card).not.toMatch(/Projected evening peaks within/);
    expect(card.match(/evening/g) || []).toHaveLength(1);
  });
});

describe('the server sends the window the card reads', () => {
  test("peakWindow is 'evening' or 'day', and the answer carries it", () => {
    const rule = ROUTE.slice(ROUTE.indexOf('function stripPeakWindow('));
    expect(rule).toMatch(/\? 'evening' : 'day';/);
    const route = ROUTE.slice(ROUTE.indexOf("router.get('/strip'"), ROUTE.indexOf('// ─── THE STRIP HEDGE'));
    expect(route).toMatch(/const peakWindow = stripPeakWindow\(includedTypes\);/);
    expect(route).toMatch(/\n\s+peakWindow,\n/);
  });
});
