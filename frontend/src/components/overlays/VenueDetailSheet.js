/** Loaded lazily: nobody sees it until they open a venue. */
import React from 'react';
import Icons from '../ui/Icons';
import { openMapsChooser } from '../ui/MapsChooser';
import { openPlanChooser } from '../ui/PlanChooser';
import { plansTakingAPlace } from '../../lib/venuePick';
import StaticVenueMap, { paletteIsDark } from '../map/StaticVenueMap';
import { BirdNote, WARM_BIRD } from '../ui/BirdieBird';
import { isPlaceholder, onVenuePhotoError } from '../../lib/venuePhoto';
import { submitVenueReview, userMessage } from '../../services/api';
import VenueEventsSection from './VenueEventsSection';
import { GoogleMapsMark, PhotoCredit, creditAt, usableCredit } from '../ui/GoogleCredit';
import { SkeletonBar, SkeletonCircle, SkeletonStatus } from '../ui/Skeleton';
import { CrowdForecastPanel } from '../venue/ConsumerVenueCard';
import { openStatus } from '../../lib/venueHours';
import { displayVenueTypes, placeTypeLabel } from '../../lib/venueTypes';
// A Birdie answer's later day.
import UsualNightStrip from '../venue/UsualNightStrip';
import { isLaterDay } from '../../lib/usualNight';
import { initialOf } from '../../lib/initialOf';

function CreditedPhoto({ src, credit }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <>
      <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={(e) => { setFailed(true); onVenuePhotoError(e); }} onLoad={(e) => { if (!isPlaceholder(e.target)) setFailed(false); }} />
      {!failed && (
        // The one corner the close button, the arrows, the dots and the name leave free.
        <PhotoCredit credit={credit} style={{ position: 'absolute', top: '12px', left: '12px', maxWidth: 'calc(100% - 70px)', zIndex: 1 }} />
      )}
    </>
  );
}

// The photo on screen stays, with its credit, until the next has decoded, and one that fails never
// replaces it. `fallback` holds the place before the first.
function SteadyPhoto(props) {
  const { src, credit, fallback } = props;
  // usableCredit builds a fresh object each render, so credits are compared by what they say.
  const creditKey = credit ? [credit.name, credit.uri, credit.maps_uri].join('|') : '';
  const [shown, setShown] = React.useState(src ? { src, credit, creditKey } : null);
  React.useEffect(function swapWhenDecoded() {
    if (!src) { setShown(null); return undefined; }
    if (shown && shown.src === src) {
      if (shown.creditKey !== creditKey) setShown({ src, credit, creditKey });
      return undefined;
    }
    let cancelled = false;
    const img = new Image();
    function show() { if (!cancelled) setShown({ src, credit, creditKey }); }
    function keep() { /* the photo on screen stays */ }
    const ready = typeof img.decode === 'function'
      ? (img.src = src, img.decode())
      : new Promise(function onLoad(resolve, reject) { img.onload = resolve; img.onerror = reject; img.src = src; });
    // A photo that will not draw never replaces what is showing.
    ready.then(show, keep);
    return function cancel() { cancelled = true; };
  }, [src, creditKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return fallback || null;
  return <CreditedPhoto key={shown.src} src={shown.src} credit={shown.credit} />;
}

const VenueDetailSheet = ({
  DialogBehavior,
  SearchInputLocal,
  httpUrl,
  colors,
  venueDetailModal,
  setVenueDetailModal,
  needsEmailVerification,
  retryVenueDetail,
  venueDetailPhotoIdx,
  setVenueDetailPhotoIdx,
  venueDetailPlaceId,
  venueDetailPromos,
  venueDetailEvents,
  venueDetailReviews,
  venueDetailReviewTotal,
  venueDetailReviewsError,
  loadVenueDetailReviews,
  venueDetailReturnTo,
  setVenueDetailReturnTo,
  setVenueDetailHistory,
  showReviewForm,
  setShowReviewForm,
  reviewRating,
  setReviewRating,
  reviewText,
  setReviewText,
  reviewSubmitting,
  setReviewSubmitting,
  pickingVenueForDm,
  setPickingVenueForDm,
  pickingVenueForFlockId,
  setPickingVenueForFlockId,
  pickingVenueForCreate,
  setPickingVenueForCreate,
  setSelectedVenueForCreate,
  planVenueEvent,
  selectedDmId,
  setSelectedDmId,
  setSelectedFlockId,
  setCurrentTab,
  setCurrentScreen,
  flocks,
  // { placeId, read, loading, failed }. App.js venueDetailCrowd has why it is not the map card's
  // crowdData.
  venueDetailCrowd,
  partySize,
  setPartySize,
  setPaywallTrigger,
  // The dashboard map's basemap places open this sheet, a competitor's included.
  venueOwnerView,
  HOUR_ORDERING_MIN_GAP,
  crowdColorFor,
  crowdInkFor,
  confirmClick,
  showToast,
  setModerationTarget,
  pinDmVenueNow,
  // Whether a pick for that flock is only a suggestion, and the pick itself (lib/venuePick.js).
  pickSuggests,
  pickVenueForFlock,
  reopenSearchList,
}) => {
  // Only stops a future caller crashing on venueDetailModal.name; the gate lives in App.js.
  if (!venueDetailModal) return null;
  if (venueDetailModal.detailsFailed && !venueDetailModal.name) {
    return <PlaceNotLoaded DialogBehavior={DialogBehavior} colors={colors} onRetry={retryVenueDetail} onClose={() => { if (reopenSearchList) reopenSearchList(); setVenueDetailModal(null); }} />;
  }
        const closeVenueDetail = () => { if (reopenSearchList) reopenSearchList(); setVenueDetailModal(null); };
        const returnToChat = () => {
          setVenueDetailModal(null);
          setVenueDetailHistory([]);
          const ret = venueDetailReturnTo;
          if (ret) {
            setVenueDetailReturnTo(null);
            setCurrentTab(ret.tab);
            setCurrentScreen(ret.screen);
            if (ret.flockId) setSelectedFlockId(ret.flockId);
            if (ret.dmId) setSelectedDmId(ret.dmId);
          }
        };
        // "Back to chat" is not an action, so there the fill goes to Get Directions.
        const footerReturnsToChat = !pickingVenueForDm && !!venueDetailReturnTo;
        const footerHasDirections = !!(httpUrl(venueDetailModal.google_maps_url) || venueDetailModal.place_id);
        const directionsIsPrimary = footerReturnsToChat && footerHasDirections;
        // Place Details sends location, an older payload geometry.location. With neither, Apple
        // Maps searches for the name at its address.
        const at = venueDetailModal.location || (venueDetailModal.geometry && venueDetailModal.geometry.location) || {};
        const venueMapAt = { lat: at.latitude ?? at.lat ?? venueDetailModal.lat, lng: at.longitude ?? at.lng ?? venueDetailModal.lng };
        // A Places photo is drawn with its credit or not at all; a seed without one waits for Place
        // Details.
        const seedCredit = venueDetailModal.photo_url ? usableCredit(venueDetailModal.photo_attribution) : null;
        // Only while that read is this venue's. With none in hand or on the way the panel is told
        // it failed, so it does not pulse for ever.
        const sheetCrowd = venueDetailCrowd && venueDetailModal.place_id && venueDetailCrowd.placeId === venueDetailModal.place_id ? venueDetailCrowd : null;
        const hours = venueDetailModal.opening_hours || null;
        const openNow = hours && typeof hours.openNow === 'boolean' ? hours.openNow : null;
        const fromPeriods = hours ? openStatus(hours, { utcOffsetMinutes: venueDetailModal.utcOffsetMinutes }) : null;
        const openTile = fromPeriods && (openNow === null || fromPeriods.open === openNow)
          ? fromPeriods
          : { open: openNow === true, text: openNow === true ? 'Open now' : 'Closed' };
        const typeChips = displayVenueTypes(venueDetailModal.types);
        const menuUrl = httpUrl(venueDetailModal.menu_url);
        const sheetCrowdData = sheetCrowd ? sheetCrowd.read : null;
        const sheetCrowdLoading = !!sheetCrowd && sheetCrowd.loading;
        // The paywall draws under this full-screen sheet, so the sheet closes first.
        const openPaywallFromSheet = (trigger, place) => { closeVenueDetail(); setPaywallTrigger(trigger, place); };
        const openVenueDirections = () => openMapsChooser({
          place: {
            name: venueDetailModal.name,
            address: venueDetailModal.formatted_address,
            lat: at.latitude ?? at.lat ?? venueDetailModal.lat,
            lng: at.longitude ?? at.lng ?? venueDetailModal.lng,
          },
          googleUrl: httpUrl(venueDetailModal.google_maps_url) || (venueDetailModal.place_id ? `https://www.google.com/maps/place/?q=place_id:${venueDetailModal.place_id}` : null),
        });
        // The details' photo, else the seed photo with its credit, else none.
        const detailPhotos = !!(venueDetailModal.photos && venueDetailModal.photos.length > 0);
        const heroIdx = detailPhotos && venueDetailModal.photos[venueDetailPhotoIdx] ? venueDetailPhotoIdx : 0;
        const heroSrc = detailPhotos ? venueDetailModal.photos[heroIdx] : (seedCredit ? venueDetailModal.photo_url : null);
        const heroCredit = detailPhotos ? creditAt(venueDetailModal.photo_attributions, heroIdx) : seedCredit;
        /* With no photo, and while a first photo decodes. */
        const heroMap = (
          <StaticVenueMap
            lat={venueMapAt.lat}
            lng={venueMapAt.lng}
            name={venueDetailModal.name}
            size="sheet"
            height={220}
            dark={paletteIsDark(colors)}
            creditCorner="topleft"
            onOpen={openVenueDirections}
            fallback={<div style={{ width: '100%', height: '100%', background: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.mapPin('rgba(255,255,255,0.3)', 48)}</div>}
          />
        );
        // The photo and the credit for that same photo.
        const photoUrl = (venueDetailModal.photos && venueDetailModal.photos[0]) || venueDetailModal.photo_url || null;
        const photoCredit = (venueDetailModal.photos && venueDetailModal.photos[0]) ? creditAt(venueDetailModal.photo_attributions, 0) : seedCredit;
        const venueForPlan = () => ({ name: venueDetailModal.name, addr: venueDetailModal.formatted_address, place_id: venueDetailModal.place_id, rating: venueDetailModal.rating, stars: venueDetailModal.rating, price_level: venueDetailModal.price_level, price: venueDetailModal.price_level ? '$'.repeat(venueDetailModal.price_level) : null, photo_url: photoUrl, photo_attribution: photoCredit, type: venueDetailModal.types?.[0]?.replace(/_/g, ' ')?.replace(/\b\w/g, c => c.toUpperCase()) || 'Venue', crowd: (typeof sheetCrowdData?.score === 'number' ? sheetCrowdData.score : null), crowdLabel: sheetCrowdData?.label || null, lat: venueDetailModal.location?.latitude, lng: venueDetailModal.location?.longitude });
        const addToPlan = (flockId) => {
          pickVenueForFlock(flockId, {
            name: venueDetailModal.name,
            addr: venueDetailModal.formatted_address,
            place_id: venueDetailModal.place_id,
            type: venueDetailModal.category || null,
            rating: venueDetailModal.rating,
            stars: venueDetailModal.rating,
            price_level: venueDetailModal.price_level,
            photo_url: photoUrl,
            photo_attribution: photoCredit,
            location: { latitude: venueMapAt.lat, longitude: venueMapAt.lng },
          });
          setVenueDetailModal(null);
          setPickingVenueForCreate(false);
          setSelectedFlockId(flockId);
          setCurrentTab('chat');
          setCurrentScreen('chatDetail');
        };
        const openCreateForm = () => {
          setVenueDetailModal(null);
          // A pick the plan form sent for goes back to the form over the Nest.
          if (pickingVenueForCreate) setCurrentTab('home');
          setCurrentScreen('create');
        };
        // Not when the card was opened to pick a place for something else, or by the venue's owner.
        const eventsStartPlans = !pickingVenueForDm && !pickingVenueForFlockId && !venueDetailReturnTo && !venueOwnerView;
        return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)', boxSizing: 'border-box' }}
          onClick={(e) => { if (e.target === e.currentTarget) closeVenueDetail(); }}
        >
          <DialogBehavior onClose={closeVenueDetail} label={venueDetailModal.name || 'Venue'} />
          <div className="venue-sheet" style={{ width: '100%', maxWidth: '420px', backgroundColor: 'var(--bg-primary)', borderRadius: 'var(--r-xl)', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
            <div style={{ position: 'relative', height: '220px', flexShrink: 0, overflow: 'hidden' }}>
              <SteadyPhoto src={heroSrc} credit={heroCredit} fallback={heroMap} />
              {heroSrc && (
                <>
                  {venueDetailModal.photos && venueDetailModal.photos.length > 1 && (
                    <>
                      <button aria-label="Previous" className="hit44" onClick={(e) => { e.stopPropagation(); setVenueDetailPhotoIdx(i => i > 0 ? i - 1 : venueDetailModal.photos.length - 1); }} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(0,0,0,0.5)', border: 'none', color: 'white', cursor: 'pointer', fontSize: 'var(--t-body)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.chevronLeft('white', 18)}</button>
                      <button aria-label="Next" className="hit44" onClick={(e) => { e.stopPropagation(); setVenueDetailPhotoIdx(i => i < venueDetailModal.photos.length - 1 ? i + 1 : 0); }} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(0,0,0,0.5)', border: 'none', color: 'white', cursor: 'pointer', fontSize: 'var(--t-body)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.chevronRight('white', 18)}</button>
                      <div style={{ position: 'absolute', bottom: '10px', left: '50%', transform: 'translateX(-50%)', display: 'flex', gap: '5px' }}>
                        {venueDetailModal.photos.map((_, i) => (
                          <div key={i} style={{ width: '7px', height: '7px', borderRadius: '50%', backgroundColor: i === venueDetailPhotoIdx ? 'white' : 'rgba(255,255,255,0.4)', transition: 'background-color 0.2s' }} />
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '80px', background: 'linear-gradient(transparent, rgba(0,0,0,0.7))' }} />
              <button aria-label="Close" className="hit44" onClick={closeVenueDetail} style={{ position: 'absolute', top: '12px', right: '12px', width: '34px', height: '34px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(0,0,0,0.5)', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(10px)' }}>{Icons.x('white', 18)}</button>
              <div style={{ position: 'absolute', bottom: '12px', left: '14px', right: '14px' }}>
                {/* A card opened with no venue in hand has no name until the details answer. */}
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', color: 'white', fontSize: 'var(--t-title)', fontWeight: '600', margin: 0, textShadow: '0 2px 8px rgba(0,0,0,0.5)' }}>{venueDetailModal.name || (venueDetailModal.loading ? <SkeletonBar dark width="60%" height={18} radius="var(--r-xs)" style={{ margin: '3px 0 2px' }} /> : null)}</h2>
                {venueDetailModal.formatted_address && <p className="selectable" style={{ color: 'rgba(255,255,255,0.85)', fontSize: 'var(--t-meta)', margin: '3px 0 0', textShadow: '0 1px 4px rgba(0,0,0,0.5)' }}>{venueDetailModal.formatted_address}</p>}
              </div>
            </div>

            {/* The one scrolling region, or the sheet clips the buttons on a small phone. */}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {/* The name, address, photos, rating and hours are Google Maps data shown off a
                Google map. */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 16px 0' }}>
              <GoogleMapsMark dark={paletteIsDark(colors)} />
            </div>
            <div style={{ padding: '10px 16px 16px' }}>
              {venueDetailModal.loading ? (
                /* Never a rating or a price: nothing has been read yet. */
                <SkeletonStatus label="Loading details">
                  <div aria-hidden="true" style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                    {[0, 1, 2].map((i) => (
                      <div key={i} style={{ flex: 1, height: '62px', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '10px', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '7px' }}>
                        <SkeletonBar width={40} height={18} radius="var(--r-xs)" />
                        <SkeletonBar width={52} height={10} />
                      </div>
                    ))}
                  </div>
                  <div aria-hidden="true" style={{ backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', padding: '10px', marginBottom: '14px', border: '1px solid var(--border-subtle)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' }}>
                      <SkeletonCircle size={60} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <SkeletonBar width="55%" height={14} />
                        <SkeletonBar width="40%" height={10} style={{ marginTop: '8px' }} />
                        <SkeletonBar width="70%" height={10} style={{ marginTop: '8px' }} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '56px' }}>
                      {[34, 46, 40, 52, 44, 38, 50, 42, 36, 48, 40, 30].map((h, i) => (
                        <div key={i} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-end', height: '100%' }}>
                          <SkeletonBar width="100%" height={h} radius={3} />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div aria-hidden="true" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '14px', border: '1px solid var(--border-subtle)' }}>
                    <SkeletonBar width={72} height={18} radius="var(--r-xs)" style={{ margin: '2px 0 10px' }} />
                    {['62%', '66%', '60%', '64%', '70%', '58%', '54%'].map((w, i) => (
                      <SkeletonBar key={i} width={w} height={11} style={{ margin: '7px 0' }} />
                    ))}
                  </div>
                  <div aria-hidden="true" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '14px', border: '1px solid var(--border-subtle)' }}>
                    <SkeletonBar width={84} height={18} radius="var(--r-xs)" style={{ margin: '2px 0 10px' }} />
                    <SkeletonBar height={32} radius="var(--r-sm)" style={{ marginBottom: '6px' }} />
                    <SkeletonBar height={32} radius="var(--r-sm)" />
                  </div>
                  <div aria-hidden="true" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', marginBottom: '14px' }}>
                    <SkeletonBar width={18} height={18} radius={4} />
                    <SkeletonBar width={84} height={13} />
                  </div>
                  <div aria-hidden="true" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '16px' }}>
                    {[64, 88, 56].map((w) => <SkeletonBar key={w} width={w} height={24} radius="var(--r-pill)" />)}
                  </div>
                </SkeletonStatus>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                    {venueDetailModal.rating && (
                      <div style={{ flex: 1, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '10px', textAlign: 'center', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '3px', marginBottom: '2px' }}>
                          {Icons.starFilled('#F59E0B', 16)}
                          <span style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy }}>{venueDetailModal.rating}</span>
                        </div>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{venueDetailModal.user_ratings_total ? `${Number(venueDetailModal.user_ratings_total).toLocaleString('en-US')} review${Number(venueDetailModal.user_ratings_total) === 1 ? '' : 's'}` : 'Rating'}</p>
                      </div>
                    )}
                    {venueDetailModal.price_level > 0 && (
                      <div style={{ flex: 1, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '10px', textAlign: 'center', border: '1px solid var(--border-subtle)' }}>
                        <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 2px' }}>{'$'.repeat(venueDetailModal.price_level)}</p>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>Price</p>
                      </div>
                    )}
                    {venueDetailModal.opening_hours && (
                      <div style={{ flex: 1, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '10px', textAlign: 'center', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ marginBottom: '2px' }}>{Icons.clock(openTile.open ? colors.steel : colors.red, 18)}</div>
                        <p data-open-tile="true" style={{ fontSize: 'var(--t-meta)', color: openTile.open ? colors.steel : colors.redText, fontWeight: '500', margin: 0 }}>{openTile.text}</p>
                      </div>
                    )}
                  </div>

                  {venueDetailModal.place_id && (
                    <div style={{ marginBottom: '8px' }}>
                      {/* Opened for a later day, the sheet says so first, because the
                          forecast's bars are today's. */}
                      {venueDetailModal.planDay && isLaterDay(venueDetailModal.planDay.date) && venueDetailModal.planDay.usual && (
                        <UsualNightStrip usual={venueDetailModal.planDay.usual} withDate style={{ margin: '0 2px 8px' }} />
                      )}
                      <CrowdForecastPanel
                        key={venueDetailModal.place_id}
                        venue={venueDetailModal}
                        planDate={venueDetailModal.planDay ? venueDetailModal.planDay.date : null}
                        HOUR_ORDERING_MIN_GAP={HOUR_ORDERING_MIN_GAP}
                        crowdColorFor={crowdColorFor}
                        crowdInkFor={crowdInkFor}
                        colors={colors}
                        crowdData={sheetCrowdData}
                        crowdFetchFailed={!sheetCrowdLoading && !sheetCrowdData}
                        crowdLoading={sheetCrowdLoading}
                        partySize={partySize}
                        setPartySize={setPartySize}
                        setPaywallTrigger={openPaywallFromSheet}
                        venueOwnerView={!!venueOwnerView}
                      />
                    </div>
                  )}

                  <VenueEventsSection
                    // Keyed by place, so "Show all" and a failed photo start over with the venue.
                    key={venueDetailModal.place_id || 'venue'}
                    events={venueDetailEvents}
                    // The seed photo only with its credit.
                    photos={(venueDetailModal.photos && venueDetailModal.photos.length > 0) ? venueDetailModal.photos : (seedCredit ? [venueDetailModal.photo_url] : [])}
                    // In step with that list.
                    credits={(venueDetailModal.photos && venueDetailModal.photos.length > 0) ? venueDetailModal.photo_attributions : (seedCredit ? [seedCredit] : [])}
                    colors={colors}
                    onReport={(e) => setModerationTarget({ userName: 'this venue', contentType: 'venue_event', contentId: e.id })}
                    onPlan={eventsStartPlans ? (e, when) => {
                      planVenueEvent({ ...venueForPlan(), event_name: e.title }, when);
                      openCreateForm();
                    } : undefined}
                  />

                  {venueDetailModal.detailsFailed && (
                    <div role="status" style={{ textAlign: 'center', padding: '8px 0', marginBottom: '14px' }}>
                      <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', margin: '0 0 6px' }}>Couldn't load the hours and phone number.</p>
                      <button className="hit44" onClick={retryVenueDetail} style={{ minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                    </div>
                  )}

                  {venueDetailModal.opening_hours?.weekdayDescriptions && (
                    <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '14px', border: '1px solid var(--border-subtle)' }}>
                      <h4 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.clock(colors.navy, 14)} Hours</h4>
                      {venueDetailModal.opening_hours.weekdayDescriptions.map((day, i) => {
                        const today = new Date().getDay();
                        const isToday = i === (today === 0 ? 6 : today - 1);
                        return <p key={i} style={{ fontSize: 'var(--t-meta)', color: isToday ? colors.navy : colors.textSecondary, fontWeight: isToday ? '500' : '400', margin: '3px 0', padding: isToday ? '3px 6px' : '0', backgroundColor: isToday ? `${colors.navy}10` : 'transparent', borderRadius: 'var(--r-xs)' }}>{day}</p>;
                      })}
                    </div>
                  )}

                  {(venueDetailModal.formatted_phone_number || venueDetailModal.website) && (
                    <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '14px', border: '1px solid var(--border-subtle)' }}>
                      <h4 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Contact</h4>
                      {venueDetailModal.formatted_phone_number && (
                        <a href={`tel:${venueDetailModal.formatted_phone_number}`} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', textDecoration: 'none', marginBottom: venueDetailModal.website ? '6px' : 0 }}>
                          {Icons.phone(colors.navy, 16)}
                          <span className="selectable" style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{venueDetailModal.formatted_phone_number}</span>
                        </a>
                      )}
                      {httpUrl(venueDetailModal.website) && (
                        <a href={httpUrl(venueDetailModal.website)} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', textDecoration: 'none' }}>
                          {Icons.externalLink(colors.navy, 16)}
                          <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Website</span>
                        </a>
                      )}
                    </div>
                  )}

                  {!venueDetailModal.loading && (
                    <a href={menuUrl || `https://www.google.com/search?q=${encodeURIComponent((venueDetailModal.name || '') + ' ' + (venueDetailModal.formatted_address || '') + ' menu')}`} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', textDecoration: 'none', marginBottom: '14px', transition: 'background-color 0.15s' }}>
                      {Icons.menuLines(colors.navy, 18)}
                      <span style={{ flex: 1, fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{menuUrl ? 'View menu' : 'Find the menu online'}</span>
                      {Icons.externalLink(colors.textTertiary, 14)}
                    </a>
                  )}

                  {typeChips.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '16px' }}>
                      {typeChips.map((t) => (
                        <span key={t} style={{ fontSize: 'var(--t-meta)', padding: '4px 10px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '500', border: '1px solid var(--border-subtle)' }}>{placeTypeLabel(t)}</span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {venueDetailPromos.length > 0 && (
              <div style={{ padding: '0 16px 12px' }}>
                <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.gift(colors.steel, 14)} Deals and promotions</h4>
                {venueDetailPromos.map(p => (
                  <div key={p.id} style={{ padding: '10px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', marginBottom: '6px', border: `1px solid ${colors.steel}33` }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                      <p style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-primary)', margin: 0 }}>{p.title}</p>
                      {/* /public-promotions does not serve the owner's id; the report route
                          reads it off the row. */}
                      <button aria-label="Report promotion" className="hit44" onClick={() => setModerationTarget({ userName: 'this venue', contentType: 'venue_promotion', contentId: p.id })} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px', flexShrink: 0, fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }} title="Report promotion">{Icons.flag('currentColor', 13)}</button>
                    </div>
                    {/* Not when it only repeats the title. */}
                    {p.description && p.description !== p.title && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{p.description}</p>}
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>{p.time_slot}{p.days ? ` · ${p.days}` : ''}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Flock Reviews */}
            <div style={{ padding: '0 16px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: 0 }}>{Icons.star(colors.amber, 14)} Flock reviews{venueDetailReviews ? ` (${venueDetailReviewTotal ?? venueDetailReviews.length})` : ''}</h4>
                {!showReviewForm && (
                  <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowReviewForm(venueDetailModal.place_id); setReviewRating(0); setReviewText(''); }} style={{ padding: '4px 10px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.navy}`, backgroundColor: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                    Write review
                  </button>
                )}
              </div>
              {showReviewForm && !flocks.some(f => String(f.venueId) === String(venueDetailModal.place_id) && (f.memberCount || 0) >= 2) && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', lineHeight: 1.5 }}>You can review a venue after you have been there with a flock. Reviews from a flock with at least two people are the ones that count.</p>
              )}
              <div style={{ display: 'none' }}>
              </div>

              {showReviewForm && (
                <div style={{ padding: '12px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', marginBottom: '8px' }}>
                  <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-primary)', margin: '0 0 6px' }}>Your Rating</p>
                  <div style={{ display: 'flex', gap: '4px', marginBottom: '8px' }}>
                    {[1, 2, 3, 4, 5].map(s => (
                      <button aria-label={`Rate ${s} star${s === 1 ? '' : 's'}`} aria-pressed={reviewRating === s} className="hit44" key={s} onClick={() => setReviewRating(s)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }}>
                        {s <= reviewRating ? Icons.starFilled(colors.amber, 22) : Icons.star('var(--text-tertiary)', 22)}
                      </button>
                    ))}
                  </div>
                  <SearchInputLocal aria-label="Your review" as="textarea" initialValue={reviewText} onCommit={setReviewText} placeholder="How was your experience?" rows={3} style={{ width: '100%', padding: '8px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-subtle)', fontSize: 'var(--t-meta)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', resize: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }} />
                  <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                    <button className="hit44 glass-btn glass-primary" disabled={!reviewRating || reviewSubmitting} onClick={async () => {
                      setReviewSubmitting(true);
                      const placeId = venueDetailModal.place_id;
                      try {
                        await submitVenueReview(placeId, reviewRating, reviewText);
                        // Reading the list back has its own Try again, so a failed read never
                        // reports a posted review as not posted.
                        setShowReviewForm((open) => (open === placeId ? false : open));
                        loadVenueDetailReviews(placeId);
                      } catch (e) {
                        // The confirm sheet opens under this one.
                        if (needsEmailVerification(e, 'post a review')) setVenueDetailModal(null);
                        else showToast(userMessage(e, "That review didn't post. Try again."), 'error');
                      }
                      setReviewSubmitting(false);
                    }} style={{ flex: 1, padding: '8px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: reviewRating ? colors.navy : colors.disabled, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: reviewRating ? 'pointer' : 'not-allowed' }}>
                      {reviewSubmitting ? 'Submitting...' : 'Submit Review'}
                    </button>
                    <button className="hit44 glass-btn glass-secondary" onClick={() => setShowReviewForm(false)} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Cancel</button>
                  </div>
                </div>
              )}

              {venueDetailReviews && venueDetailReviews.length > 0 ? venueDetailReviews.slice(0, 5).map(r => (
                <div key={r.id} style={{ padding: '10px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', marginBottom: '6px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <div style={{ width: '24px', height: '24px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                        {initialOf(r.name)}
                      </div>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-primary)' }}>{r.name || 'Anonymous'}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <div role="img" aria-label={`${r.rating} out of 5 stars`} style={{ display: 'flex', gap: '1px' }}>
                        {[1, 2, 3, 4, 5].map(s => <React.Fragment key={s}>{s <= r.rating ? Icons.starFilled(colors.amber, 12) : Icons.star('var(--star-empty)', 12)}</React.Fragment>)}
                      </div>
                      <button aria-label="Report review" className="hit44" onClick={() => setModerationTarget({ userId: r.user_id, userName: r.name || 'this reviewer', contentType: 'venue_review', contentId: r.id })} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px', fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }} title="Report review">{Icons.flag('currentColor', 13)}</button>
                    </div>
                  </div>
                  {r.text && <p className="selectable" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0', lineHeight: '1.4' }}>{r.text}</p>}
                  {r.venue_reply && (
                    <div style={{ marginTop: '6px', marginLeft: '10px', padding: '8px 10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-subtle)' }}>
                      {/* Its own Report (migration 114). */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel, margin: '0 0 1px' }}>Owner Reply</p>
                        <button aria-label="Report owner reply" className="hit44" onClick={() => setModerationTarget({ userName: 'this venue', contentType: 'venue_reply', contentId: r.id })} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 4px', flexShrink: 0, fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }} title="Report owner reply">{Icons.flag('currentColor', 13)}</button>
                      </div>
                      <p className="selectable" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{r.venue_reply}</p>
                    </div>
                  )}
                </div>
              )) : venueDetailReviewsError ? (
                /* A read that failed, never an empty venue. */
                <BirdNote
                  layout="row"
                  size={48}
                  role="alert"
                  body={venueDetailReviewsError}
                  style={{ padding: '8px 4px' }}
                  action={<button className="hit44 glass-btn glass-secondary" onClick={() => loadVenueDetailReviews(venueDetailPlaceId)} style={{ padding: '6px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.navy}`, backgroundColor: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>}
                />
              ) : !venueDetailReviews ? (
                <SkeletonStatus label="Loading reviews">
                  {['78%', '52%'].map((w) => (
                    <div key={w} aria-hidden="true" style={{ padding: '10px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', marginBottom: '6px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <SkeletonCircle size={24} />
                          <SkeletonBar width={84} height={11} />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <SkeletonBar width={64} height={12} />
                          <SkeletonBar width={13} height={13} radius={3} />
                        </div>
                      </div>
                      <SkeletonBar width={w} height={11} style={{ marginTop: '8px' }} />
                    </div>
                  ))}
                </SkeletonStatus>
              ) : !showReviewForm && (
                <BirdNote layout="row" bird={WARM_BIRD} size={48} body="No reviews yet. Be the first!" style={{ padding: '8px 4px' }} />
              )}
            </div>
            {/* end of the scrolling region opened above the details block */}
            </div>

            {/* Bottom action buttons */}
            <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0, display: 'flex', gap: '8px' }}>
              {/* App Review asked for the Apple Maps option. */}
              {footerHasDirections ? (
                <button type="button" onClick={openVenueDirections} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${directionsIsPrimary ? colors.navyBg : colors.navy}`, backgroundColor: directionsIsPrimary ? colors.navyBg : 'var(--bg-card-solid)', color: directionsIsPrimary ? 'white' : colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', textDecoration: 'none', boxShadow: directionsIsPrimary ? '0 4px 12px rgba(13,40,71,0.10)' : 'none' }}>
                  {Icons.mapPin(directionsIsPrimary ? 'white' : colors.navy, 16)} Get directions
                </button>
              ) : null}
              <button onClick={(e) => {
                confirmClick(e);
                if (pickingVenueForDm) {
                  const v = { name: venueDetailModal.name, addr: venueDetailModal.formatted_address, place_id: venueDetailModal.place_id, rating: venueDetailModal.rating, photo_url: photoUrl };
                  pinDmVenueNow(selectedDmId, v);
                  setVenueDetailModal(null);
                  setPickingVenueForCreate(false);
                  setPickingVenueForDm(false);
                  setCurrentTab('chat');
                  setCurrentScreen('dmDetail');
                } else if (pickingVenueForFlockId) {
                  addToPlan(pickingVenueForFlockId);
                  setPickingVenueForFlockId(null);
                } else if (venueDetailReturnTo) {
                  returnToChat();
                } else {
                  // A plan still deciding can take this place too.
                  const deciding = plansTakingAPlace(flocks);
                  const startPlanHere = () => { setSelectedVenueForCreate(venueForPlan()); openCreateForm(); };
                  // Only the day the strip above shows, and never over one picked on the form.
                  const shownDay = venueDetailModal.planDay && venueDetailModal.planDay.usual && !pickingVenueForCreate ? venueDetailModal.planDay.date : null;
                  const startNewPlan = isLaterDay(shownDay)
                    ? () => { planVenueEvent(venueForPlan(), { day: shownDay, time: null }); openCreateForm(); }
                    : startPlanHere;
                  if (deciding.length === 0) { startNewPlan(); return; }
                  openPlanChooser({
                    venueName: venueDetailModal.name,
                    plans: deciding.slice(0, 6).map((f) => ({ id: f.id, name: f.name, when: f.time && f.time !== 'TBD' ? f.time : 'Time still open' })),
                    onPick: addToPlan,
                    onNew: startNewPlan,
                  });
                }
              }} className={directionsIsPrimary ? 'hit44 glass-btn' : 'hit44 glass-btn glass-primary'} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${directionsIsPrimary ? colors.navy : colors.navyBg}`, background: directionsIsPrimary ? 'var(--bg-card-solid)' : colors.navyBg, color: directionsIsPrimary ? colors.navy : 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', boxShadow: directionsIsPrimary ? 'none' : '0 4px 12px rgba(13,40,71,0.10)', position: 'relative', overflow: 'hidden' }}>
                {(pickingVenueForDm ? Icons.pin : venueDetailReturnTo ? Icons.arrowLeft : Icons.plus)('currentColor', 16)} {pickingVenueForDm ? 'Pin to DM' : venueDetailReturnTo ? 'Back to chat' : pickSuggests ? 'Suggest to flock' : 'Add to Flock'}
              </button>
            </div>
          </div>
        </div>
        );
};

function PlaceNotLoaded({ DialogBehavior, colors, onRetry, onClose }) {
  const button = { flex: 1, padding: '13px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' };
  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <DialogBehavior onClose={onClose} label="This place didn't load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This place didn't load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>Check your connection and try again.</p>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="hit44" onClick={onClose} style={{ ...button, border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-primary)' }}>Close</button>
          <button className="hit44" onClick={onRetry} style={{ ...button, border: 'none', background: colors.navyBg, color: 'white' }}>Try again</button>
        </div>
      </div>
    </div>
  );
}

export default VenueDetailSheet;
