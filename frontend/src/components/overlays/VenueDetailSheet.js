/**
 * Nobody sees it until they tap a venue, a map pin, a venue card in a chat or a venue
 * deep link, so it has no business being fetched on the way to first paint.
 */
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
// The map card's own forecast, so the two cannot disagree (sheetCrowd,
// below, has why the sheet draws it).
import { CrowdForecastPanel } from '../venue/ConsumerVenueCard';
// "Open until 9:30 PM" from the week's periods, and the type chips without
// Google's catch-alls.
import { openStatus } from '../../lib/venueHours';
import { displayVenueTypes, placeTypeLabel } from '../../lib/venueTypes';
// A Birdie answer's later day, over today's forecast (planDay, below).
import UsualNightStrip from '../venue/UsualNightStrip';
import { isLaterDay } from '../../lib/usualNight';
import { initialOf } from '../../lib/initialOf';

// The header photo and Google's credit for it, as one piece, keyed by photo so each photo
// starts clean.
function CreditedPhoto({ src, credit }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <>
      <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={(e) => { setFailed(true); onVenuePhotoError(e); }} onLoad={(e) => { if (!isPlaceholder(e.target)) setFailed(false); }} />
      {!failed && (
        // Top left, the one corner the close button, the arrows, the dots and
        // the name leave free.
        <PhotoCredit credit={credit} style={{ position: 'absolute', top: '12px', left: '12px', maxWidth: 'calc(100% - 70px)', zIndex: 1 }} />
      )}
    </>
  );
}

// The header keeps its picture until the next one is ready to draw. Place Details answers a moment
// after the sheet opens, usually with a different first photo, and swapping the <img> at once would
// blank the header while it downloads. So the photo on screen stays, with its credit, until the
// next has decoded (img.decode()), and one that fails never replaces it. With nothing showing yet
// the `fallback` (the header map) holds the place. The arrows work the same way.
function SteadyPhoto(props) {
  const { src, credit, fallback } = props;
  // usableCredit builds a fresh object on every render, so the credit is
  // compared by what it says.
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
    // A photo that will not draw never replaces what is showing: the photo
    // before it, or with none, the map.
    ready.then(show, keep);
    return function cancel() { cancelled = true; };
  }, [src, creditKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return fallback || null;
  return <CreditedPhoto key={shown.src} src={shown.src} credit={shown.credit} />;
}

const VenueDetailSheet = ({
  // Module scope helpers and components that live in App.js and are not
  // exported, so they stay declared there and arrive here.
  DialogBehavior,
  SearchInputLocal,
  httpUrl,
  // The theme aware palette. See the note above: never import this.
  colors,
  // The sheet and its own view state.
  venueDetailModal,
  setVenueDetailModal,
  retryVenueDetail,
  venueDetailPhotoIdx,
  setVenueDetailPhotoIdx,
  venueDetailPlaceId,
  venueDetailPromos,
  // The venue's upcoming events (GET /public-events), [] until they load.
  venueDetailEvents,
  venueDetailReviews,
  venueDetailReviewTotal,
  venueDetailReviewsError,
  loadVenueDetailReviews,
  // Where the card came from, and the stack it can walk back up.
  venueDetailReturnTo,
  setVenueDetailReturnTo,
  setVenueDetailHistory,
  // The review form.
  showReviewForm,
  setShowReviewForm,
  reviewRating,
  setReviewRating,
  reviewText,
  setReviewText,
  reviewSubmitting,
  setReviewSubmitting,
  // Which pick the card is serving, which is what the primary button does.
  pickingVenueForDm,
  setPickingVenueForDm,
  pickingVenueForFlockId,
  setPickingVenueForFlockId,
  pickingVenueForCreate,
  setPickingVenueForCreate,
  setSelectedVenueForCreate,
  // The create form filled in from one of the venue's events: (venue, { day, time }).
  planVenueEvent,
  // Navigation out of the sheet.
  selectedDmId,
  setSelectedDmId,
  setSelectedFlockId,
  setCurrentTab,
  setCurrentScreen,
  flocks,
  // The sheet's own crowd read, { placeId, read, loading, failed }, which
  // openVenueDetail makes beside Place Details (App.js venueDetailCrowd has
  // why it is not the map card's crowdData). Drawn as the forecast and
  // carried onto the plan the footer creates.
  venueDetailCrowd,
  partySize,
  setPartySize,
  setPaywallTrigger,
  // The dashboard map's basemap places open this sheet, a competitor's included.
  venueOwnerView,
  HOUR_ORDERING_MIN_GAP,
  crowdColorFor,
  crowdInkFor,
  // Shared behaviour.
  confirmClick,
  showToast,
  setModerationTarget,
  pinDmVenueNow,
  // Whether a pick for that flock is only a suggestion, and the pick itself (lib/venuePick.js).
  pickSuggests,
  pickVenueForFlock,
  reopenSearchList,
}) => {
  // The gate lives in App.js; this only stops a future caller crashing on
  // venueDetailModal.name before the sheet has anything to draw.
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
        // The bottom row is [Get Directions][primary], and the primary's label
        // is a four-way ternary: "Pin to DM", "Back to chat", "Suggest to
        // flock", "Add to Flock". Three of those four are things that happen to
        // the world, so the fill is theirs and the row was always right. The
        // fourth is not an action at all. It appears when you reached this card
        // by tapping a venue in a chat, and all it does is put you back in that
        // chat, which is the one thing in the row nobody needs help finding.
        const footerReturnsToChat = !pickingVenueForDm && !!venueDetailReturnTo;
        const footerHasDirections = !!(httpUrl(venueDetailModal.google_maps_url) || venueDetailModal.place_id);
        const directionsIsPrimary = footerReturnsToChat && footerHasDirections;
        // Where the venue is, for Get Directions and the header map. Place Details sends location
        // {latitude, longitude}, an older payload geometry.location. Until the details answer the
        // card holds its caller's seed, and only some carry lat and lng; without them Apple Maps
        // searches for the name at its address (lib/mapsLinks.js) and the header keeps its plain
        // box.
        const at = venueDetailModal.location || (venueDetailModal.geometry && venueDetailModal.geometry.location) || {};
        const venueMapAt = { lat: at.latitude ?? at.lat ?? venueDetailModal.lat, lng: at.longitude ?? at.lng ?? venueDetailModal.lng };
        // A Places photo is drawn with its credit or not at all
        // (components/ui/GoogleCredit.js). A seed photo brings its credit
        // from a pin or a search row; a chat card, a pinned venue, a plan or
        // a failed details read brings none, and then the header is the block
        // the venue is on until Place Details answers with credited photos.
        const seedCredit = venueDetailModal.photo_url ? usableCredit(venueDetailModal.photo_attribution) : null;
        // The forecast, drawn with the map card's panel from the read openVenueDetail already
        // makes, and only while that read is this venue's. With none in hand and none on the
        // way, the panel is told the read failed, so it does not pulse for ever.
        const sheetCrowd = venueDetailCrowd && venueDetailModal.place_id && venueDetailCrowd.placeId === venueDetailModal.place_id ? venueDetailCrowd : null;
        const hours = venueDetailModal.opening_hours || null;
        const openNow = hours && typeof hours.openNow === 'boolean' ? hours.openNow : null;
        const fromPeriods = hours ? openStatus(hours, { utcOffsetMinutes: venueDetailModal.utcOffsetMinutes }) : null;
        const openTile = fromPeriods && (openNow === null || fromPeriods.open === openNow)
          ? fromPeriods
          : { open: openNow === true, text: openNow === true ? 'Open now' : 'Closed' };
        const typeChips = displayVenueTypes(venueDetailModal.types);
        // A menu link only when the venue has one.
        const menuUrl = httpUrl(venueDetailModal.menu_url);
        const sheetCrowdData = sheetCrowd ? sheetCrowd.read : null;
        const sheetCrowdLoading = !!sheetCrowd && sheetCrowd.loading;
        // The paywall sheet is drawn inside the app frame, under this full-screen sheet,
        // so a See Pro tap here closes the sheet first.
        const openPaywallFromSheet = (trigger, place) => { closeVenueDetail(); setPaywallTrigger(trigger, place); };
        // Get Directions and a tap on the header map both open the chooser.
        const openVenueDirections = () => openMapsChooser({
          place: {
            name: venueDetailModal.name,
            address: venueDetailModal.formatted_address,
            lat: at.latitude ?? at.lat ?? venueDetailModal.lat,
            lng: at.longitude ?? at.lng ?? venueDetailModal.lng,
          },
          googleUrl: httpUrl(venueDetailModal.google_maps_url) || (venueDetailModal.place_id ? `https://www.google.com/maps/place/?q=place_id:${venueDetailModal.place_id}` : null),
        });
        // The header's photo: the details' list when it has one (at the photo
        // the arrows chose), else the seed photo with its credit, else none.
        const detailPhotos = !!(venueDetailModal.photos && venueDetailModal.photos.length > 0);
        const heroIdx = detailPhotos && venueDetailModal.photos[venueDetailPhotoIdx] ? venueDetailPhotoIdx : 0;
        const heroSrc = detailPhotos ? venueDetailModal.photos[heroIdx] : (seedCredit ? venueDetailModal.photo_url : null);
        const heroCredit = detailPhotos ? creditAt(venueDetailModal.photo_attributions, heroIdx) : seedCredit;
        /* A real photo beats a map in a header, so this is the no-photo branch, and what
           holds the header while a first photo decodes. */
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
        // The place's photo with Google's credit for that same photo, from the list it came from, so
        // a venue picked here can be credited where it lands.
        const photoUrl = (venueDetailModal.photos && venueDetailModal.photos[0]) || venueDetailModal.photo_url || null;
        const photoCredit = (venueDetailModal.photos && venueDetailModal.photos[0]) ? creditAt(venueDetailModal.photo_attributions, 0) : seedCredit;
        // This place as the create form holds one.
        const venueForPlan = () => ({ name: venueDetailModal.name, addr: venueDetailModal.formatted_address, place_id: venueDetailModal.place_id, rating: venueDetailModal.rating, stars: venueDetailModal.rating, price_level: venueDetailModal.price_level, price: venueDetailModal.price_level ? '$'.repeat(venueDetailModal.price_level) : null, photo_url: photoUrl, photo_attribution: photoCredit, type: venueDetailModal.types?.[0]?.replace(/_/g, ' ')?.replace(/\b\w/g, c => c.toUpperCase()) || 'Venue', crowd: (typeof sheetCrowdData?.score === 'number' ? sheetCrowdData.score : null), crowdLabel: sheetCrowdData?.label || null, lat: venueDetailModal.location?.latitude, lng: venueDetailModal.location?.longitude });
        const openCreateForm = () => {
          setVenueDetailModal(null);
          // A pick the plan form sent for goes back to the form over the Nest.
          if (pickingVenueForCreate) setCurrentTab('home');
          setCurrentScreen('create');
        };
        // An event starts a plan of its own unless the card was opened to pick a place for something
        // else, or by the venue's owner.
        const eventsStartPlans = !pickingVenueForDm && !pickingVenueForFlockId && !venueDetailReturnTo && !venueOwnerView;
        return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)', boxSizing: 'border-box' }}
          onClick={(e) => { if (e.target === e.currentTarget) closeVenueDetail(); }}
        >
          <DialogBehavior onClose={closeVenueDetail} label={venueDetailModal.name || 'Venue'} />
          <div className="venue-sheet" style={{ width: '100%', maxWidth: '420px', backgroundColor: 'var(--bg-primary)', borderRadius: 'var(--r-xl)', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
            {/* Photo area */}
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
              {/* Overlay gradient */}
              <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '80px', background: 'linear-gradient(transparent, rgba(0,0,0,0.7))' }} />
              {/* Close button */}
              <button aria-label="Close" className="hit44" onClick={closeVenueDetail} style={{ position: 'absolute', top: '12px', right: '12px', width: '34px', height: '34px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(0,0,0,0.5)', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(10px)' }}>{Icons.x('white', 18)}</button>
              {/* Name overlay */}
              <div style={{ position: 'absolute', bottom: '12px', left: '14px', right: '14px' }}>
                {/* A card opened with no venue in hand (a notification tap, the
                    forecast's way back) has no name until the details answer. */}
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', color: 'white', fontSize: 'var(--t-title)', fontWeight: '600', margin: 0, textShadow: '0 2px 8px rgba(0,0,0,0.5)' }}>{venueDetailModal.name || (venueDetailModal.loading ? <SkeletonBar dark width="60%" height={18} radius="var(--r-xs)" style={{ margin: '3px 0 2px' }} /> : null)}</h2>
                {venueDetailModal.formatted_address && <p className="selectable" style={{ color: 'rgba(255,255,255,0.85)', fontSize: 'var(--t-meta)', margin: '3px 0 0', textShadow: '0 1px 4px rgba(0,0,0,0.5)' }}>{venueDetailModal.formatted_address}</p>}
              </div>
            </div>

            {/* Content: the one scrolling region. Everything between the photo and the buttons goes
                inside it, or the sheet clips the buttons on a small phone. */}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {/* Google's attribution for the place itself: the name, address,
                photos, rating and hours on this card are Google Maps data
                shown off a Google map (components/ui/GoogleCredit.js). Right
                under the header those facts sit in, and drawn while the rest
                is loading too, because the header already is. */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 16px 0' }}>
              <GoogleMapsMark dark={paletteIsDark(colors)} />
            </div>
            <div style={{ padding: '10px 16px 16px' }}>
              {venueDetailModal.loading ? (
                /* The card that is coming, in the shapes of the blocks below. Empty shapes, never a
                   rating or a price, because nothing has been read yet. */
                <SkeletonStatus label="Loading details">
                  <div aria-hidden="true" style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                    {[0, 1, 2].map((i) => (
                      <div key={i} style={{ flex: 1, height: '62px', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '10px', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '7px' }}>
                        <SkeletonBar width={40} height={18} radius="var(--r-xs)" />
                        <SkeletonBar width={52} height={10} />
                      </div>
                    ))}
                  </div>
                  {/* The crowd forecast that lands with the details: the
                      dial, its lines and the hourly bars. */}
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
                  {/* Stats row */}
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

                  {/* The crowd forecast, the map card's own panel (see sheetCrowd above),
                      high on the sheet so the first tap shows it. */}
                  {venueDetailModal.place_id && (
                    <div style={{ marginBottom: '8px' }}>
                      {/* A later day. Opened from a Birdie card about another
                          day (BirdiePanel's Details hands planDay over), the
                          sheet says how busy the place usually is that day
                          first, and the forecast under it says its bars are
                          today's: on Thursday the chart for "the 13th" was
                          Thursday's hours under a heading that did not say so. */}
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

                  {/* Happening here: the venue's own upcoming events, high on the card
                      because a dated event is the most time-bound thing on it. */}
                  <VenueEventsSection
                    // Keyed by place, so "Show all" and a failed photo belong
                    // to one venue and start over when the sheet moves on.
                    key={venueDetailModal.place_id || 'venue'}
                    events={venueDetailEvents}
                    // The seed photo only with its credit; without one the
                    // events are drawn on the art.
                    photos={(venueDetailModal.photos && venueDetailModal.photos.length > 0) ? venueDetailModal.photos : (seedCredit ? [venueDetailModal.photo_url] : [])}
                    // Google's credits, aligned with that same list.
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

                  {/* Hours */}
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

                  {/* Contact */}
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

                  {/* View Menu */}
                  {!venueDetailModal.loading && (
                    <a href={menuUrl || `https://www.google.com/search?q=${encodeURIComponent((venueDetailModal.name || '') + ' ' + (venueDetailModal.formatted_address || '') + ' menu')}`} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', textDecoration: 'none', marginBottom: '14px', transition: 'background-color 0.15s' }}>
                      {Icons.menuLines(colors.navy, 18)}
                      <span style={{ flex: 1, fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{menuUrl ? 'View menu' : 'Find the menu online'}</span>
                      {Icons.externalLink(colors.textTertiary, 14)}
                    </a>
                  )}

                  {/* Types/Tags */}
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

            {/* Active Promotions */}
            {venueDetailPromos.length > 0 && (
              <div style={{ padding: '0 16px 12px' }}>
                <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.gift(colors.steel, 14)} Deals and promotions</h4>
                {venueDetailPromos.map(p => (
                  <div key={p.id} style={{ padding: '10px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', marginBottom: '6px', border: `1px solid ${colors.steel}33` }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                      <p style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-primary)', margin: 0 }}>{p.title}</p>
                      {/* No userId: /public-promotions does not serve the owner's id and
                          does not need to, because the report route reads venue_user_id
                          off the row itself. */}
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
              {/* A tag check-in this client cannot see still gets through: the form
                  stays. */}
              {showReviewForm && !flocks.some(f => String(f.venueId) === String(venueDetailModal.place_id) && (f.memberCount || 0) >= 2) && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', lineHeight: 1.5 }}>You can review a venue after you have been there with a flock. Reviews from a flock with at least two people are the ones that count.</p>
              )}
              <div style={{ display: 'none' }}>
              </div>

              {/* Review Form */}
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
                        // Saved. Reading the list back is its own request with
                        // its own Try again: it shared this try, so a review
                        // that had posted was reported as not posted whenever
                        // the read after it failed. The reader is also the one
                        // tied to the open venue, so a sheet opened on another
                        // place meanwhile is not handed this one's reviews.
                        setShowReviewForm((open) => (open === placeId ? false : open));
                        loadVenueDetailReviews(placeId);
                      } catch (e) {
                        showToast(userMessage(e, "That review didn't post. Try again."), 'error');
                      }
                      setReviewSubmitting(false);
                    }} style={{ flex: 1, padding: '8px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: reviewRating ? colors.navy : colors.disabled, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: reviewRating ? 'pointer' : 'not-allowed' }}>
                      {reviewSubmitting ? 'Submitting...' : 'Submit Review'}
                    </button>
                    <button className="hit44 glass-btn glass-secondary" onClick={() => setShowReviewForm(false)} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Cancel</button>
                  </div>
                </div>
              )}

              {/* Review List */}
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
                  {/* The reply is set apart by its own surface and an indent instead. */}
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
                /* Two reviews' worth of shape, the row above's: the face, the
                   name, the stars and a line of text, no rating in them. */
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
              {/* Directions offers Apple Maps and Google Maps
                  (components/ui/MapsChooser.js); App Review asked for the
                  Apple Maps option. Google keeps the place page it had,
                  Google's own url or the place id; Apple Maps is located by
                  the place's coordinates, address and name. */}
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
                  pickVenueForFlock(pickingVenueForFlockId, {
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
                  setSelectedFlockId(pickingVenueForFlockId);
                  setPickingVenueForFlockId(null);
                  setCurrentTab('chat');
                  setCurrentScreen('chatDetail');
                } else if (venueDetailReturnTo) {
                  returnToChat();
                } else {
                  // A place found here can also go into a plan that is still deciding, as it does
                  // when that plan sent you here.
                  const deciding = plansTakingAPlace(flocks);
                  const startPlanHere = () => { setSelectedVenueForCreate(venueForPlan()); openCreateForm(); };
                  if (deciding.length === 0) { startPlanHere(); return; }
                  openPlanChooser({
                    venueName: venueDetailModal.name,
                    plans: deciding.slice(0, 6).map((f) => ({ id: f.id, name: f.name, when: f.time && f.time !== 'TBD' ? f.time : 'Time still open' })),
                    onPick: (flockId) => {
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
                    },
                    onNew: startPlanHere,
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

// A place opened with no name in hand (a check-in, the way back from Pro) whose read failed.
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
