// Discover states that read as broken, from the map trace of 2026-09-04.
// Source contracts.
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
const searchResults = fs.readFileSync(path.join(__dirname, '..', 'components', 'SearchResultsOverlay.js'), 'utf8');
// The card a map pin opens moved to components/venue/ConsumerVenueCard.js on the same
// day, carrying the crowd forecast block.
const card = fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');
// And the map itself moved to components/map/MapLibreMapView.js on the same day, carrying
// the category predicate, the pins and the heat it drives.
const map = fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8');
// And the Discover screen itself moved to screens/ExploreScreen.js on the same day,
// carrying the banners drawn above the map.
const explore = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');

test('a failed crowd read ends the skeleton and says so', () => {
  expect(app).toMatch(/const \[crowdFetchFailed, setCrowdFetchFailed\] = useState\(false\);/);
  expect(app).toMatch(/failed: crowdResult\.status !== 'fulfilled' \}\);/);
  expect(app).toMatch(/if \(!cancelled\) setCrowdFetchFailed\(true\);/);
  expect(card).toMatch(/No crowd read for this spot right now\./);
});

test('a committed search that found nothing or failed clears the last city\'s pins', () => {
  const start = app.indexOf('const data = await searchVenues(enhanced, loc, controller ? { signal: controller.signal } : undefined);');
  const end = app.indexOf('setVenueLoadError(userMessage(err, \'Search is not responding', start);
  expect(end).toBeGreaterThan(start);
  const fn = app.slice(start, end);
  expect(app).toMatch(/const commitsPins = \(\) => pendingPinsCommitRef\.current === q\.trim\(\) \|\| searchResultsOpenRef\.current;/);
  expect(fn).toMatch(/if \(commitsPins\(\)\) commitSearchPins\(venues, null, q\.trim\(\)\);/);
  expect(fn).toMatch(/if \(commitsPins\(\)\) commitSearchPins\(\[\], null, q\.trim\(\)\);/);
  const commit = app.slice(app.indexOf('const commitSearchPins = useCallback('), app.indexOf('const doVenueSearch = useCallback('));
  expect(commit).toMatch(/setAllVenues\(venues\.length > 0 \? venuesToMapPins\(venues\) : \[\]\);/);
});

test('zero venues nearby is said, and the budget cap is named', () => {
  expect(explore).toMatch(/No venues on Flock's map right here yet\. Search a place by name\.</);
  expect(searchResults).toMatch(/spots here are above your group's budget, so none show\. The search worked\./);
});

test('the category filter drives pins, heat and an empty sentence from one predicate', () => {
  // The predicate is in lib/, so the count chip and the list can use it
  // without pulling the lazily loaded map into the first bundle.
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'venueCategory.js'), 'utf8');
  expect(lib).toMatch(/^export const venueMatchesCategory = \(v, filterCategory\) => \{/m);
  expect(map).toMatch(/import \{ filterWord, venueMatchesCategory \} from '\.\.\/\.\.\/lib\/venueCategory';/);
  expect(map).not.toMatch(/^const venueMatchesCategory = /m);
  expect(map).toMatch(/applyCategoryFilter\(mapInstanceRef\.current, markersRef\.current, filterCategory, setFilterHidesAll\);/);
  expect(map).toMatch(/const shown = venueMatchesCategory\(v, filterCategoryRef\.current\);/);
  expect(map).toMatch(/if \(shown && typeof v\.crowd === 'number'\)/);
  expect(map).toMatch(/spots on this map\. Pick another filter\.</);
});

test('a quota refusal that names its window, or search turned off, does not offer a retry that cannot work', () => {
  expect(explore).toMatch(/\{!\/again in \\d\+\/i\.test\(venueLoadError \|\| ''\) && !\(!locationError && \/turned off right now\/i\.test\(venueLoadError \|\| ''\)\) && <button className="hit44" onClick=\{\(\) => \{ if \(boxSearchFailed && !locationError\) \{ commitVenueSearch\(\); return; \} setLocationError\(''\); setVenueLoadError\(''\);/);
});

test('a category-shaped hourly curve says so in the chart\'s heading', () => {
  expect(card).toMatch(/const categoryShape = !!cd && !cd\.hourly && !crowdFetchFailed;/);
  expect(card).toMatch(/\{categoryShape \? 'Typical crowd for a place like this' : isLaterDay\(planDate\) \? "Today's crowd by hour" : 'Expected crowd by hour'\}/);
  expect(card).not.toMatch(/not a read of this spot\./);
});
