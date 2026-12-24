/** Venue dashboard map tab — the owner sees their venue exactly as consumers do. */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  // APPENDED, not inserted before App.js: the regions below walk forward from a marker,
  // and a file ahead of it would cut them short.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8')
  // Appended last, for the same reason the card is appended rather than inserted.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');

function codeOnly(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

function region(startMarker, endMarker) {
  const start = APP.indexOf(startMarker);
  const end = APP.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return APP.slice(start, end);
}


describe('the map tab reads what users read', () => {
  const loader = codeOnly(region('const loadVenueMap = React.useCallback', 'useEffect(() => {'));

  it('no owner-only read feeds a pin', () => {
    // The dashboard's authenticated reads must not appear in the map loader.
    expect(loader).not.toContain('getVenueIntelligence');
    expect(loader).not.toContain('getVenueStrip');
    expect(loader).not.toContain('venue-dashboard');
  });
});


describe('dashboard map behavior', () => {
  it('the dashboard map never asks for the phone location', () => {
    // The venue's position is the venue's listing, not the owner's phone. A
    // geolocation prompt on a dashboard tab would be permission theater.
    expect(APP).toContain('followUser={false}');
    // The property, not the spelling, for the same reason the initialCenter line below
    // already says so.
    expect(APP).toMatch(/if \([^\n]*!followUser[^\n]*\) return;/);
    // The property, not the spelling: initialCenter has to short-circuit the geolocation
    // call.
    expect(APP).toContain('initialCenter ? { lat: initialCenter.lat, lng: initialCenter.lng }');
    expect(APP).toMatch(/const located = \(initialCenter \|\|[^)]*\)/);
    /* followUser has to be a required term in front of the My Location button, so a
       dashboard map never offers a control whose only job is to ask for the phone's
       position. */
    expect(APP).toMatch(/\{followUser &&[^|\n]*\(\s*\n\s*<button aria-label="My Location"/);
  });
});
