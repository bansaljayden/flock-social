/**
 * The button labelled Confirm called saveFlockVenue, which sends venue fields and no
 * status, so every flock ever created stayed at 'planning'.
 */

const fs = require('fs');
const path = require('path');

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'FlockDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'overlays', 'AttendanceModal.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');
/** Comments dropped, so prose describing a fix cannot pass for the fix. */
function codeOnly(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

const APP = codeOnly(APP_SRC);
function region(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}


describe('a location the app does not have', () => {
  test('a denied permission says so instead of inventing an answer', () => {
    const fn = region(APP, 'const requestUserLocation = useCallback', '}, [loadVenuesAtLocation, browseVenuesAt, rememberLocation]);');
    expect(fn).toMatch(/setLocationError\(/);
    // PERMISSION_DENIED is code 1, and it gets different words from a timeout:
    // "turn it on in Settings" is useless advice to somebody who already did.
    expect(fn).toMatch(/err\.code === 1/);
    expect(fn).not.toMatch(/loadVenuesAtLocation\(\d/);
    expect(fn).not.toMatch(/loadVenuesAtLocation\(NO_LOCATION_VIEW/);
  });

  test('the fallback city is a view, never an identity', () => {
    expect(APP).toMatch(/UNKNOWN_LOCATION_VIEW/);
    expect(APP).toMatch(/zoom: located \? DEFAULT_ZOOM : UNKNOWN_LOCATION_VIEW\.zoom/);
    // Still gated on `located`, so no blue dot is drawn for a guess.
    expect(APP).toMatch(/const userLoc = located \|\| UNKNOWN_LOCATION_VIEW/);

    const browse = region(APP, 'const browseVenuesAt = useCallback', '}, [venuesToMapPins, requestCrowdScores]);');
    expect(browse).toMatch(/searchVenues\(/);
    expect(browse).not.toMatch(/setUserLocation/);
    expect(browse).not.toMatch(/localStorage\.setItem/);
  });
});


describe('the group budget', () => {
  test('the rule for when a number appears is stated before the first submission', () => {
    // It is a privacy floor, not a quota.
    expect(APP_SRC).toMatch(
      /One group number appears after everyone has answered, and only if at least three people in the group chat shared an amount/
    );
    expect(APP_SRC).toMatch(/Guest answers from the link go into the number but do not count toward the three/);
    expect(APP_SRC).toMatch(/it does not change after that/);
  });
});
