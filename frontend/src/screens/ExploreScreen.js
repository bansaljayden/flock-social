import React from 'react';
import { VENUE_FILTERS, filterWord, venueMatchesCategory } from '../lib/venueCategory';
import { AnimatePresence } from 'framer-motion';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import InviteFriendButton from '../components/ui/InviteFriendButton';
import { GoogleMapsMark } from '../components/ui/GoogleCredit';
import { onVenuePhotoError } from '../lib/venuePhoto';
import { eventDistanceKm, formatEventDistance, eventTimeZoneLabel } from '../lib/eventWhereWhen';
import { formatDistance, haversineKm, nearestFirst } from '../lib/distance';
import { CategoryGlyph, categorizeVenueTypes, glyphCategoryFor } from '../lib/categoryGlyph';
import { useTableSummaries } from '../lib/tableSummaries';
import { searchRetryHelps } from '../lib/searchRetry';
import TableAvailability from '../components/venue/TableAvailability';
import { SkeletonRow, SkeletonStatus, EventCardSkeleton } from '../components/ui/Skeleton';
import { getEventDetails, userMessage } from '../services/api';
import { initialOf } from '../lib/initialOf';

// "1 result" / "All 12 results" on the map chip, "See 1 result" / "See all 12" in the list.
export const resultsChipLabel = (n) => (n === 1 ? '1 result' : `All ${n} results`);
export const seeAllLabel = (n) => (n === 1 ? 'See 1 result' : `See all ${n}`);

export default function ExploreScreen({
  DialogBehavior,
  EmptyMark,
  ListSkeleton,
  MapLibreMapView,
  REVIEW_HIDE_LOCATION_BANNER,
  fmtMoney,
  BottomNav,
  SafetyButton,
  activeVenue,
  activitiesLoading,
  allVenues,
  budgetFilteredVenues,
  budgetStatus,
  calcDistance,
  category,
  categoryExpanded,
  colors,
  confirmClick,
  connectResults,
  connectSearch,
  SearchInputLocal,
  connectSearchError,
  connectSearching,
  inviteFromSearch,
  inviteWaiting,
  // How far SOS reaches over the map's bottom left corner, so the Google mark stands above it.
  discoverMapLeftClear,
  discoverNavOpen,
  eventsSearchQuery,
  eventsSearchTimerRef,
  featuredEvents,
  featuredEventsError,
  featuredEventsLoading,
  fetchFeaturedEvents,
  flockMemberLocations,
  friendStatuses,
  getMaxPriceLevel,
  handleConnectSearch,
  handleSendFriendRequest,
  handleVenueQueryChange,
  isDark,
  loadVenuesAtLocation,
  locationEnabled,
  isExploreVisible = true,
  locationError,
  locationLoading,
  mapVenuesLoaded,
  openUserProfile,
  openVenueDetail,
  pickingVenueForCreate,
  pickingVenueForDm,
  pickingVenueForFlockId,
  pickCancelsTo = 'chatDetail',
  pickSuggests,
  renderConsumerVenueCard,
  requestUserLocation,
  setActiveVenue,
  setCategory,
  setCategoryExpanded,
  setConnectResults,
  setConnectSearch,
  setCurrentScreen,
  setCurrentTab,
  setDiscoverNavOpen,
  setEventDetail,
  setEventDetailError,
  setEventDetailLoading,
  setEventsSearchQuery,
  setLocationError,
  setMapVenuesLoaded,
  setPickingVenueForCreate,
  setPickingVenueForDm,
  setPickingVenueForFlockId,
  setSelectedFlockId,
  setSelectedVenueForCreate,
  setShowConnectPanel,
  setShowEventsView,
  setShowSearchDropdown,
  setShowSearchResults,
  setVenueLoadError,
  setVenueQuery,
  setVenueResults,
  sharingLocationForFlock,
  showConnectPanel,
  showEventsView,
  showSearchDropdown,
  startNewDmWithUser,
  stopLocationSharing,
  // The flock a venue is being picked for, else two.
  tableParty,
  toggleLocation,
  userLocation,
  venueLoadError,
  venueQuery,
  venueResults,
  // The query the rows on screen answer, and the cancel for a search still waiting to go.
  venueResultsFor = '',
  venueSearching,
  cancelPendingVenueSearch,
  runVenueSearchNow,
  // Typing alone never moves the map.
  commitVenueSearch,
  commitVenueResults,
  requestMapFit,
  mapFitRequest = null,
  // A committed query, or '' for the places around a point.
  pinsFor = '',
}) {
  // Each read writes only while it is still the newest one.
  const eventDetailAskRef = React.useRef(0);

  const [eventsDrawerHeld, setEventsDrawerHeld] = React.useState(false);
  const eventsDrawerMounted = showEventsView || eventsDrawerHeld;
  React.useEffect(() => {
    if (showEventsView) { setEventsDrawerHeld(true); return undefined; }
    if (!eventsDrawerHeld) return undefined;
    const t = setTimeout(() => setEventsDrawerHeld(false), 350);
    return () => clearTimeout(t);
  }, [showEventsView, eventsDrawerHeld]);

  const rowsStale = venueResults.length > 0 && (venueSearching || venueResultsFor !== venueQuery.trim());
  // Words whose search has not gone yet.
  const searchOwed = venueQuery.trim().length >= 2 && venueResultsFor !== venueQuery.trim() && !venueLoadError;
  // The one test the list and the map's count chip both read.
  const searchListOpen = showSearchDropdown && (venueSearching || venueResults.length > 0 || (venueQuery.trim().length >= 2 && !venueSearching && venueResults.length === 0));
  const maxPriceLevel = budgetStatus?.isReady && budgetStatus?.ceiling ? getMaxPriceLevel(budgetStatus.ceiling) : 4;
  const withinBudget = (v) => !v.price_level || v.price_level <= maxPriceLevel;
  // The answer as the list it opens draws it: each place once, under the budget, and in the
  // filter by the category its pin is given (venuesToMapPins).
  const answerPlaces = (() => {
    const seen = new Set();
    return venueResults.filter((v) => {
      if (!v || seen.has(v.place_id)) return false;
      seen.add(v.place_id);
      return true;
    });
  })();
  const inBudget = answerPlaces.filter(withinBudget);
  const shownResults = inBudget.filter((v) => venueMatchesCategory({ ...v, category: categorizeVenueTypes(v.types) }, category));

  const boxWords = venueQuery.trim();
  const boxAheadOfPins = boxWords.length >= 2 && boxWords !== pinsFor;
  const boxAnswerInHand = boxAheadOfPins && venueResultsFor === boxWords && !venueSearching && !venueLoadError;
  // A failed search for the words still in the box is asked again as that search, not as "near me".
  const boxSearchFailed = !!venueLoadError && boxWords.length >= 2 && venueResultsFor === boxWords && venueResults.length === 0 && !venueSearching;
  const chipCount = (() => {
    // What the pins show, the category filter included.
    if (!boxAheadOfPins) {
      const list = budgetFilteredVenues || [];
      return category && category !== 'All' ? list.filter((v) => venueMatchesCategory(v, category)).length : list.length;
    }
    return boxAnswerInHand ? shownResults.length : 0;
  })();

  // Rows that answer an older query send the search the box is owed.
  const onSearchKeyDown = (e) => {
    if (e.key !== 'Enter' || e.nativeEvent?.isComposing) return;
    e.preventDefault();
    if (venueQuery.trim().length < 2) return;
    if (typeof commitVenueSearch === 'function') commitVenueSearch();
    if (!showSearchDropdown) setShowSearchDropdown(true);
    if (e.currentTarget && typeof e.currentTarget.blur === 'function') e.currentTarget.blur();
  };

  const reopenSearchList = () => {
    if (discoverNavOpen) setDiscoverNavOpen(false);
    const q = venueQuery.trim();
    if (q.length < 2) return;
    if (!showSearchDropdown) setShowSearchDropdown(true);
    if (venueResultsFor !== q && !venueSearching && typeof runVenueSearchNow === 'function') runVenueSearchNow();
  };

  const tableSummaries = useTableSummaries(
    [...allVenues.map((v) => v.place_id), ...venueResults.map((v) => v.place_id)],
    tableParty,
    isExploreVisible,
  );

  return (
    <div key="explore-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--pill-bg)' }}>
      {/* The title is the map itself. */}
      <h1 className="sr-only">Discover</h1>
      {pickingVenueForCreate && (
        <div style={{ padding: '10px 14px', background: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, boxShadow: '0 2px 8px rgba(13,40,71,0.10)' }}>
          <span style={{ color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.mapPin('white', 14)} {pickSuggests ? 'Tap a venue to suggest' : 'Tap venue to select'}</span>
          <button className="hit44 glass-btn glass-secondary" onClick={() => { setPickingVenueForCreate(false); if (pickingVenueForDm) { setPickingVenueForDm(false); setCurrentTab('chat'); setCurrentScreen('dmDetail'); } else if (pickingVenueForFlockId) { setSelectedFlockId(pickingVenueForFlockId); setPickingVenueForFlockId(null); setCurrentTab('chat'); setCurrentScreen(pickCancelsTo); } else { setCurrentTab('home'); setCurrentScreen('create'); } }} style={{ backgroundColor: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 'var(--r-md)', padding: '4px 12px', color: 'white', fontSize: 'var(--t-meta)', cursor: 'pointer', fontWeight: '500', transition: 'opacity 0.2s ease' }}>Cancel</button>
        </div>
      )}

      <div style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: '6px', backgroundColor: 'var(--bg-card-solid)', boxShadow: '0 2px 12px rgba(0,0,0,0.08)', zIndex: 20, flexShrink: 0 }}>
        <div style={{ flex: 1, position: 'relative' }}>
          <input aria-label="Search venues" key="search-input" id="search-input" type="text" enterKeyHint="search" value={venueQuery} onChange={(e) => handleVenueQueryChange(e.target.value)} onClick={reopenSearchList} onKeyDown={onSearchKeyDown} placeholder={discoverNavOpen ? 'Search' : 'Search places'} style={{ width: '100%', padding: '12px 14px 12px 38px', paddingRight: venueQuery ? '36px' : '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', border: `2px solid ${venueQuery ? colors.navy : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', transition: 'opacity 0.2s ease', fontWeight: '500' }} autoComplete="off" />
          <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', transition: 'opacity 0.2s ease' }}>{Icons.search(venueQuery ? colors.navy : colors.textTertiary, 16)}</span>
          {venueQuery && (
            <button aria-label="Clear search" className="hit44" onClick={() => { setVenueQuery(''); setVenueResults([]); setShowSearchDropdown(false); setShowSearchResults(false); setActiveVenue(null); const lat = parseFloat(localStorage.getItem('flock_user_lat')); const lng = parseFloat(localStorage.getItem('flock_user_lng')); if (lat && lng) { setMapVenuesLoaded(false); loadVenuesAtLocation(lat, lng); } else { setMapVenuesLoaded(false); requestUserLocation(false); } }} title="Clear search" style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x('#64748b', 16)}</button>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          <div style={{ display: 'flex', gap: '4px', overflow: 'hidden', maxWidth: discoverNavOpen ? '124px' : '0px', opacity: discoverNavOpen ? 1 : 0, visibility: discoverNavOpen ? undefined : 'hidden', transition: `max-width 0.3s ease, opacity 0.25s ease, visibility 0s linear ${discoverNavOpen ? '0s' : '0.3s'}` }}>
            <button aria-label="Recenter the map on me" className="hit44" onClick={() => { setDiscoverNavOpen(false); setMapVenuesLoaded(false); setVenueQuery(''); setVenueResults([]); setShowSearchDropdown(false); setShowSearchResults(false); setActiveVenue(null); requestUserLocation(true); }} style={{ width: '36px', height: '36px', minWidth: '36px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', animation: locationLoading ? 'spin 1s linear infinite' : 'none' }}>{Icons.crosshair('var(--text-primary)', 15)}</button>
            <button aria-label="Events" className="hit44" onClick={() => { setDiscoverNavOpen(false); setShowEventsView(true); setActiveVenue(null); if (userLocation && !featuredEventsLoading) { fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`); } }} style={{ width: '36px', height: '36px', minWidth: '36px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.zap('var(--text-primary)', 15)}</button>
            <button aria-label="Friends" className="hit44" onClick={() => { setDiscoverNavOpen(false); setShowConnectPanel(true); }} style={{ width: '36px', height: '36px', minWidth: '36px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.users('var(--text-primary)', 15)}</button>
          </div>
          <button aria-label="Events and friends" aria-expanded={discoverNavOpen} className="hit44" onClick={() => setDiscoverNavOpen(!discoverNavOpen)} style={{ height: '42px', minWidth: discoverNavOpen ? '42px' : 'auto', width: discoverNavOpen ? '42px' : 'auto', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', padding: discoverNavOpen ? '0' : '0 10px', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)', flexShrink: 0, transition: 'all 0.3s ease' }}>{discoverNavOpen ? Icons.x('var(--text-primary)', 16) : <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', whiteSpace: 'nowrap' }}>Events &amp; friends</span>}</button>
        </div>
      </div>

      {/* Covers the whole wait: the device's fix, then the venue search. */}
      {(locationLoading || (locationEnabled && !!userLocation && !mapVenuesLoaded && !locationError && !venueLoadError)) && (
        <div style={{ position: 'relative', zIndex: 25, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ flexShrink: 0, display: 'flex' }}>{Icons.mapPin('var(--text-tertiary)', 16)}</span>
          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1, minWidth: 0, lineHeight: 1.5 }}>{locationLoading ? 'Finding where you are. Venues near you show up once that lands.' : 'Finding venues near you.'}</p>
        </div>
      )}
      {activitiesLoading === true && !locationLoading && (
        <div style={{ position: 'relative', zIndex: 25, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ flexShrink: 0, display: 'flex' }}>{Icons.mapPin('var(--text-tertiary)', 16)}</span>
          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1, minWidth: 0, lineHeight: 1.5 }}>Finding things to do near you.</p>
        </div>
      )}
      {!locationLoading && !locationEnabled && (
        <div style={{ position: 'relative', zIndex: 25, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ flexShrink: 0, display: 'flex' }}>{Icons.mapPin('var(--text-tertiary)', 16)}</span>
          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1, minWidth: 0, lineHeight: 1.5 }}>Location services are off, so venues are not sorted by distance and the map does not show where you are. Search still works. Continue to use your location.</p>
          <button className="hit44" onClick={() => { toggleLocation(true); setMapVenuesLoaded(false); }} style={{ flexShrink: 0, padding: '7px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Continue</button>
        </div>
      )}

      {/* An empty map reads as broken, so say there is nothing nearby and what to do; a typed search says its own. */}
      {!locationLoading && locationEnabled && !locationError && !venueLoadError && mapVenuesLoaded && allVenues.length === 0 && venueQuery.trim().length === 0 && (
        <div style={{ position: 'relative', zIndex: 25, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <BirdieStill size={48} style={{ flexShrink: 0 }} />
          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1, minWidth: 0, lineHeight: 1.5 }}>No venues on Flock's map right here yet. Search a place by name.</p>
        </div>
      )}

      {!locationLoading && locationEnabled && (locationError || venueLoadError) && !(boxSearchFailed && searchListOpen && !locationError) && !REVIEW_HIDE_LOCATION_BANNER && (
        <div style={{ position: 'relative', zIndex: 25, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <BirdieStill size={48} style={{ flexShrink: 0 }} />
          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1, minWidth: 0, lineHeight: 1.5 }}>{locationError || venueLoadError}</p>
          {!/again in \d+/i.test(venueLoadError || '') && !(!locationError && /turned off right now/i.test(venueLoadError || '')) && <button className="hit44" onClick={() => { if (boxSearchFailed && !locationError) { commitVenueSearch(); return; } setLocationError(''); setVenueLoadError(''); setMapVenuesLoaded(false); requestUserLocation(true); }} style={{ flexShrink: 0, padding: '7px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>}
        </div>
      )}

      {searchListOpen && (
        <div style={{ position: 'relative', zIndex: 30, backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', maxHeight: '260px', overflowY: 'auto' }}>
          {/* Rows that answer an older query get a 2px line while the search runs. */}
          {rowsStale && (
            <div className="search-progress" role="status" data-search-progress="true">
              <span className="sr-only">Searching venues</span>
            </div>
          )}
          {(venueSearching || searchOwed) && venueResults.length === 0 && (
            <div style={{ padding: '8px 12px 4px' }}>
              <ListSkeleton count={3} thumb={44} thumbRadius="var(--r-sm)" label="Searching venues" />
            </div>
          )}
          {shownResults.length > 0 && (
            <div aria-busy={rowsStale || undefined} style={{ padding: '4px 12px 8px', opacity: rowsStale ? 0.5 : 1, transition: 'opacity 0.15s ease' }}>
              <button
                className="hit44 glass-btn glass-navy"
                onClick={() => { setShowSearchResults(true); setShowSearchDropdown(false); if (typeof commitVenueResults === 'function') commitVenueResults(); }}
                style={{ width: '100%', padding: '11px 14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', margin: '4px 0 8px', transition: 'opacity 0.2s', boxShadow: '0 2px 8px rgba(13,40,71,0.10)' }}
              >
                {Icons.filter('white', 13)}
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'white' }}>{seeAllLabel(shownResults.length)}</span>
                {Icons.arrowRight('white', 14)}
              </button>
              {nearestFirst(shownResults, userLocation, venueResultsFor).slice(0, 4).map((venue) => (
                <button
                  key={venue.place_id}
                  onClick={() => {
                    // The keyboard goes down with the list.
                    const box = document.getElementById('search-input');
                    if (box && typeof box.blur === 'function') box.blur();
                    // A search still waiting to go would reopen this list under the sheet.
                    if (typeof cancelPendingVenueSearch === 'function') cancelPendingVenueSearch();
                    setShowSearchDropdown(false);
                    // The answer becomes the map's pins, and the map goes to this place.
                    if (typeof commitVenueResults === 'function') commitVenueResults(venue);
                    openVenueDetail(venue.place_id, { name: venue.name, formatted_address: venue.formatted_address, place_id: venue.place_id, rating: venue.rating, price_level: venue.price_level, photo_url: venue.photo_url, photo_attribution: venue.photo_attribution || null });
                  }}
                  style={{ width: '100%', padding: '10px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', cursor: 'pointer', textAlign: 'left', marginBottom: '6px', transition: 'background-color 0.15s' }}
                  onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'var(--bg-hover)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)'; }}
                >
                  <div data-row-thumb="true" style={{ position: 'relative', width: '48px', height: '48px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--pill-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, overflow: 'hidden' }}>
                    <CategoryGlyph category={glyphCategoryFor(venue.types)} color={colors.navyMid || 'var(--text-secondary)'} size={20} />
                    {venue.photo_url && (
                      <img src={venue.photo_url} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} onError={onVenuePhotoError} />
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontWeight: '600', fontSize: 'var(--t-label)', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.name}</p>
                    {tableSummaries[venue.place_id] && (
                      <TableAvailability summary={tableSummaries[venue.place_id]} party={tableParty} compact style={{ marginTop: '2px' }} />
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px', flexWrap: 'wrap' }}>
                      {venue.rating && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>{venue.rating} {Icons.starFilled('currentColor', 12)}</span>}
                      {venue.user_ratings_total > 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>({venue.user_ratings_total})</span>}
                      {/* > 0: Google's "free" level is 0, and React prints a 0. */}
                      {venue.price_level > 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500' }}>{'$'.repeat(venue.price_level)}</span>}
                      {userLocation && venue.location && (
                        <span style={{ fontSize: 'var(--t-meta)', color: colors.steel, fontWeight: '500' }}>{formatDistance(haversineKm(userLocation.lat, userLocation.lng, venue.location.latitude, venue.location.longitude))}</span>
                      )}
                    </div>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.formatted_address}</p>
                  </div>
                  <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '3px' }}>
                    {Icons.chevronRight(colors.navyMid, 16)}
                  </div>
                </button>
              ))}
              {/* Google Maps data off a Google map. */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 2px 0' }}>
                <GoogleMapsMark />
              </div>
            </div>
          )}
          {/* An answer the budget or the filter leaves nothing of says which, as the list does. */}
          {answerPlaces.length > 0 && shownResults.length === 0 && (
            <BirdNote layout="row" bird={WARM_BIRD} size={48} body={inBudget.length === 0 ? (answerPlaces.length === 1 ? "The one spot here is above your group's budget, so it does not show. The search worked." : `All ${answerPlaces.length} spots here are above your group's budget, so none show. The search worked.`) : `No ${filterWord(category)} spots here. Pick another filter.`} style={{ padding: '12px 16px' }} />
          )}
          {!venueSearching && venueQuery.trim().length >= 2 && venueResults.length === 0 && venueLoadError && (
            <BirdNote layout="row" size={48} role="alert" body={venueLoadError} style={{ padding: '12px 16px' }} action={searchRetryHelps(venueLoadError) ? (
              <button className="hit44" onClick={commitVenueSearch} style={{ minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
            ) : null} />
          )}
          {!venueSearching && venueQuery.trim().length >= 2 && venueResults.length === 0 && !venueLoadError && !searchOwed && (
            <BirdNote layout="row" bird={WARM_BIRD} size={48} body="No venues found. Try a different search." style={{ padding: '12px 16px' }} />
          )}
        </div>
      )}


      <div onClick={() => { setShowSearchDropdown(false); }} style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
        {/* Tiles come from MapTiler, a paid plan billed by use past its allowance. */}
        <MapLibreMapView
          venues={allVenues}
          filterCategory={category}
          filterLoading={activitiesLoading === true}
          userLocation={userLocation}
          activeVenue={activeVenue}
          setActiveVenue={setActiveVenue}
          openVenueDetail={openVenueDetail}
          flockMemberLocations={flockMemberLocations}
          calcDistance={calcDistance}
          locationAllowed={locationEnabled}
          mapVisible={isExploreVisible}
          tableSummaries={tableSummaries}
          tableParty={tableParty}
          bottomLeftClear={discoverMapLeftClear}
          fitRequest={mapFitRequest}
        />

        {/* Words, and Stop: no pulsing dot and no "Live" label. */}
        {sharingLocationForFlock && (
          <div style={{
            position: 'absolute', top: '8px', left: '8px', right: '8px',
            padding: '8px 12px', borderRadius: 'var(--r-md)',
            backgroundColor: 'var(--nest-hero-bg)',
            display: 'flex', alignItems: 'center', gap: '8px',
            zIndex: 35, boxShadow: '0 1px 3px rgba(30,41,59,0.15)',
          }}>
            <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', margin: 0, flex: 1 }}>
              Sharing your location · {Object.keys(flockMemberLocations).length > 0 ? `${Object.keys(flockMemberLocations).length} member${Object.keys(flockMemberLocations).length > 1 ? 's' : ''} nearby` : 'Waiting for others...'}
            </p>
            <button className="hit44" onClick={stopLocationSharing} style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.15)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Stop</button>
          </div>
        )}

        {/* Follows the box when the pins are not its answer yet. */}
        {chipCount > 0 && !activeVenue && !showConnectPanel && !searchListOpen && (
          <button
            className="hit44 glass-btn"
            onClick={() => {
              setShowSearchResults(true);
              setShowSearchDropdown(false);
              if (boxAheadOfPins) { if (typeof commitVenueResults === 'function') commitVenueResults(); }
              else if (typeof requestMapFit === 'function') requestMapFit();
            }}
            style={{ position: 'absolute', top: sharingLocationForFlock ? '58px' : '12px', left: '12px', padding: '5px 10px', borderRadius: 'var(--r-sm)', border: isDark ? '1px solid rgba(15,23,42,0.35)' : '1px solid var(--border-default)', background: isDark ? '#f1ede0' : 'var(--bg-card-solid)', color: isDark ? '#1e293b' : 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', boxShadow: isDark ? '0 2px 10px rgba(0,0,0,0.45)' : 'var(--card-shadow-sm)' }}
          >
            {resultsChipLabel(chipCount)}
          </button>
        )}

        {showConnectPanel && (
          <div style={{ position: 'absolute', left: '8px', right: '8px', top: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', boxShadow: '0 2px 8px rgba(0,0,0,0.10)', zIndex: 40, maxHeight: '70%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: '12px', borderBottom: '1px solid var(--divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.users(colors.navy, 16)} Find your people</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowConnectPanel(false); setConnectSearch(''); setConnectResults([]); setCurrentScreen('addFriends'); }} style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', border: 'none', cursor: 'pointer', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy }}>See all</button>
                <button aria-label="Close" className="hit44" onClick={() => { setShowConnectPanel(false); setConnectSearch(''); setConnectResults([]); }} style={{ width: '28px', height: '28px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 14)}</button>
              </div>
            </div>

            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border-light)', flexShrink: 0 }}>
              <div style={{ position: 'relative' }}>
                {/* Local state, committed on a debounce: controlled, it re-rendered the whole
                    app per character. */}
                <SearchInputLocal aria-label="Search people by name"
                  type="text"
                  initialValue={connectSearch}
                  onCommit={handleConnectSearch}
                  placeholder="Search by name..."
                  style={{ width: '100%', padding: '10px 12px 10px 34px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${connectSearch ? colors.navy : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', fontWeight: '500', transition: 'opacity 0.2s ease' }}
                  autoComplete="off"
                />
                <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(connectSearch ? colors.navy : colors.textTertiary, 14)}</span>
                {connectSearch && (
                  <button aria-label="Clear search" className="hit44" onClick={() => { setConnectSearch(''); setConnectResults([]); }} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textTertiary, 14)}</button>
                )}
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
              {connectSearching && (
                <SkeletonStatus label="Searching people">
                  {['44%', '36%', '50%'].map((w) => (
                    <SkeletonRow key={w} thumb={42} lines={[w, '58%']} trailing={[{ width: 72, height: 28, radius: 'var(--r-pill)' }, { width: 76, height: 28, radius: 'var(--r-pill)' }]} padding="10px" gap={10} radius="var(--r-md)" marginBottom={8} style={{ border: 'none' }} />
                  ))}
                </SkeletonStatus>
              )}

              {/* Not "No users found" over a lookup that never completed. */}
              {!connectSearching && connectSearchError && (
                <BirdNote layout="row" size={48} role="status" body={connectSearchError} style={{ padding: '16px 8px' }} action={searchRetryHelps(connectSearchError) ? (
                  <button type="button" className="hit44" onClick={() => handleConnectSearch(connectSearch)} style={{ minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                ) : null} />
              )}

              {!connectSearching && !connectSearchError && connectSearch.trim().length >= 1 && connectResults.length === 0 && (
                <BirdNote layout="row" size={48} title={`No users found for "${connectSearch}"`} body="Not on Flock yet? Send them your code." action={<InviteFriendButton colors={colors} onClick={inviteFromSearch} waiting={inviteWaiting} />} style={{ padding: '12px 4px 16px' }} />
              )}

              {!connectSearching && connectResults.length > 0 && connectResults.map(user => {
                const status = friendStatuses[user.id] || 'none';
                return (
                  <div key={user.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', padding: '10px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)', marginBottom: '8px' }}>
                    <button className="hit44" aria-label={`About ${user.name}`} onClick={() => openUserProfile({ id: user.id, name: user.name, image: user.profile_image_url })} style={{ width: '42px', height: '42px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyMidBg, border: 'none', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-body)', fontWeight: '600', color: 'white', flexShrink: 0, cursor: 'pointer' }}>
                      {user.profile_image_url ? <img src={user.profile_image_url} alt="" style={{ width: '42px', height: '42px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(user.name)}
                    </button>
                    <div style={{ flex: '1 1 90px', minWidth: 0 }}>
                      <p style={{ fontWeight: '600', fontSize: 'var(--t-label)', color: colors.navy, margin: 0 }}>{user.name}</p>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '1px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.email}</p>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexShrink: 0, marginLeft: 'auto' }}>
                      {status === 'accepted' ? (
                        <span style={{ padding: '6px 12px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--accent-green-bg)', color: 'var(--accent-green-text)', fontSize: 'var(--t-meta)', fontWeight: '500' }}>Friends</span>
                      ) : status === 'pending' ? (
                        <span style={{ padding: '6px 12px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--pill-bg)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '500' }}>Pending</span>
                      ) : (
                        <button className="hit44 glass-btn glass-navy" onClick={(e) => { confirmClick(e); handleSendFriendRequest(user); }} style={{ padding: '6px 12px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', position: 'relative', overflow: 'hidden' }}>Add friend</button>
                      )}
                      <button className="hit44 glass-btn glass-secondary" onClick={() => {
                        setShowConnectPanel(false); setConnectSearch(''); setConnectResults([]);
                        startNewDmWithUser(user);
                      }} style={{ padding: '6px 12px', borderRadius: 'var(--r-pill)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Message</button>
                    </div>
                  </div>
                );
              })}

              {!connectSearching && connectSearch.trim().length === 0 && (
                <div style={{ textAlign: 'center', padding: '24px 16px' }}>
                  <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 10px' }}>{Icons.search(colors.navy, 22)}</div>
                  <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>Search for people</p>
                </div>
              )}
            </div>
          </div>
        )}

        <AnimatePresence>
        {!showConnectPanel && renderConsumerVenueCard()}
        </AnimatePresence>
      </div>

      {/* Clipped here, or moving focus scrolls the whole screen toward it. */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden', zIndex: showEventsView ? 45 : -1, pointerEvents: showEventsView ? 'auto' : 'none', visibility: showEventsView ? undefined : 'hidden', transition: `visibility 0s linear ${showEventsView ? '0s' : '0.35s'}` }}>
        {/* Conditional, because an unconditional marker would grab focus at app start. */}
        {showEventsView && <DialogBehavior modal={false} onClose={() => { clearTimeout(eventsSearchTimerRef.current); setShowEventsView(false); setEventsSearchQuery(''); }} />}
        <div style={{ position: 'absolute', inset: 0, backgroundColor: 'var(--bg-primary)', display: 'flex', flexDirection: 'column', transform: showEventsView ? 'translateX(0)' : 'translateX(100%)', transition: 'transform 0.35s cubic-bezier(0.4, 0, 0.2, 1)', willChange: 'transform' }}>
        {eventsDrawerMounted && (<>
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', flexShrink: 0 }}>
            <div style={{ padding: '12px 12px 8px', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button aria-label="Back" className="hit44" onClick={() => { clearTimeout(eventsSearchTimerRef.current); setShowEventsView(false); setEventsSearchQuery(''); }} style={{ width: '38px', height: '38px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'var(--bg-tertiary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'opacity 0.2s' }}>
                {Icons.arrowLeft(colors.navy, 18)}
              </button>
              <div style={{ flex: 1, position: 'relative' }}>
                {/* The typed value lives in the box, not in App.js. */}
                <SearchInputLocal aria-label="Search events"
                  type="text"
                  placeholder={userLocation ? 'Search events' : 'Turn on location first'}
                  disabled={!userLocation}
                  initialValue={eventsSearchQuery}
                  onCommit={(typed) => {
                    setEventsSearchQuery(typed);
                    // A search on its timer is for words no longer in the box.
                    clearTimeout(eventsSearchTimerRef.current);
                    if (typed.length >= 2 && userLocation) {
                      eventsSearchTimerRef.current = setTimeout(() => {
                        fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`, typed);
                      }, 280);
                    } else if (typed.length === 0 && userLocation) {
                      fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`);
                    }
                  }}
                  style={{ width: '100%', padding: '10px 14px 10px 36px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', border: `2px solid ${eventsSearchQuery ? '#F59E0B' : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', fontWeight: '500', transition: 'opacity 0.2s' }}
                  autoComplete="off"
                />
                <span style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(eventsSearchQuery ? '#F59E0B' : colors.textTertiary, 15)}</span>
                {eventsSearchQuery && (
                  <button aria-label="Clear search" className="hit44" onClick={() => {
                    clearTimeout(eventsSearchTimerRef.current);
                    setEventsSearchQuery('');
                    if (userLocation) fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`);
                  }} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }}>{Icons.x(colors.textTertiary, 14)}</button>
                )}
              </div>
            </div>
            <div style={{ padding: '0 14px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {Icons.zap('#F59E0B', 16)}
                <span style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy }}>Live events</span>
              </div>
              <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)' }}>{eventsSearchQuery ? 'Search results' : 'This week nearby'}</span>
            </div>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px 80px' }}>
            {featuredEventsLoading && (
              <SkeletonStatus label="Finding events near you">
                <EventCardSkeleton />
                <EventCardSkeleton />
                <EventCardSkeleton />
              </SkeletonStatus>
            )}
            {/* The retry stays here: the app never managed to ask. */}
            {!featuredEventsLoading && featuredEventsError && (
              <div role="alert" style={{ textAlign: 'center', padding: '40px 20px' }}>
                <BirdieStill size={80} style={{ margin: '0 auto' }} />
                <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-secondary)', margin: '12px 0' }}>{featuredEventsError}</p>
                {userLocation && (
                  <button className="hit44 glass-btn glass-navy" onClick={() => fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`, eventsSearchQuery)} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>
                )}
              </div>
            )}
            {/* Opened before there was a location to ask about. */}
            {!featuredEventsLoading && !featuredEventsError && !featuredEvents && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '40px 20px' }}>
                <EmptyMark name="steps" height={96} />
                <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-secondary)', margin: '12px 0 4px' }}>Events need your location</p>
                {/* The banner's own words talk about the map, so only its denial-or-not is
                    read. */}
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0 }}>
                  {locationLoading
                    ? 'Finding where you are. Events near you show up once that lands.'
                    : locationError
                      ? (/Settings/.test(locationError)
                        ? 'Location is off for Flock on this phone. Turn it on in Settings, then come back.'
                        : 'Could not get your location just now. Try again.')
                      : 'Flock uses your location to show what is on near you.'}
                </p>
                <button className="hit44" disabled={locationLoading} onClick={() => { if (!locationEnabled) toggleLocation(true); else requestUserLocation(true); }} style={{ marginTop: '14px', minHeight: '44px', padding: '10px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: locationLoading ? 'default' : 'pointer', opacity: locationLoading ? 0.6 : 1 }}>{locationLoading ? 'Finding where you are' : locationError ? 'Try again' : 'Continue'}</button>
              </div>
            )}
            {!featuredEventsLoading && !featuredEventsError && featuredEvents && featuredEvents.length === 0 && (
              <div style={{ textAlign: 'center', padding: '40px 20px' }}>
                <BirdieStill bird={WARM_BIRD} size={80} style={{ margin: '0 auto' }} />
                <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-secondary)', margin: '12px 0 4px' }}>No events found nearby</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0 }}>Try searching for a specific event or artist</p>
              </div>
            )}
            {!featuredEventsLoading && (featuredEvents || []).filter(event => !event.datetime_utc || Date.parse(event.datetime_utc) > Date.now()).map(event => {
              const eventDate = event.date ? new Date(event.date + 'T' + (event.time || '00:00:00')) : null;
              const dateStr = eventDate ? eventDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '';
              const timeStr = event.time ? new Date('2000-01-01T' + event.time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
              // The venue's zone when that is not the viewer's (lib/eventWhereWhen.js).
              const timeZoneLabel = timeStr ? eventTimeZoneLabel(event) : null;
              const categoryColors = { concert: '#4a7ba7', sports: '#22C55E', arts: '#EC4899', comedy: '#F59E0B', festival: '#EF4444', film: '#3B82F6', other: colors.navy };
              const catColor = categoryColors[event.category] || colors.navy;
              const headerArt = typeof event.image_url === 'string'
                && /^https?:\/\//i.test(event.image_url)
                && !/["'()\\\s]/.test(event.image_url)
                ? event.image_url
                : null;
              const dist = eventDistanceKm(event, userLocation);

              return (
                <div
                  key={event.id}
                  style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-default)', marginBottom: '10px', overflow: 'hidden', boxShadow: '0 2px 10px rgba(0,0,0,0.04)' }}
                >
                  <div style={{
                    position: 'relative',
                    height: '132px',
                    backgroundColor: catColor,
                    backgroundImage: headerArt
                      ? `linear-gradient(rgba(0,0,0,0.10), rgba(0,0,0,0.62)), url("${headerArt}")`
                      : `linear-gradient(140deg, ${catColor} 0%, ${colors.navy} 100%)`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '10px',
                  }}>
                    {/* Flat, at the 0.62 the header's own gradient ends on. */}
                    <span style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(0,0,0,0.62)', fontSize: 'var(--t-micro)', fontWeight: '700', color: 'white', textTransform: 'uppercase', letterSpacing: '0.5px', whiteSpace: 'nowrap' }}>{event.category}</span>
                    {dateStr && (
                      <span style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(0,0,0,0.62)', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'white', whiteSpace: 'nowrap' }}>{dateStr}</span>
                    )}
                  </div>
                  <div style={{ padding: '12px 14px' }}>
                    <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 4px', lineHeight: '1.3' }}>{event.name}</h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                      {event.venue_name && (
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                          {Icons.mapPin('var(--text-tertiary)', 12)} {event.venue_name}
                        </span>
                      )}
                      {dist != null && (
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel }}>{formatEventDistance(dist)}</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {timeStr && (
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, display: 'flex', alignItems: 'center', gap: '3px' }}>
                          {Icons.clock(colors.navy, 12)} {timeStr}{timeZoneLabel ? ` ${timeZoneLabel}` : ''}
                        </span>
                      )}
                      {event.genre && event.genre !== event.category && (
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: catColor, backgroundColor: `${catColor}15`, padding: '2px 8px', borderRadius: 'var(--r-sm)' }}>{event.genre}</span>
                      )}
                      {event.price_range && (
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>
                          {event.price_range.min === 0 && !event.price_range.max ? 'Free' : `$${fmtMoney(event.price_range.min)}${event.price_range.max ? `\u2013$${fmtMoney(event.price_range.max)}` : '+'}`}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                      <button className="hit44 glass-btn glass-navy" onClick={(e) => {
                        e.stopPropagation();
                        setSelectedVenueForCreate({ name: event.venue_name || event.name, addr: event.venue_address, lat: event.location?.latitude, lng: event.location?.longitude, photo_url: event.image_url, event_name: event.name, event_date: event.date || null, event_time: event.time || null, event_datetime_utc: event.datetime_utc || null });
                        setShowEventsView(false);
                        setCurrentScreen('create');
                      }} style={{ flex: 1, padding: '9px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                        {Icons.startFlock('white', 18)} Start Flock
                      </button>
                      <button className="hit44 glass-btn glass-secondary" onClick={(e) => {
                        e.stopPropagation();
                        const ask = eventDetailAskRef.current + 1;
                        eventDetailAskRef.current = ask;
                        const current = () => eventDetailAskRef.current === ask;
                        setEventDetailLoading(true);
                        setEventDetailError('');
                        setEventDetail({ ...event, photos: [], venue_details: null });
                        getEventDetails(event.id)
                          // A null prev stays null, or a read landing after the close would put the
                          // card back.
                          .then(data => { if (current()) setEventDetail(prev => (prev ? { ...prev, ...(data?.event || {}), location: data?.event?.location ?? prev?.location ?? null } : null)); })
                          .catch((err) => { if (current()) setEventDetailError(userMessage(err, 'The rest of this event did not load.')); })
                          .finally(() => { if (current()) setEventDetailLoading(false); });
                      }} style={{ padding: '9px 14px', borderRadius: 'var(--r-sm)', border: `2px solid ${colors.navy}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                        {Icons.eye(colors.navy, 13)} Details
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>)}
        </div>
      </div>


      <div style={{ padding: '6px 12px', backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--border-light)', flexShrink: 0 }}>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', justifyContent: categoryExpanded ? 'flex-start' : 'center', overflow: 'hidden' }}>
          {categoryExpanded && (
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', overflowX: 'auto', scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch', flex: 1, minWidth: 0 }}>
              {VENUE_FILTERS.map(c => (
                <button key={c} className="hit44 glass-btn glass-secondary" onClick={() => {
                  setActiveVenue(null); setCategoryExpanded(false);
                  if (c === 'All') { setCategory('All'); setVenueQuery(''); requestUserLocation(true); return; }
                  setCategory(c);
                }} style={{
                  padding: '6px 12px', borderRadius: 'var(--r-md)', border: 'none',
                  backgroundColor: category === c ? colors.navyBg : 'var(--bg-hover)',
                  color: category === c ? colors.cream : 'var(--text-primary)',
                  fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', whiteSpace: 'nowrap',
                  flexShrink: 0, animation: 'fadeSlideIn 0.2s ease-out both',
                }}>
                  {c}
                </button>
              ))}
            </div>
          )}
          {/* Closed, its words are its name, so it takes no label then. */}
          <button className="hit44" aria-label={categoryExpanded ? 'Close filters' : undefined} aria-expanded={categoryExpanded} onClick={() => setCategoryExpanded(!categoryExpanded)} style={{
            height: '36px', minWidth: categoryExpanded ? '36px' : 'auto', width: categoryExpanded ? '36px' : '100%',
            borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)',
            cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
            padding: categoryExpanded ? '0' : '0 14px', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)',
            flexShrink: 0, transition: 'all 0.3s ease',
          }}>
            {categoryExpanded ? Icons.x('var(--text-primary)', 16) : <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', whiteSpace: 'nowrap' }}>Filters{category !== 'All' ? ` · ${category}` : ''}</span>}
          </button>
        </div>
      </div>

      {SafetyButton()}
      {BottomNav()}
    </div>
  );
}
