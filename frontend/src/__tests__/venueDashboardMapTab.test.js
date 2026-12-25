/** Venue dashboard map tab — the owner sees their venue exactly as consumers do. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

const VenueDashboard = require('../screens/VenueDashboard').default;
const ExploreScreen = require('../screens/ExploreScreen').default;
const { dashboardProps } = require('./helpers/tools.cjs');
const { exploreProps } = require('./helpers/screenProps.cjs');

const dashboard = (over) => {
  const props = dashboardProps(over);
  return { ...render(<VenueDashboard {...props} />), props };
};

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  // APPENDED, not inserted before App.js: the regions below walk forward from a marker,
  // and a file ahead of it would cut them short.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8')
  // Appended last, for the same reason the card is appended rather than inserted.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');

// The card body on its own.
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


describe('one venue card for every map surface', () => {
  it('Discover renders the card through the shared function', () => {
    const card = jest.fn(() => <div>the venue card</div>);
    const { rerender } = render(<ExploreScreen {...exploreProps({ renderConsumerVenueCard: card })} />);
    expect(screen.getByText('the venue card')).toBeTruthy();
    expect(card).toHaveBeenLastCalledWith();
    rerender(<ExploreScreen {...exploreProps({ renderConsumerVenueCard: card, showConnectPanel: true })} />);
    expect(screen.queryByText('the venue card')).toBeNull();
  });

  it('the dashboard map tab renders the card as owner view', () => {
    const card = jest.fn(() => <div>the venue card</div>);
    dashboard({ venueTab: 'map', venueMapState: { available: true, center: { lat: 40, lng: -75 } }, renderConsumerVenueCard: card });
    expect(screen.getByText('the venue card')).toBeTruthy();
    expect(card).toHaveBeenLastCalledWith({ venueOwnerView: true });
  });
});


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

  it('a failed lookup says so and offers a real retry', () => {
    const { props } = dashboard({ venueTab: 'map', venueMapState: { available: false, reason: 'load_failed' } });
    expect(screen.getByText("The map couldn't load")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.loadVenueMap).toHaveBeenCalledTimes(1);
  });
});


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
    // utils/venueLabel.js decides what a venue is called ("the bar says" vs "the cafe
    // says").
    expect(card).toContain("cd.ownerReport.noun");
    // The nearby list's attribution reads the same field.
    expect(card).toContain("v.ownerReport?.noun");
    expect(card).not.toMatch(/bar says/i);
  });

  it('the locked-forecast tease does not open the consumer paywall on a venue account', () => {
    expect(card).not.toContain("e.stopPropagation(); setPaywallTrigger('forecast'");
    // The venue rides along so the trip back from Stripe reopens this card.
    const guarded = card.split("if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id)").length - 1;
    // Three blurred teasers, the locked hour-by-hour row and the covered dial.
    expect(guarded).toBe(5);
  });
});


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
    const clearFn = codeOnly(region('const handleClearBusyNow = async () => {', 'const venueLogoPlaceId'));
    expect(setFn).toContain('refreshOwnerPublishedScore()');
    expect(clearFn).toContain('refreshOwnerPublishedScore()');
  });

  it('the slider state loads on the map tab, not only on analytics', () => {
    expect(APP).toContain("if ((venueTab !== 'analytics' && venueTab !== 'map') || !venueProfile) return;");
  });

  it('the slider card is one definition shared by both tabs', () => {
    for (const venueTab of ['analytics', 'map']) {
      const { unmount } = dashboard({ venueTab, venueBusyNow: { available: true } });
      expect(screen.getAllByRole('slider')).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Set live number' })).toBeTruthy();
      unmount();
    }
  });
});


describe('dashboard map behavior', () => {
  it('the tab bar carries the Map tab and scrolls instead of overflowing 320px', () => {
    const { props } = dashboard({ venueTab: 'events' });
    const tab = screen.getByRole('button', { name: 'Map' });
    fireEvent.click(tab);
    expect(props.setVenueTab).toHaveBeenCalledWith('map');
    expect(tab.style.flex).toBe('1 0 auto');
    expect(tab.parentElement.style.overflowX).toBe('auto');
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

  it('the map mounts centered on the venue with the consumer pin list', () => {
    const mapTab = region("{venueTab === 'map' && (", "{venueTab === 'analytics' && !can.analytics");
    expect(mapTab).toContain('venues={allVenues}');
    expect(mapTab).toContain('ownerPlaceId={venueProfile?.google_place_id || null}');
    expect(mapTab).toContain('initialCenter={venueMapState.center}');
  });
});


describe('the settings tab', () => {
  it('shows when an incoming group is coming, from event_time, and not the dead date/time keys', () => {
    expect(APP).toContain('incomingWhen(flock.event_time)');
    expect(APP).not.toMatch(/flock\.date \?/);
    expect(APP).not.toMatch(/flock\.time \?/);
  });

  it('labels an incoming group by where its plan stands', () => {
    // The feed sends a confirmed plan only to the venue it is locked in at, so
    // the other badge is a plan still deciding with this venue in the running.
    dashboard({ venueTab: 'events', realIncomingFlocks: [{ id: 1, title: 'Friday crew', status: 'voting' }, { id: 2, title: 'Birthday', status: 'confirmed' }] });
    const badge = (title) => screen.getByText(title).parentElement.nextElementSibling.textContent;
    expect(badge('Friday crew')).toBe('Considering you');
    expect(badge('Birthday')).toBe('Confirmed');
  });

  it('carries the one notification switch whose send exists, wired to notification_prefs.weekly', () => {
    expect(APP).toContain('aria-label="Monday email"');
    expect(APP).toContain('updateVenueProfile({ notificationPrefs: { weekly } })');
    expect(APP).toContain("checked={venueProfile?.notification_prefs?.weekly === true}");
    expect(APP).not.toMatch(/notificationPrefs: \{ (bookings|reviews)/);
  });
});


describe('the reviews tab', () => {
  it('offers the page below the one on screen, and only while the server says there is one', () => {
    expect(APP).toContain('{venueReviewsData.hasMore && (');
    expect(APP).toContain('Show older reviews');
    expect(APP).toContain('loadOlderVenueReviews(venueReviewsData.nextBefore)');
    const button = APP.slice(APP.indexOf('{venueReviewsData.hasMore && ('), APP.indexOf('Show older reviews') + 40);
    expect(button).not.toContain('—');
    expect(button).toContain('Loading older reviews');
  });
});
