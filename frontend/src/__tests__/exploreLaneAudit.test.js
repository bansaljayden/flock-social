const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('the venue sheet is sequence-guarded, reads included', () => {
  const app = read('App.js');
  expect(app).toContain('const venueDetailSeqRef = useRef(0);');
  expect(app).toContain('const seq = ++venueDetailSeqRef.current;');
  expect(app).toContain("      ]);\n      if (!current()) return;\n");
  expect(app).toContain("    } finally {\n      if (current()) setVenueDetailLoading(false);\n    }");
  expect(app).toContain("if (venueDetailReviewsForRef.current !== String(placeId)) return;");
});

test('a calm venue asks for no alternatives, on every path that asks', () => {
  const app = read('App.js');
  // The sheet draws no "less crowded nearby" list, so openVenueDetail asks for none
  // (venueSheetCrowdForecast.test.js).
  const open = app.slice(app.indexOf('const openVenueDetail = useCallback'), app.indexOf('const handleVenueQueryChange'));
  expect(open).not.toContain('getCrowdAlternatives(');
  // A card whose crowd level is covered (the month's venues are spent) asks
  // for none either: the server would answer an empty list anyway.
  expect(app).toContain("if (data && !data.forecastAccess?.locked && !(typeof data.score === 'number' && data.score <= 39)) getCrowdAlternatives(pid)");
  expect(app).toContain("if (!inHand.forecastAccess?.locked && !(typeof inHand.score === 'number' && inHand.score <= 39)) getCrowdAlternatives(pid)");
});

test('the dot and ring leave with Location', () => {
  const map = read('components/map/MapLibreMapView.js');
  expect(map).toContain("    if (!userLocation) {\n      // Location switched off");
  expect(map).toContain("userMarkerRef.current.remove();\n        userMarkerRef.current = null;\n        userElRef.current = null;");
  expect(map).toContain("if (ring) ring.setData({ type: 'FeatureCollection', features: [] });");
});

test('scores carry fetchedAt and expire, and an owner reading is not printed past its expiry', () => {
  const app = read('App.js');
  /* The TTL, the staleness test and the expiry check stay here: ownerReportShown is
     defined in App.js and travels to the list as a prop. */
  const searchResults = read('components/SearchResultsOverlay.js');
  expect(app).toContain('const CROWD_SCORE_TTL_MS = 30 * 60 * 1000;');
  expect(app).toContain("const stale = (e) => !e || !e.fetchedAt || Date.now() - e.fetchedAt > CROWD_SCORE_TTL_MS;");
  expect(app).toContain("map[p.placeId] = { ...p, fetchedAt };");
  expect((app.match(/fetchedAt: Date\.now\(\) \} \}\)\);/g) || []).length).toBe(3);
  /* unless the reading is the venue's own word. */
  expect((searchResults.match(/ownerReportShown\(prediction\) \?/g) || []).length).toBe(3);
  expect(app).toContain("Date.parse(prediction.ownerReport.expiresAt) > Date.now()");
});

test('a failed crowd read, a map that cannot load, and a show that started are all said', () => {
  const app = read('App.js');
  // noEstimate is crowdFetchFailed plus a read that carried no finite score.
  const card = read('components/venue/ConsumerVenueCard.js');
  // And the three map sentences are read in components/map/MapLibreMapView.js,
  // which is where the map has been drawn since 2026-09-13.
  const map = read('components/map/MapLibreMapView.js');
  expect(card).toContain("{noEstimate && !isClosed ? (");
  expect(map).toContain("The map could not load. Search still works.");
  expect(map).toContain("setTimeout(() => { if (!mapLoadedRef.current) setMapFailed(true); }, 12000);");
  expect(map).toContain("{!mapReady && !mapFailed && (");
  const explore = read('screens/ExploreScreen.js');
  expect(explore).toContain(".filter(event => !event.datetime_utc || Date.parse(event.datetime_utc) > Date.now()).map(event => {");
});
