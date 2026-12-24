/** GET /api/venue-dashboard/strip compares a venue with its own kind of place. */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

describe('the card reads the window the server ranked on', () => {
  test("only a 'day' answer is read as the whole day", () => {
    expect(DASH).toMatch(/const stripAllDay = venueStrip\?\.peakWindow === 'day';/);
  });
});

describe('the server sends the window the card reads', () => {
  test("peakWindow is 'evening' or 'day', and the answer carries it", () => {
    const rule = ROUTE.slice(ROUTE.indexOf('function stripPeakWindow('));
    expect(rule).toMatch(/\? 'evening' : 'day';/);
    const route = ROUTE.slice(ROUTE.indexOf("router.get('/strip'"), ROUTE.indexOf('// ─── the strip hedge'));
    expect(route).toMatch(/const peakWindow = stripPeakWindow\(includedTypes\);/);
    expect(route).toMatch(/\n\s+peakWindow,\n/);
  });
});
