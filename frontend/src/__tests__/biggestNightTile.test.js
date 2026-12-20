/**
 * The tile keeps the evening's day as its big word and says the hour belongs to that
 * night, so a Friday 1 AM peak never reads as Saturday's.
 */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

function tile() {
  const start = DASH.indexOf("{weekByDay ? 'Biggest day ahead' : 'Biggest night ahead'}</p>");
  expect(start).toBeGreaterThan(-1);
  return DASH.slice(start, DASH.indexOf('</div>', start));
}

test('the tile names the evening and says a small-hours peak belongs to that night', () => {
  expect(tile()).toMatch(/\{weekPeak \? weekPeak\.weekday : '–'\}/);
  expect(tile()).toMatch(/at \$\{spokenHourLabel\(weekPeak\.peakHour\)\}\$\{weekPeak\.afterMidnight \? ' that night' : ''\}/);
});

test('the server reads each evening into the small hours its curve keeps open, and flags a peak there', () => {
  // With no hours on the listing, a bar's evening runs on into its curve's
  // small hours, marked as the next morning's clock.
  expect(ROUTE).toMatch(/nightTail = \(weekday\) => advisorFacts\.nightTailHours\(openByDay, \(weekday \+ 1\) % 7\)/);
  expect(ROUTE).toMatch(/\.\.\.curveTail\(weekday\)\.map\(\(h\) => \(\{ h, next: true \}\)\)/);
  // One run per day, over the hours it is read on.
  expect(ROUTE).toMatch(/const \{ start, count \} = scanRun\(scans\[i\]\);\s*return mlPredictor\.predictHourlyForecast\(venue, weather, start, count, day\);/);
  expect(ROUTE).toMatch(/\.\.\.\(peak && peak\.next \? \{ afterMidnight: true \} : \{\}\)/);
  // The night's own hours only, so a spring-forward strip's 5 AM is never it:
  // once the clock goes back past midnight, every bar after is the next day's.
  expect(ROUTE).toMatch(/if \(prev !== null && h < prev\) next = true;/);
});

test('a week the server read by day is the biggest DAY ahead, and a day with no number is never the biggest', () => {
  expect(DASH).toMatch(/const weekByDay = intelReady && venueIntel\.peakWindow === 'day';/);
  expect(DASH).toMatch(/venueIntel\.week\.filter\(\(d\) => Number\.isFinite\(d\.peakScore\)\)/);
});
