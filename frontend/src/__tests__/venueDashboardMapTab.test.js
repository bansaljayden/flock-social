/**
 * VENUE DASHBOARD MAP TAB — the owner sees their venue exactly as consumers do.
 *
 * The tab exists for one demonstration: the owner opens the map, sees their
 * own pin among the same nearby pins users get, taps a pin and the SAME card
 * consumers see opens — and when they set the "How full are you right now?"
 * slider, the published number visibly flips to "the {venue-type} says"
 * (category-derived, e.g. "the cafe says") in front of
 * them. That only stays true under four conditions, each pinned here:
 *
 *   1. ONE CARD. The venue card is a single definition
 *      (renderConsumerVenueCard) rendered by both Discover and the dashboard
 *      map tab. Two copies of the card is two cards that drift apart, and the
 *      owner ends up looking at a rendering users never get.
 *
 *   2. CONSUMER DATA ONLY. The tab loads its pins through the same public
 *      lookups users hit (/api/venues/details, /api/venues/search,
 *      /api/crowd/batch). No owner-only read feeds a pin, so what the owner
 *      sees cannot be a flattering variant.
 *
 *   3. OWNER VIEW DROPS ACTIONS, NEVER INFORMATION. On the dashboard the card
 *      hides consumer actions (start a flock, check in, the crowd reality
 *      check, nearby navigation) because a venue account acting on them would
 *      dead-end into consumer-only screens or write user-shaped crowd
 *      signals. Everything informational — score, the owner attribution, the source
 *      line — renders from the same JSX with no owner-view fork.
 *
 *   4. THE PROOF LOOP CLOSES. Setting or clearing the slider refetches the
 *      venue's PUBLISHED score through the consumer endpoint and writes it
 *      into the pin list, the prediction store and the open card. The server
 *      applies owner reports at send time even on cached predictions
 *      (backend/routes/crowd.js), which is what makes an immediate refetch
 *      truthful rather than hopeful.
 *
 * Source-scanning, like every other App.js suite here.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

const fs = require('fs');
const path = require('path');

// The venue owner dashboard left App.js on 2026-08-26: it is its own lazily
// loaded chunk now (screens/VenueDashboard.js), and about 2,000 lines of what
// this file scans went with it. Nothing asserted below changed. The app source
// is simply in two files, so both are read, in the order they used to be one.
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  // The card itself left App.js on 2026-09-13 for
  // components/venue/ConsumerVenueCard.js: 971 lines that nothing renders until
  // a pin is tapped, fetched on that tap instead of riding the boot chunk. Both
  // call sites are unchanged, so condition 1 below is unchanged with it, and the
  // signature sentence is still counted across every file that could hold a
  // second copy of the card. APPENDED, not inserted before App.js: the regions
  // below walk forward from a marker, and a file ahead of it would cut them
  // short.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8')
  // And the map itself on the same day, for components/map/MapLibreMapView.js:
  // the owner pin, the chip on it and the follow-the-phone guard the dashboard
  // switches off are all drawn there now. Appended last, for the same reason the
  // card is appended rather than inserted.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8')
  // And Discover itself left App.js on the same day for
  // screens/ExploreScreen.js. The shared render function is still App.js's and
  // arrives there as a prop; the ONE Discover call site went with the screen,
  // so that file is read here or the call site scan below finds nothing and
  // passes on it.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');

// The card body on its own. It used to be a region of App.js bounded by the
// declaration and the Explore screen below it; it is a module now, so the file
// IS the region. Read separately from APP because the owner-view checks below
// are about what the card draws, and a match anywhere else would not answer
// them.
const CARD = fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');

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

// ═══════════════════════════════════════════════════════════════════════════
// 1. One card, both surfaces
// ═══════════════════════════════════════════════════════════════════════════

describe('one venue card for every map surface', () => {
  it('the card is a single definition', () => {
    // "The {noun} says it's at N% right now" is the card's signature
    // sentence (the noun is the server's category-derived word). If it ever
    // appears twice, someone copied the card instead of reusing it.
    const code = codeOnly(APP);
    expect(code.split("says it's at {cd.score}% right now").length - 1).toBe(1);
    // The line above is what proves "single definition". This one only has to
    // prove the definition is the shared one, so it pins the two things that
    // carry meaning and nothing else: the options object has a default, so
    // every existing caller can keep calling it with no arguments, and
    // venueOwnerView defaults to false, so the CONSUMER card is what you get
    // when nobody asks for the owner variant. It used to be a toContain of the
    // whole parameter list, which fails the moment a second option is added
    // beside venueOwnerView. That is a behaviour-preserving change, and it is
    // exactly how signOutClearsDevice broke tonight: the property survived and
    // the spelling did not.
    expect(APP).toMatch(/const renderConsumerVenueCard = \(\{[^}]*\bvenueOwnerView = false\b[^}]*\} = \{\}\) => \{/);
  });

  it('Discover renders the card through the shared function', () => {
    expect(codeOnly(APP)).toContain('{!showConnectPanel && renderConsumerVenueCard()}');
    // The old inline block must be gone.
    expect(APP).not.toContain('{activeVenue && !showConnectPanel && (');
  });

  it('the dashboard map tab renders the card as owner view', () => {
    expect(codeOnly(APP)).toContain('renderConsumerVenueCard({ venueOwnerView: true })');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. Consumer data only
// ═══════════════════════════════════════════════════════════════════════════

describe('the map tab reads what users read', () => {
  const loader = codeOnly(region('const loadVenueMap = React.useCallback', 'useEffect(() => {'));

  it('pins come from the public consumer lookups', () => {
    expect(loader).toContain('getVenueDetails(placeId)');
    expect(loader).toContain("searchVenues('popular restaurants cafes bars fast food'");
    expect(loader).toContain('requestCrowdScores(raw)');
    expect(loader).toContain('setAllVenues(venuesToMapPins(raw))');
  });

  it('no owner-only read feeds a pin', () => {
    // The dashboard's authenticated reads must not appear in the map loader.
    expect(loader).not.toContain('getVenueIntelligence');
    expect(loader).not.toContain('getVenueStrip');
    expect(loader).not.toContain('venue-dashboard');
  });

  it('a venue with no linked listing gets the honest empty state, not a blank map', () => {
    expect(loader).toContain("reason: 'no_listing'");
    // "Edit Profile" is a consumer screen and the venue side has no control
    // that links a listing, so the copy names the step that exists.
    expect(APP).toContain('Write to social@flockcorp.com to link one and the map fills in.');
    expect(APP).not.toContain('Link your listing in Edit Profile');
    // A failed lookup is not an empty area: it says so and offers a real retry.
    expect(loader).toContain("reason: 'load_failed'");
    expect(APP).toContain('onClick={loadVenueMap}');
    expect(APP).toContain('Try again');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Owner view drops actions, never information
// ═══════════════════════════════════════════════════════════════════════════

describe('owner view of the card', () => {
  const card = CARD;

  it('the crowd reality check never renders for a venue account', () => {
    // An owner "reporting from the room" would be a user-shaped signal that
    // outranks their own slider — self-confirmation dressed as a crowd.
    expect(card).toContain('{!isClosed && !!cd && !venueOwnerView && (');
    expect(card).toContain('<CrowdRealityCheck');
  });

  it('consumer actions are gated out, informational sections are not', () => {
    expect(card).toContain('{!venueOwnerView && (crowdAlternatives.length > 0');
    expect(card).toMatch(/\{!venueOwnerView && \(\s*\n\s*<m\.div initial=\{\{ opacity: 0, y: 14 \}\} animate=\{\{ opacity: 1, y: 0 \}\} transition=\{\{ delay: 1\.1/);
    // The honesty label is the "Flock estimate" beside the dial since the
    // source line under it went with the fine print (2026-11-28); it, and the
    // test that decides it, must carry no owner-view fork.
    const decideAt = card.indexOf('const ownersNumber');
    expect(decideAt).toBeGreaterThan(-1);
    const decide = card.slice(decideAt, card.indexOf('\n', decideAt));
    expect(decide).not.toContain('venueOwnerView');
    const labelAt = card.indexOf('{label}{!ownersNumber');
    expect(labelAt).toBeGreaterThan(-1);
    const labelLine = card.slice(labelAt, card.indexOf('</p>', labelAt));
    expect(labelLine).toContain('Flock estimate');
    expect(labelLine).not.toContain('venueOwnerView');
  });

  it('the attribution words come from the API payload, never a literal', () => {
    // utils/venueLabel.js decides what a venue is called ("the bar says" vs
    // "the cafe says"). The card renders the server's noun; hardcoding one
    // here would put the wrong word on most venues, and the backend's
    // venueLabel.test.js greps this tree for exactly that mistake.
    expect(card).toContain("cd.ownerReport.noun");
    // The nearby list's attribution reads the same field.
    expect(card).toContain("v.ownerReport?.noun");
    // lib/crowd cardSourceLine (no longer drawn on the card, 2026-11-28)
    // reads it too.
    const crowdLib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'crowd.js'), 'utf8');
    expect(crowdLib).toContain("cd.ownerReport?.noun");
    expect(card).not.toMatch(/bar says/i);
    expect(crowdLib).not.toMatch(/bar says/i);
  });

  it('the locked-forecast tease does not open the consumer paywall on a venue account', () => {
    expect(card).not.toContain("e.stopPropagation(); setPaywallTrigger('forecast'");
    // The venue rides along so the trip back from Stripe reopens this card.
    const guarded = card.split("if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id)").length - 1;
    // Three blurred teasers, the locked hour-by-hour row and the covered dial (2026-09-24).
    expect(guarded).toBe(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The proof loop closes
// ═══════════════════════════════════════════════════════════════════════════

describe('slider-to-pin update loop', () => {
  const refresh = codeOnly(region('const refreshOwnerPublishedScore = async () => {', 'const handleSetBusyNow'));

  it('the refresh reads the consumer endpoint and writes all three surfaces', () => {
    expect(refresh).toContain('getCrowdPrediction(pid)');
    expect(refresh).toContain('setCrowdPredictions(prev');
    expect(refresh).toContain('setAllVenues(prev');
    // Tagged with the place it describes; the card reads only its own tag.
    expect(refresh).toContain('setCrowdData(data ? { ...data, forPlaceId: pid } : null)');
  });

  it('both set and clear trigger the refresh', () => {
    const setFn = codeOnly(region('const handleSetBusyNow = async () => {', 'const handleClearBusyNow'));
    const clearFn = codeOnly(region('const handleClearBusyNow = async () => {', '// The venue logo is one of'));
    expect(setFn).toContain('refreshOwnerPublishedScore()');
    expect(clearFn).toContain('refreshOwnerPublishedScore()');
  });

  it('the slider state loads on the map tab, not only on analytics', () => {
    expect(APP).toContain("if ((venueTab !== 'analytics' && venueTab !== 'map') || !venueProfile) return;");
  });

  it('the slider card is one definition shared by both tabs', () => {
    // Same reasoning as the consumer card above: the call count below is the
    // "one definition, two tabs" property, and pinning an empty parameter list
    // here would only mean this test fails on the day somebody gives the card
    // an option. The declaration has to exist; how many arguments it takes is
    // not what this test is about.
    expect(APP).toMatch(/const renderBusyNowCard = \([^)]*\) => \{/);
    const calls = codeOnly(APP).split('renderBusyNowCard()').length - 1;
    expect(calls).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. The map itself: owner pin marked, no geolocation theater
// ═══════════════════════════════════════════════════════════════════════════

describe('dashboard map behavior', () => {
  it('the tab bar carries the Map tab and scrolls instead of overflowing 320px', () => {
    const tabs = region('const venueTabs = [', '];');
    expect(tabs).toContain("{ id: 'map', label: 'Map', icon: Icons.map }");
    const strip = region('{venueTabs.map(tab => (', '))}');
    expect(strip).toContain("flex: '1 0 auto'");
    const bar = region('{/* Tab Navigation */}', '{venueTabs.map');
    expect(bar).toContain("overflowX: 'auto'");
  });

  it("the owner's own pin is marked, permanently, not zoom-gated", () => {
    expect(APP).toContain("chip.textContent = 'Your venue';");
    expect(APP).toContain('.mlb-owner-chip');
    // The chip class must not appear inside the zoom-tier gate that hides
    // ordinary labels below the "hi" tier.
    expect(APP).not.toContain('[data-zoom-tier="hi"] .mlb-owner-chip');
  });

  it('the dashboard map never asks for the phone location', () => {
    // The venue's position is the venue's listing, not the owner's phone. A
    // geolocation prompt on a dashboard tab would be permission theater.
    expect(APP).toContain('followUser={false}');
    // The property, not the spelling, for the same reason the initialCenter
    // line below already says so. What the dashboard needs is that a false
    // followUser short-circuits the watch before watchPosition is reached. The
    // exact characters of that condition were pinned here, and the Settings
    // location switch added a third term to it on 2026-08-26, so this read as
    // the dashboard asking for a location when nothing about the dashboard had
    // changed. `!followUser` is still the second test in the guard and still
    // returns; anything else in the condition is somebody else's rule.
    //
    // The tail is [^\n]* rather than [^)]* because the availability check is a
    // CALL now (`!geolocationAvailable()`, the shim that keeps WKWebView from
    // raising its own "localhost" prompt), and a term with parentheses in it
    // broke a pattern that had assumed the condition contained none. The rest
    // of the line is still somebody else's rule.
    // Position-independent now. The guard gained `!mapVisible` at the FRONT on
    // 2026-09-22 — the watch was running for the whole session behind a map
    // parked at visibility:hidden — and pinning `!followUser` as the second
    // term made that read as the dashboard's rule changing when nothing about
    // the dashboard had. What this test needs is only that a false followUser
    // returns before watchPosition; where it sits among the other terms is
    // somebody else's rule, which is what the note above already says.
    expect(APP).toMatch(/if \([^\n]*!followUser[^\n]*\) return;/);
    // The property, not the spelling: initialCenter has to short-circuit the
    // geolocation call. That expression gained a second skip on 2026-08-26 for
    // the Settings location switch, and pinning its exact characters made this
    // read as broken when the dashboard's behaviour had not changed at all.
    expect(APP).toContain('initialCenter ? { lat: initialCenter.lat, lng: initialCenter.lng }');
    expect(APP).toMatch(/const located = \(initialCenter \|\|[^)]*\)/);
    /* The property again, not the characters, for the same reason the three
       assertions above it were loosened. followUser has to be a required term
       in front of the My Location button, so a dashboard map never offers a
       control whose only job is to ask for the phone's position. It gained a
       second term on 2026-09-22 (the control is also withheld when the map
       surface is too short to show it), which narrows the guard further and
       cannot weaken this rule. What is pinned is that followUser leads the
       condition and nothing is ORed around it. */
    expect(APP).toMatch(/\{followUser &&[^|\n]*\(\s*\n\s*<button aria-label="My Location"/);
  });

  it('the map mounts centered on the venue with the consumer pin list', () => {
    const mapTab = region("{venueTab === 'map' && (", "{venueTab === 'analytics' && !can.analytics");
    expect(mapTab).toContain('venues={allVenues}');
    expect(mapTab).toContain('ownerPlaceId={venueProfile?.google_place_id || null}');
    expect(mapTab).toContain('initialCenter={venueMapState.center}');
  });
});


describe('the settings tab, venue-owner audit 2026-09-05', () => {
  it('shows when an incoming group is coming, from event_time, and not the dead date/time keys', () => {
    expect(APP).toContain('incomingWhen(flock.event_time)');
    expect(APP).not.toMatch(/flock\.date \?/);
    expect(APP).not.toMatch(/flock\.time \?/);
  });

  it('labels an incoming group by where its plan stands', () => {
    // The feed sends a confirmed plan only to the venue it is locked in at, so
    // the other badge is a plan still deciding with this venue in the running.
    expect(APP).toContain("{flock.status === 'confirmed' ? 'Confirmed' : 'Considering you'}");
    expect(APP).not.toContain("{flock.status === 'confirmed' ? 'Confirmed' : 'Active'}");
    // The tile under it counts the same feed, named by its window
    // (landingPageClaims pins that wording).
    expect(APP).toContain('flocks, now and the week ahead');
  });

  it('carries the one notification switch whose send exists, wired to notification_prefs.weekly', () => {
    // The Monday email reads notification_prefs.weekly; PUT /api/venue-profile
    // is its only writer; the unsubscribe page and the email footer name the
    // switch "the Monday email", as the switch names itself. One switch, no
    // dead ones.
    expect(APP).toContain('aria-label="Monday email"');
    expect(APP).toContain('updateVenueProfile({ notificationPrefs: { weekly } })');
    expect(APP).toContain("checked={venueProfile?.notification_prefs?.weekly === true}");
    expect(APP).not.toMatch(/notificationPrefs: \{ (bookings|reviews)/);
  });
});


describe('the reviews tab, venue-owner audit 2026-09-05', () => {
  it('offers the page below the one on screen, and only while the server says there is one', () => {
    expect(APP).toContain('{venueReviewsData.hasMore && (');
    expect(APP).toContain('Show older reviews');
    expect(APP).toContain('loadOlderVenueReviews(venueReviewsData.nextBefore)');
    const button = APP.slice(APP.indexOf('{venueReviewsData.hasMore && ('), APP.indexOf('Show older reviews') + 40);
    expect(button).not.toContain('—');
    expect(button).toContain('Loading older reviews');
  });
});
