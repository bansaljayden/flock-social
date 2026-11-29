/**
 * THE BACK HALF OF THE PRODUCT, AND THE THINGS THAT WERE INVENTED TO COVER FOR
 * ITS ABSENCE.
 *
 * A first end-to-end walkthrough of Flock in 2026-08 found that everything
 * after "pick a venue" was unreachable, and that three separate screens filled
 * the resulting silence with something that was not true. Six findings, all six
 * pinned here:
 *
 *   1. THE PLAN COULD NEVER BE CONFIRMED. The button labelled Confirm called
 *      saveFlockVenue, which sends venue fields and no status, so every flock
 *      ever created stayed at 'planning'. isConfirmed was permanently false,
 *      the slide-to-complete bar never rendered, attendance was unreachable, no
 *      reliability score was ever written, and GET /api/flocks/history returned
 *      [] forever. Confirm now confirms. The database half of the same chain is
 *      walked for real in backend/__tests__/flockLifecycle.test.js.
 *
 *   2. A DENIED LOCATION MADE THE APP DECIDE YOU LIVED IN BETHLEHEM, PA. Every
 *      geolocation failure loaded venues around 40.5798,-75.2932 and wrote
 *      those coordinates to localStorage, so the blue dot, the search bias and
 *      every distance label were computed from a town the user had never been
 *      to. Silently.
 *
 *   3. ANY VENUE-SEARCH FAILURE FILLED THE MAP WITH EIGHT INVENTED VENUES,
 *      with invented ratings and review counts, nothing marking them as
 *      fallbacks, and the screen blaming the user's spelling.
 *
 *   4. ONE FRIEND OPENED A DM INSTEAD OF CREATING A FLOCK, silently, from a
 *      button that said Create Flock, wiping five filled-in fields on the way.
 *      The DM is wanted; the silence and the data loss are the defect.
 *
 *   5. THE THREE-AMOUNT BUDGET RULE WAS ONLY EVER STATED BY A 400, reachable
 *      by pressing a button that looked ready.
 *
 *   6. SKIPPING A BUDGET LOCKED YOU OUT OF EVER ENTERING ONE, because the form
 *      needs !userSubmitted and the Change link needed a truthy amount, and a
 *      skip stores null. The server accepted an amount after a skip the whole
 *      time.
 *
 * Source-scanning, not rendering, like every other App.js suite here: each fact
 * under test is a call-site choice inside a 22,000-line monolith.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

const fs = require('fs');
const path = require('path');

// The flock chat screen left App.js on 2026-08-26: it lives in
// screens/ChatDetail.js now, and the message list, the composer, the reaction
// row and the report entry went with it. Nothing asserted below changed. The
// app source is simply in two files, so both are read, in the order they used
// to be one.
const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8')
  // The flock plan detail screen followed on 2026-09-01: the Lock it in
  // control, the attendance-owed derivation and the vote rows live in
  // screens/FlockDetail.js now. It is appended last so every marker pair
  // above still spans what it spanned when the source was one file.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'FlockDetail.js'), 'utf8')
  // The create screen followed on the same day: the one-friend read-back, the
  // handleCreate path and the footer that names the direct message live in
  // screens/CreateScreen.js now. Appended after FlockDetail for the same
  // reason FlockDetail was appended after ChatDetail, so no marker pair above
  // spans a boundary it did not span when the source was one file.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8')
  // The wrap-up sheet followed on 2026-09-13: the question a host answers about
  // who turned up, and the save that writes it, live in
  // components/overlays/AttendanceModal.js now. Appended last for the same
  // reason as the three above, so no marker pair spans a boundary it did not
  // span when the source was one file.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'overlays', 'AttendanceModal.js'), 'utf8')
  // And the Discover map on the same day: the camera the fallback city opens,
  // and the guard that keeps that city a view rather than an identity, live in
  // components/map/MapLibreMapView.js now. Appended last for the same reason as
  // the four above, so no marker pair spans a boundary it did not span when the
  // source was one file.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8')
  // And the Discover screen itself on the same day: the banner that says why
  // the map is empty, its retry, and the two empty-versus-failed search arms
  // live in screens/ExploreScreen.js now. Appended last for the same reason as
  // the five above, so no marker pair spans a boundary it did not span when the
  // source was one file.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');
const API_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'services', 'api.js'),
  'utf8'
);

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
const API = codeOnly(API_SRC);

function region(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. The plan can be confirmed
// ═══════════════════════════════════════════════════════════════════════════

describe('confirming a plan', () => {
  test('something in the app finally calls setFlockStatus with confirmed', () => {
    // The single most consequential line in the drop. Before it, the only
    // writer of 'confirmed' anywhere was the select_venue socket handler, and
    // grep for select_venue across frontend/src returned nothing.
    expect(APP).toMatch(/setFlockStatus\(flockId, 'confirmed'\)/);
    expect(APP).not.toMatch(/select_venue/);
  });

  test('saveFlockVenue can carry the confirmation, so confirming is one call and one push', () => {
    // Two PUTs (venue, then status) sent every member two lock-screen pushes
    // seconds apart; the server skips the "Plan updated" push when the same
    // request confirms (2026-09-04).
    const fn = region(API, 'export async function saveFlockVenue', '\n}');
    expect(fn).toMatch(/venue_name/);
    expect(fn).toMatch(/status: venue\.status,/);
    // PUT /api/flocks/:id is one route for both, and the status enum is
    // validated on the client so a typo costs no round trip.
    expect(API).toMatch(/FLOCK_STATUSES = \['planning', 'confirmed', 'completed', 'cancelled'\]/);
  });

  test('the Confirm button saves the venue and the confirmation in one write, with the row\'s own place id', () => {
    const handler = region(APP, 'const handleConfirmVenue = ', 'const assignedVenue');
    expect(handler).toMatch(/updateFlockVenue\(selectedFlockId/);
    // One PUT: a venue the server refuses is a plan that is not confirmed
    // either, since the same request carries both.
    expect(handler).toMatch(/status: 'confirmed',/);
    expect(handler).not.toMatch(/confirmFlockPlan\(/);
    // The row's place id first, then the chat's venue card, then the pins: a
    // name lookup in the nearby pins lost the id for anything voted from a
    // shared card, and the plan lost Details, Directions and Check In.
    expect(handler).toMatch(/place_id: rowPlaceId \|\| card\?\.place_id \|\| pin\?\.place_id \|\| null,/);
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

  test('the host can lock a plan in from the plan screen, not only from the vote panel', () => {
    // The vote panel's Confirm was hidden on the ASSIGNED venue, so a host who
    // picked a venue any other way had no confirm control in the product at
    // all. Creator only, because PUT /api/flocks/:id is. Since 2026-11-06 it
    // is a step of its own at the end of the plan screen's sheet: the host's,
    // on a plan still being made, and its button needs a venue to lock.
    expect(APP).toMatch(/\{isCreator && !isConfirmed && !isCompleted && \(\s*<>[\s\S]{0,1500}?\{hasVenue && \(\s*<button className="hit44 glass-btn glass-primary" disabled=\{confirmingPlan\}/);
    expect(APP_SRC).toMatch(/Lock it in/);
    expect(APP).toMatch(/confirmFlockPlan\(flock\.id\)/);
  });

  test('the vote panel offers confirm until the plan is locked, including on the assigned venue', () => {
    expect(APP).toMatch(/const planLocked = flock\.status === 'confirmed' \|\| flock\.status === 'completed'/);
    expect(APP).toMatch(/isCreator && !planLocked &&/);
  });

  test('a completed flock can still have its attendance marked', () => {
    // The sweep can complete a night the host never slid, and attendance is
    // the only thing that writes anybody a reliability score, so a completed
    // flock with an unmarked roster has to keep a door open.
    expect(APP).toMatch(/const openAttendanceSheet = useCallback/);
    // A completed flock, not a cancelled one: the server takes attendance only
    // for 'completed', so the door stays shut on a night that did not happen.
    expect(APP).toMatch(/const attendanceOwed = isDone &&/);
    expect(APP).toMatch(/attendance: m\.attendance \|\| 'unmarked'/);
    expect(APP_SRC).toMatch(/Who showed up\?/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. Location
// ═══════════════════════════════════════════════════════════════════════════

describe('a location the app does not have', () => {
  test('no code path loads venues at the old default city', () => {
    // The whole finding in one assertion: those coordinates must not appear as
    // an argument to anything, because loadVenuesAtLocation writes whatever it
    // is given to localStorage and every distance on screen is measured from
    // there afterwards.
    expect(APP).not.toMatch(/40\.5798/);
    expect(APP).not.toMatch(/-75\.2932/);
  });

  test('a denied permission says so instead of inventing an answer', () => {
    const fn = region(APP, 'const requestUserLocation = useCallback', '}, [loadVenuesAtLocation, browseVenuesAt]);');
    expect(fn).toMatch(/setLocationError\(/);
    // PERMISSION_DENIED is code 1, and it gets different words from a timeout:
    // "turn it on in Settings" is useless advice to somebody who already did.
    expect(fn).toMatch(/err\.code === 1/);
    // The original assertion, and still the important one: whatever this
    // function does about a missing location, it must never hand a made-up
    // coordinate to loadVenuesAtLocation, because that writes it to
    // localStorage and every distance on screen is measured from it afterwards.
    expect(fn).not.toMatch(/loadVenuesAtLocation\(\d/);
    expect(fn).not.toMatch(/loadVenuesAtLocation\(NO_LOCATION_VIEW/);
  });

  test('the fallback city is a view, never an identity', () => {
    // The map used to open on the whole United States, which could not be
    // mistaken for a claim about the user but also could not be used: a
    // continent with no venues on it is the first screen of a new install.
    // It opens on Philadelphia now and loads venues there, which is only
    // acceptable while every one of these holds.
    expect(APP).toMatch(/UNKNOWN_LOCATION_VIEW/);
    expect(APP).toMatch(/zoom: located \? DEFAULT_ZOOM : UNKNOWN_LOCATION_VIEW\.zoom/);
    // Still gated on `located`, so no blue dot is drawn for a guess.
    expect(APP).toMatch(/const userLoc = located \|\| UNKNOWN_LOCATION_VIEW/);

    // And the loader used for it must not do the two things that made the old
    // Bethlehem default a bug rather than a default: claim the position as the
    // user's, and persist it.
    const browse = region(APP, 'const browseVenuesAt = useCallback', '}, [venuesToMapPins, requestCrowdScores]);');
    expect(browse).toMatch(/searchVenues\(/);
    expect(browse).not.toMatch(/setUserLocation/);
    expect(browse).not.toMatch(/localStorage\.setItem/);
  });

  test('the reason the map is empty is on the screen, with a way to retry', () => {
    expect(APP).toMatch(/locationError \|\| venueLoadError/);
    expect(APP_SRC).toMatch(/Try again/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Venues that do not exist
// ═══════════════════════════════════════════════════════════════════════════

describe('a venue search that fails', () => {
  test('the eight invented venues are gone from the source entirely', () => {
    // Not merely unreferenced: a hardcoded list of real-sounding bars with
    // invented ratings and review counts is fabricated data sitting one edit
    // away from being rendered again (DESIGN-STANDARD H13).
    expect(APP_SRC).not.toMatch(/seedVenues/);
    expect(APP).not.toMatch(/seed_1/);
    expect(APP).not.toMatch(/Bookstore Speakeasy/);
  });

  test('a failed nearby load says what failed and shows no pins', () => {
    const fn = region(APP, 'const loadVenuesAtLocation = useCallback', 'const requestUserLocation');
    expect(fn).toMatch(/setAllVenues\(\[\]\)/);
    // The server's sentence when api.js wrote one for people (userMessage).
    expect(fn).toMatch(/setVenueLoadError\(userMessage\(err, 'Venues are not loading right now\. Try again in a moment\.'\)\)/);
    expect(fn).toMatch(/setVenueLoadError\(''\)/);
  });

  test('a failed search is not reported as a search that found nothing', () => {
    const fn = region(APP, 'setVenueSearching(true);', '}, [enhanceQuery, commitSearchPins');
    expect(fn).toMatch(/setVenueLoadError\(userMessage\(err, 'Search is not responding\. Try again in a moment\.'\)\)/);
    // The old copy survives, but only for a genuinely empty result.
    expect(APP).toMatch(/venueResults\.length === 0 && !venueLoadError/);
    expect(APP).toMatch(/venueResults\.length === 0 && venueLoadError/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. One friend
// ═══════════════════════════════════════════════════════════════════════════

describe('picking exactly one person', () => {
  test('the screen names the direct message and the person before the tap', () => {
    expect(APP).toMatch(/const dmTarget = flockFriends\.length === 1 && flockFriends\[0\]\?\.id/);
    // The paragraph that explained the DM went with the fine print
    // (2026-11-28). The read-back and the button carry it: "Just Dana" over
    // "Message Dana", pinned here and in the next test.
    expect(APP_SRC).not.toMatch(/One person is a message, not a flock\./);
    // The footer read-back used to say "You and 1 more" about a DM.
    expect(APP).toMatch(/dmTarget \? `Just \$\{dmTarget\.name\}`/);
  });

  test('the button stops claiming it will create a flock', () => {
    expect(APP).toMatch(/Message \{dmFirstName \|\| dmTarget\.name\}/);
  });

  test('nothing the user typed is thrown away on the way to the DM', () => {
    const fn = region(APP, 'const invitedFriends = flockFriends.filter', 'setIsLoading(true);');
    expect(fn).toMatch(/startNewDmWithUser/);
    // Five setters used to fire here: name, friends, budget, ghost mode and the
    // chosen venue, with no toast and no undo.
    expect(fn).not.toMatch(/setFlockName\(''\)/);
    expect(fn).not.toMatch(/setSelectedVenueForCreate\(null\)/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 & 6. Budgets
// ═══════════════════════════════════════════════════════════════════════════

describe('the group budget', () => {
  test('the rule for when a number appears is stated before the first submission', () => {
    // It is a privacy floor, not a quota. Two parts, and the screen has to say
    // both: the group number is built from the lowest amount, so publishing it
    // over one or two answers publishes somebody's budget, and publishing it
    // before everyone has answered means it MOVES when the last person answers,
    // which names that person as the one with the least money. Until this was
    // written down the only place either rule was ever stated was a 400 from
    // the lock route, after the tap.
    // "Three people" became "three people in the group chat": a guest's
    // answer from the link goes into the number but never counts toward the
    // three, so two members and a guest who all answered were told a number
    // appears once three people have shared, which three of them had.
    expect(APP_SRC).toMatch(
      /One group number appears after everyone has answered, and only if at least three people in the group chat shared an amount/
    );
    expect(APP_SRC).toMatch(/Guest answers from the link go into the number but do not count toward the three/);
    expect(APP_SRC).toMatch(/it does not change after that/);
  });

  test('a flock too small to reach three is told so, not left waiting', () => {
    expect(APP_SRC).toMatch(/No group number for a flock this size/);
    expect(APP_SRC).toMatch(/No group number in a flock this size/);
    expect(APP).not.toMatch(/Waiting for budgets/);
    expect(APP).not.toMatch(/Waiting for more responses to set group budget/);
  });

  test('Lock budget appears only when locking can actually succeed', () => {
    // isReady is the server's own condition for the lock route (three
    // non-skipped amounts), so this is the same rule rather than a second copy
    // of it that can drift.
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

// ═══════════════════════════════════════════════════════════════════════════
// House rules
// ═══════════════════════════════════════════════════════════════════════════

test('none of the copy this drop added carries an em dash', () => {
  // DESIGN-STANDARD A2/H18, the single most repeated regression in the repo. Scoped
  // to the regions this drop wrote rather than to the whole file, because a
  // regex cannot tell a string from an apostrophe inside a comment and a
  // whole-file count is famous for measuring the wrong thing (DESIGN-STANDARD A2:
  // "count the strings, not the characters").
  const regions = [
    ['const confirmFlockPlan = useCallback', 'const openAttendanceSheet'],
    ['const dmTarget = flockFriends.length === 1', 'const handleCreate = async'],
    // End marker moved 2026-09-05 with the code it scopes. handleConfirmVenue
    // was hoisted out of the vote-panel IIFE so the poll card could call the
    // same confirm the sheet does, which left `const assignedVenue` about
    // 1,400 lines downstream of it: the region stopped being the confirm
    // handler and became most of the screen, and swept up an em dash that has
    // nothing to do with this drop. renderCard is what follows it now.
    ['const handleConfirmVenue = ', 'const renderCard ='],
    ["What's your budget tonight?", 'Budget disabled'],
  ];
  for (const [from, to] of regions) {
    const start = APP_SRC.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    const end = APP_SRC.indexOf(to, start + from.length);
    const slice = APP_SRC.slice(start, end > start ? end : start + 6000);
    expect([from, slice.includes('—')]).toEqual([from, false]);
  }
});
