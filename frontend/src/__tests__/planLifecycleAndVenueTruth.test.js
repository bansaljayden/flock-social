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


describe('confirming a plan', () => {
  test('the Confirm button saves the venue and the confirmation in one write, with the row\'s own place id', () => {
    const handler = region(APP, 'const handleConfirmVenue = ', 'const assignedVenue');
    expect(handler).toMatch(/updateFlockVenue\(selectedFlockId/);
    // One PUT: a venue the server refuses is a plan that is not confirmed
    // either, since the same request carries both.
    expect(handler).toMatch(/status: 'confirmed',/);
    expect(handler).not.toMatch(/confirmFlockPlan\(/);
    expect(handler).toMatch(/const placeId = rowPlaceId \|\| card\?\.place_id \|\| pin\?\.place_id \|\| null;/);
    expect(handler).toMatch(/place_id: placeId \|\| own\.venueId \|\| null,/);
  });

  test('a venue write that fails reports false rather than resolving quietly', () => {
    const fn = region(APP, 'const updateFlockVenue = useCallback', 'const openAttendanceSheet');
    expect(fn).toMatch(/return Promise\.resolve\(true\)/);
    expect(fn).toMatch(/return false;/);
  });

  test('confirming rolls back and speaks up when the server refuses', () => {
    const fn = region(APP, 'const confirmFlockPlan = useCallback', 'const openAttendanceSheet');
    expect(fn).toMatch(/previousStatus/);
    expect(fn).toMatch(/sessionExpired/);
    expect(fn).toMatch(/'error'/);
    // Already-locked plans are not re-locked, so a double tap is not two PUTs.
    expect(fn).toMatch(/previousStatus === 'confirmed'/);
  });

  test('the vote panel offers confirm until the plan is locked, including on the assigned venue', () => {
    expect(APP).toMatch(/const planLocked = flock\.status === 'confirmed' \|\| flock\.status === 'completed'/);
    expect(APP).toMatch(/isCreator && !planLocked &&/);
  });

  test('a completed flock can still have its attendance marked', () => {
    expect(APP).toMatch(/const openAttendanceSheet = useCallback/);
    // A completed flock, not a cancelled one: the server takes attendance only
    // for 'completed', so the door stays shut on a night that did not happen.
    expect(APP).toMatch(/const attendanceOwed = isDone &&/);
    expect(APP).toMatch(/attendance: m\.attendance \|\| 'unmarked'/);
    expect(APP_SRC).toMatch(/Who showed up\?/);
  });
});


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


describe('a venue search that fails', () => {
  test('a failed search is not reported as a search that found nothing', () => {
    const fn = region(APP, 'setVenueSearching(true);', '}, [enhanceQuery, commitSearchPins');
    expect(fn).toMatch(/setVenueLoadError\(userMessage\(err, 'Search is not responding\. Try again in a moment\.'\)\)/);
    // The old copy survives, but only for a genuinely empty result.
    expect(APP).toMatch(/venueResults\.length === 0 && !venueLoadError/);
    expect(APP).toMatch(/venueResults\.length === 0 && venueLoadError/);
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

  test('Lock budget appears only when locking can actually succeed', () => {
    // isReady is the server's own condition for the lock route (three non-skipped
    // amounts), so this is the same rule rather than a second copy of it that can drift.
    const gate = APP.indexOf('{budgetStatus?.isReady && (');
    expect(gate).toBeGreaterThan(-1);
    const gated = APP.slice(gate, APP.indexOf('</button>', gate));
    expect(gated).toMatch(/lockBudget\(selectedFlockId\)/);
    expect(gated).toMatch(/Lock budget/);
  });

  test('skipping is not a one-way door', () => {
    // A skip stores null, so the old `userAmount &&` guard hid the only way
    // back at the same moment the form disappeared.
    expect(APP).toMatch(/budgetStatus\?\.userAmount != null/);
    expect(APP).toMatch(/budgetStatus\?\.userAmount == null && budgetStatus\?\.userSubmitted/);
    expect(APP_SRC).toMatch(/Set an amount/);
  });
});
