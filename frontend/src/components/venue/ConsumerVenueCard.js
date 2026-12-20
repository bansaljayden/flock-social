// The venue card a map pin opens. The owner dashboard's Map tab uses it too.
import React, { useState } from 'react';
import { m } from 'framer-motion';
import Icons from '../ui/Icons';
import { GoogleMapsMark } from '../ui/GoogleCredit';
import { crowdLabelFor, compactHourLabel } from '../../lib/crowd';
import { isLaterDay } from '../../lib/usualNight';
import { submitVenueFeedback } from '../../services/api';
// Tables at this venue, for venues whose Flux sensor watches them.
import { useTableSummary } from '../../lib/tableSummaries';
import TableAvailability from './TableAvailability';
import { VENUE_PHOTO_PLACEHOLDER } from '../../lib/venuePhoto';
// REACT_APP_PURCHASES=off (a build that sells nothing): a forecast the server withholds
// is stated as a limit, with nothing offered and no Pro wording.

// Animated crowd dial — fills from 0 to target score with counting number, or shows the
// reading at once under Reduce Motion.
const AnimatedDial = React.memo(function AnimatedDial({ score, color }) {
  const textRef = React.useRef(null);
  const canvasRef = React.useRef(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = 60;
    const size = Math.round(cssSize * dpr);
    const center = size / 2;
    const radius = Math.round(26 * dpr);
    const lineWidth = Math.round(6 * dpr);
    canvas.width = size;
    canvas.height = size;

    const finalText = `${Math.round(score)}%`;
    // A WebView can refuse a 2D context (memory pressure does it). The figure
    // is the reading; the ring is decoration, so the figure stays.
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (textRef.current) textRef.current.textContent = finalText;
      return undefined;
    }

    // Cache the track color ONCE (was a getComputedStyle call per frame — expensive style recalc)
    const trackColor = getComputedStyle(document.documentElement).getPropertyValue('--border-default').trim() || '#334155';

    // Pre-render the static gray ring to an offscreen canvas — drawn once, blitted each frame.
    const trackCanvas = document.createElement('canvas');
    trackCanvas.width = size;
    trackCanvas.height = size;
    const tctx = trackCanvas.getContext('2d');
    if (tctx) {
      tctx.beginPath();
      tctx.arc(center, center, radius, 0, Math.PI * 2);
      tctx.strokeStyle = trackColor;
      tctx.lineWidth = lineWidth;
      tctx.stroke();
    }

    let raf;
    const start = performance.now();
    const ease = t => 1 - Math.pow(1 - t, 3);

    const draw = (val) => {
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(trackCanvas, 0, 0);
      if (val > 0) {
        ctx.beginPath();
        ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + (val / 100) * Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    };

    const tick = now => {
      const t = Math.min((now - start) / 1200, 1);
      const val = ease(t) * score;
      draw(val);
      if (textRef.current) textRef.current.textContent = `${Math.round(val)}%`;
      if (t < 1) raf = requestAnimationFrame(tick);
    };

    // Reduce Motion: the ring and the figure at the reading, at once.
    const reduceMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      draw(score);
      if (textRef.current) textRef.current.textContent = finalText;
      return undefined;
    }

    draw(0);
    if (textRef.current) textRef.current.textContent = '0%';
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score, color]);

  return (
    <div style={{ width: '60px', height: '60px', position: 'relative', flexShrink: 0 }}>
      {/* Glow lives on a SIBLING div — not on a parent of the canvas. Otherwise every
          canvas frame would force the browser to re-rasterize the drop-shadow. */}
      <div aria-hidden style={{ position: 'absolute', inset: 0, borderRadius: '50%', boxShadow: `0 4px 12px rgba(0,0,0,0.3), 0 0 8px ${color}30`, pointerEvents: 'none' }} />
      <canvas ref={canvasRef} style={{ width: '60px', height: '60px', position: 'absolute', top: 0, left: 0, transform: 'translateZ(0)' }} />
      <div style={{ position: 'absolute', inset: '6px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span ref={textRef} style={{ fontSize: 'var(--t-body)', fontWeight: '600', color, lineHeight: 1 }}>0%</span>
      </div>
    </div>
  );
});

// One option of the reality check.
const realityOptionStyle = (on, busy) => ({
  padding: '4px 12px',
  borderRadius: 'var(--r-sm)',
  border: `1.5px solid ${on ? 'var(--text-primary)' : 'var(--border-default)'}`,
  backgroundColor: on ? 'var(--text-primary)' : 'var(--bg-card-solid)',
  color: on ? 'var(--bg-card-solid)' : 'var(--text-primary)',
  fontSize: 'var(--t-meta)',
  fontWeight: '600',
  cursor: busy ? 'wait' : 'pointer',
  opacity: busy && !on ? 0.5 : 1,
});

// Self-contained state; remount per venue via key.
export const CrowdRealityCheck = React.memo(function CrowdRealityCheck({ placeId, venueName, predicted, ownerAsserted }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(null); // 'verified' | 'unverified'
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(null);
  const sending = React.useRef(false);
  if (!placeId) return null;
  if (sent) {
    // The forecast only learns from a report the server could verify (a check-in by tag,
    // or a plan with two people here).
    return (
      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', fontWeight: '500' }}>
        {sent === 'verified'
          ? 'Thanks. Real reports sharpen the forecast for everyone.'
          : 'Thanks. Reports from a night here with your flock go into the forecast; this one is noted.'}
      </p>
    );
  }
  if (!open) {
    return (
      <button className="hit44"
        onClick={() => setOpen(true)}
        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', margin: '0 0 8px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}
      >
        {ownerAsserted ? 'There now? Does this look right?' : 'There now? Rate the crowd'}
      </button>
    );
  }
  const opts = [
    // The words the score ladder actually uses (crowdLabelFor: Quiet, Not Busy,
    // Steady, Busy, Packed), narrowed to the three buckets this control has.
    { level: 1, label: 'Quiet' },
    { level: 2, label: 'Steady' },
    { level: 3, label: 'Packed' },
  ];
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', margin: '0 0 8px', animation: 'fadeSlideIn 0.25s ease-out' }}>
      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>
        How busy is it actually:
      </span>
      {opts.map(o => {
        const on = picked === o.level;
        return (
        <button className="hit44"
          key={o.level}
          disabled={busy}
          aria-pressed={on}
          onClick={async () => {
            if (sending.current) return;
            sending.current = true;
            setPicked(o.level);
            setBusy(true);
            setFailed(false);
            try {
              const saved = await submitVenueFeedback({
                venue_place_id: placeId,
                venue_name: venueName,
                crowd_level: o.level,
                predicted_score: typeof predicted === 'number' ? Math.round(predicted) : null,
              });
              setSent(saved && saved.verified ? 'verified' : 'unverified');
            } catch (err) {
              console.error('[RealityCheck] submit failed:', err);
              // Was console-only: the buttons came back with no word.
              setFailed(true);
              setBusy(false);
              setPicked(null);
            } finally {
              sending.current = false;
            }
          }}
          style={realityOptionStyle(on, busy)}
        >
          {o.label}
        </button>
        );
      })}
      {failed && (
        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-red-text)', fontWeight: '500' }}>That did not send. Try again.</span>
      )}
    </div>
  );
});

// Group admission likelihood — venue-type, size, and time-aware.
function getGroupAdmission(crowdScore, partySize, venue, clock) {
  if (!crowdScore && crowdScore !== 0) return null;
  if (!clock || !Number.isFinite(clock.hour) || !Number.isFinite(clock.day)) return null;
  const size = partySize || 1;
  const types = venue?.types || [];
  const reviews = venue?.user_ratings_total || venue?.review_count || 0;
  const hour = ((Math.trunc(clock.hour) % 24) + 24) % 24;
  const day = ((Math.trunc(clock.day) % 7) + 7) % 7;
  const isWeekendEvening = (day === 5 || day === 6) && hour >= 17;
  const isPeakDinner = hour >= 18 && hour <= 20;
  const isPeakLunch = hour >= 11 && hour <= 13;
  const has = (...tags) => types.some(t => tags.includes(t));

  // Venue size factor from reviews (more reviews = bigger venue = groups easier)
  const sizeFactor = reviews > 3000 ? 0.5 : reviews > 1000 ? 0.7 : reviews > 300 ? 0.85 : reviews > 100 ? 1.0 : 1.3;

  // Classify venue — group impact per person depends on how capacity-constrained it is
  let perPersonImpact;
  let category;

  // Open / unlimited capacity — group size doesn't matter
  if (has('park', 'amusement_park', 'zoo', 'aquarium', 'beach', 'campground',
    'national_park', 'dog_park', 'hiking_area', 'playground', 'ski_resort',
    'stadium', 'arena', 'shopping_mall', 'shopping_center', 'outlet_mall',
    'market', 'flea_market', 'farmers_market', 'tourist_attraction',
    'convention_center', 'fairground', 'water_park', 'theme_park')) {
    category = 'open';
    perPersonImpact = 0;
  }
  // Ticketed / assigned seating — group size barely matters
  else if (has('movie_theater', 'performing_arts_theater', 'concert_hall',
    'opera_house', 'live_music_venue', 'comedy_club', 'theater',
    'museum', 'art_gallery', 'science_museum', 'planetarium',
    'escape_room', 'go_kart_track', 'mini_golf')) {
    category = 'ticketed';
    perPersonImpact = 0.5;
  }
  // Large casual — high capacity, groups are easy
  else if (has('fast_food_restaurant', 'meal_takeaway', 'food_court',
    'gym', 'fitness_center', 'spa', 'bowling_alley', 'pool_hall',
    'casino', 'supermarket', 'grocery_store', 'department_store',
    'book_store', 'library', 'laundry', 'car_wash')) {
    category = 'large_casual';
    perPersonImpact = 0.8;
  }
  // Bars / breweries — standing room helps, but tables for groups are limited.
  else if (has('bar', 'pub', 'sports_bar', 'wine_bar', 'cocktail_bar',
    'beer_garden', 'brewery', 'winery', 'distillery', 'taproom')) {
    category = 'bar';
    perPersonImpact = 1.5;
  }
  // Entertainment — moderate impact
  else if (has('arcade', 'game_center', 'trampoline_park', 'laser_tag',
    'karaoke', 'billiard_hall', 'hookah_bar', 'lounge',
    'dance_club', 'night_club', 'batting_cage', 'rock_climbing_gym')) {
    category = 'entertainment';
    perPersonImpact = 1.2;
  }
  // Regular restaurants — table-based, groups need bigger tables
  else if (has('restaurant', 'diner', 'buffet_restaurant', 'steakhouse',
    'seafood_restaurant', 'pizza_restaurant', 'hamburger_restaurant',
    'american_restaurant', 'italian_restaurant', 'mexican_restaurant',
    'chinese_restaurant', 'japanese_restaurant', 'indian_restaurant',
    'thai_restaurant', 'korean_restaurant', 'vietnamese_restaurant',
    'mediterranean_restaurant', 'greek_restaurant', 'turkish_restaurant',
    'bbq_restaurant', 'ramen_restaurant', 'sushi_restaurant',
    'sandwich_shop', 'breakfast_restaurant', 'brunch_restaurant',
    'family_restaurant', 'food')) {
    category = 'restaurant';
    perPersonImpact = 2.0;
  }
  // Small / cozy — limited seating, groups take up a lot of space
  else if (has('cafe', 'coffee_shop', 'tea_house', 'juice_shop',
    'smoothie_shop', 'bakery', 'dessert_shop', 'ice_cream_shop',
    'donut_shop', 'patisserie', 'creperie', 'bubble_tea')) {
    category = 'small';
    perPersonImpact = 2.5;
  }
  // Fine dining — reservations are the norm, groups are hard
  else if (has('fine_dining_restaurant') || (venue?.price_level >= 3 && has('restaurant'))) {
    category = 'fine_dining';
    perPersonImpact = 3.0;
  }
  // Default — treat like a regular restaurant
  else {
    category = 'default';
    perPersonImpact = 1.5;
  }

  // Open venues — group size doesn't matter
  if (category === 'open') {
    return { text: 'No issues for groups', color: '#22C55E', icon: 'check' };
  }

  // Time pressure — peak hours make groups harder to seat
  let timeMult = 1.0;
  if (category === 'bar' || category === 'entertainment') {
    // Bars/clubs peak later
    if (isWeekendEvening && hour >= 21) timeMult = 1.5;
    else if (isWeekendEvening) timeMult = 1.3;
    else if (hour >= 21) timeMult = 1.2;
  } else {
    if (isWeekendEvening) timeMult = 1.4;
    else if (isPeakDinner) timeMult = 1.25;
    else if (isPeakLunch) timeMult = 1.1;
  }

  // Large group penalty — non-linear, 7+ is way harder than 4
  const groupPenalty = size <= 2 ? size : size <= 4 ? size * 1.1 : size * 1.4;

  const effectiveLoad = crowdScore + (groupPenalty * perPersonImpact * sizeFactor * timeMult);

  // Ticketed venues — simpler messaging
  if (category === 'ticketed') {
    if (size >= 6) return { text: 'Book ahead for group', color: '#F59E0B', icon: 'clock' };
    return { text: 'Buy tickets anytime', color: '#22C55E', icon: 'check' };
  }

  if (effectiveLoad < 40) return { text: 'Walk right in', color: '#22C55E', icon: 'check' };
  if (effectiveLoad < 55) return { text: 'Should be fine', color: '#22C55E', icon: 'check' };
  if (effectiveLoad < 70) return { text: 'Might wait briefly', color: '#F59E0B', icon: 'clock' };
  if (effectiveLoad < 85) return { text: 'Expect a wait', color: '#F59E0B', icon: 'clock' };
  if (effectiveLoad < 95) return { text: category === 'fine_dining' || size >= 5 ? 'Reservation needed' : 'Call ahead recommended', color: '#EF4444', icon: 'alert' };
  return { text: 'Reservation needed', color: '#EF4444', icon: 'alert' };
}

// This was an inline block inside the card below, so only a map pin's card
// could draw it. The venue sheet (components/overlays/VenueDetailSheet.js) is
// what a search row, a chat card and Birdie's Details open first, and it had
// no forecast at all: from a search the dial appeared only after closing the
// sheet with X, and from Birdie never. Both draw this now, so the dial and its
// words, whose number it is, the reality check, the group verdict, the
// hourly bars and the two tiles follow one set of rules wherever they appear:
// the paywall cover and REACT_APP_PURCHASES, whose clock the hours are on, the
// owner's number said as theirs, a closed room, and a read that did not come
// back. There is no LIVE or ESTIMATED chip (removed 2026-11-06), and no source
// line under the dial (gone with the app's fine print, 2026-11-28): the label
// beside the dial says "Flock estimate" for every number that is not the
// owner's, and the owner line says when it is theirs.
export function CrowdForecastPanel({
  venue: activeVenue,
  HOUR_ORDERING_MIN_GAP,
  crowdColorFor,
  crowdInkFor,
  colors,
  crowdData,
  crowdFetchFailed,
  crowdLoading,
  partySize,
  setPartySize,
  setPaywallTrigger,
  venueOwnerView = false,
  // The bars are always the next hours, so on another day's plan they are titled as
  // today's.
  planDate = null,
  // The map card's own navigation, below.
  allVenues = [],
  crowdAlternatives = [],
  openVenueDetail,
  setActiveVenue,
  setCrowdAlternatives,
  setCrowdData,
  setVenueDetailHistory,
  skipCrowdFetchRef,
  venueDetailHistory = [],
}) {
                // The detail modal writes the same state for whichever place it has open,
                // and an untagged read put venue A's score and chart on venue B's card.
                const cdTagged = crowdData && crowdData.forPlaceId === activeVenue.place_id ? crowdData : null;
                // Falling through would draw the "---" ring, and genHourly below would
                // invent a chart out of a zero.
                if (cdTagged && cdTagged.forecastAccess?.locked === true && !Number.isFinite(cdTagged.score)) {
                  const limit = Number.isFinite(cdTagged.forecastAccess.limit) ? cdTagged.forecastAccess.limit : null;
                  return (
                    <m.div initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.15, type: 'spring', damping: 20, stiffness: 300 }} style={{ backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '6px', border: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div aria-hidden="true" style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', flexShrink: 0, border: '3px dashed var(--border-mid)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {Icons.lock('var(--text-tertiary)', 18)}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ margin: 0, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>{(process.env.REACT_APP_PURCHASES !== 'off') ? 'Crowd level is part of Flock Pro' : "You've reached this month's limit"}</p>
                        <p style={{ margin: '2px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                          {limit ? `You've checked ${limit} venues this month. ` : "You've used this month's venues. "}Places you already opened stay open.
                        </p>
                      </div>
                      {!venueOwnerView && (process.env.REACT_APP_PURCHASES !== 'off') && (
                        <button type="button" className="hit44" onClick={(e) => { e.stopPropagation(); if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id); }} style={{ background: 'none', border: 'none', padding: '4px 0', cursor: 'pointer', font: 'inherit', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.steel, whiteSpace: 'nowrap', flexShrink: 0 }}>
                          See Pro
                        </button>
                      )}
                    </m.div>
                  );
                }
                // A read without a finite score is a read with no estimate:
                // the dial drew it as "NaN%".
                const cd = cdTagged && Number.isFinite(cdTagged.score) ? cdTagged : null;
                const noEstimate = crowdFetchFailed || (!!cdTagged && !cd);
                const score = cd ? cd.score : (activeVenue.crowd || 0);
                // The reading the dial is drawing, which the Now bar and the trend arrow
                // copy.
                const dialScore = cd ? cd.score : (Number.isFinite(score) && score > 0 ? score : null);
                // One vocabulary, one set of cut points, shared with the backend and the
                // site.
                const label = cd ? cd.label : crowdLabelFor(score);
                const crowdColor = crowdColorFor(score, colors) || '#22C55E';
                // Whose number the dial draws.
                const ownersNumber = cd?.confidenceBasis === 'owner_report' || !!cd?.ownerReport?.applied;

                // `local: false` means the server could not resolve the venue's
                // offset and used the caller's clock, so we do the same.
                const vClock = cd?.venueClock?.local ? cd.venueClock : null;
                const deviceHour = new Date().getHours();
                const nowHour = vClock ? vClock.hour : deviceHour;
                const nowDay = vClock ? vClock.day : new Date().getDay();
                // Only worth surfacing when the two clocks actually disagree.
                const venueLocalTime = (vClock && vClock.hour !== deviceHour)
                  ? (() => {
                      const h = ((vClock.hour % 24) + 24) % 24;
                      return h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
                    })()
                  : null;

                // Generate client-side hourly forecast when API data is unavailable
                const fmtH = (h24) => { const hh = ((h24 % 24) + 24) % 24; if (hh === 0) return '12 AM'; if (hh < 12) return `${hh} AM`; if (hh === 12) return '12 PM'; return `${hh - 12} PM`; };
                const genHourly = () => {
                  const now = nowHour;
                  const types = activeVenue.types || [];
                  const isBar = types.some(t => ['bar', 'night_club'].includes(t));
                  const isCafe = types.some(t => ['cafe', 'juice_shop', 'smoothie_shop', 'juice_bar', 'tea_house', 'coffee_shop'].includes(t));
                  const isDiner = types.some(t => ['diner', 'breakfast_restaurant', 'brunch_restaurant'].includes(t));
                  const isMall = types.some(t => t === 'shopping_mall');
                  const isGym = types.some(t => ['gym', 'fitness_center'].includes(t));
                  const isLibrary = types.some(t => ['library', 'museum'].includes(t));
                  const day = nowDay;
                  const wkend = day === 5 || day === 6;
                  return Array.from({ length: 12 }, (_, i) => {
                    const h = now + i;
                    const h24 = ((h % 24) + 24) % 24;
                    // "Now" always matches the actual score
                    if (i === 0) return { hour: fmtH(h), score };
                    let s = score;
                    if (isBar) {
                      if (wkend && h24 >= 21) s = score + 25;
                      else if (h24 >= 21) s = score + 18;
                      else if (wkend && h24 >= 18) s = score + 10;
                      else if (h24 >= 18) s = score + 5;
                      else if (h24 >= 14) s = score - 20;
                      else s = score - 30;
                    } else if (isDiner) {
                      if (h24 >= 7 && h24 <= 9) s = score + 18;
                      else if (h24 >= 10 && h24 <= 11) s = score + 12;
                      else if (h24 >= 11 && h24 <= 13) s = score + 10;
                      else if (h24 >= 14 && h24 <= 16) s = score - 10;
                      else if (h24 >= 17 && h24 <= 20) s = score - 5;
                      else s = score - 20;
                    } else if (isCafe) {
                      if (h24 >= 7 && h24 <= 9) s = score + 15;
                      else if (h24 >= 10 && h24 <= 11) s = score + 5;
                      else if (h24 >= 12 && h24 <= 14) s = score - 5;
                      else if (h24 >= 15 && h24 <= 19) s = score - 15;
                      else s = score - 30;
                    } else if (isMall) {
                      if (wkend && h24 >= 12 && h24 <= 17) s = score + 18;
                      else if (wkend && h24 >= 10 && h24 <= 11) s = score + 10;
                      else if (h24 >= 12 && h24 <= 14) s = score + 10;
                      else if (h24 >= 15 && h24 <= 17) s = score + 5;
                      else if (h24 >= 18 && h24 <= 20) s = score + 3;
                      else s = score - 15;
                    } else if (isGym) {
                      if (!wkend && h24 >= 17 && h24 <= 19) s = score + 18;
                      else if (!wkend && h24 >= 6 && h24 <= 8) s = score + 12;
                      else if (wkend && h24 >= 9 && h24 <= 11) s = score + 10;
                      else if (h24 >= 12 && h24 <= 14) s = score + 3;
                      else s = score - 15;
                    } else if (isLibrary) {
                      if (wkend && h24 >= 11 && h24 <= 15) s = score + 12;
                      else if (h24 >= 11 && h24 <= 14) s = score + 8;
                      else if (h24 >= 15 && h24 <= 17) s = score + 3;
                      else s = score - 15;
                    } else {
                      // Restaurant / default
                      if (h24 >= 18 && h24 <= 20) s = score + 15;
                      else if (h24 >= 11 && h24 <= 13) s = score + 10;
                      else if (h24 >= 21 && h24 <= 22) s = wkend ? score + 5 : score - 5;
                      else if (h24 >= 14 && h24 <= 17) s = score - 15;
                      else s = score - 25;
                    }
                    return { hour: fmtH(h), score: Math.round(Math.max(5, Math.min(95, s))) };
                  });
                };

                const hourlyData = cd?.hourly || genHourly();
                const categoryShape = !!cd && !cd.hourly && !crowdFetchFailed;

                // Extract real hours: prefer crowd API, fall back to venue search opening_hours
                const venueOH = activeVenue.opening_hours;

                // Find the period that actually contains "now".
                const activePeriod = (() => {
                  const periods = venueOH?.periods;
                  if (!periods || !periods.length) return null;
                  const getHour = (t) => (
                    t == null ? null
                      : typeof t.hour === 'number' ? t.hour
                      : (typeof t.time === 'string' && t.time.length >= 4) ? parseInt(t.time.slice(0, 2), 10)
                      : null
                  );
                  const getMin = (t) => (
                    t == null ? 0
                      : typeof t.minute === 'number' ? t.minute
                      : (typeof t.time === 'string' && t.time.length >= 4) ? parseInt(t.time.slice(2, 4), 10)
                      : 0
                  );
                  const now = new Date();
                  // minute-of-week (0..10079)
                  const nowMOW = now.getDay() * 1440 + now.getHours() * 60 + now.getMinutes();
                  for (const p of periods) {
                    if (!p.open) continue;
                    const oH = getHour(p.open);
                    if (oH == null) continue;
                    const cH = getHour(p.close);
                    const oMOW = (p.open.day ?? 0) * 1440 + oH * 60 + getMin(p.open);
                    let cMOW = p.close
                      ? ((p.close.day ?? 0) * 1440 + (cH ?? 0) * 60 + getMin(p.close))
                      : oMOW + 24 * 60; // 24/7 venues sometimes omit close
                    if (cMOW <= oMOW) cMOW += 7 * 1440; // wrap to next week
                    let n = nowMOW;
                    if (n < oMOW) n += 7 * 1440;
                    if (n >= oMOW && n < cMOW) return { openHour: oH, closeHour: (cH === 0 ? 24 : cH) };
                  }
                  // No period contains "now" — fall back to today's first period
                  const today = now.getDay();
                  const tp = periods.find(pd => pd.open?.day === today);
                  if (!tp) return null;
                  const oH = getHour(tp.open);
                  const cH = getHour(tp.close);
                  return { openHour: oH, closeHour: cH === 0 ? 24 : cH };
                })();

                const venueOpenHour = activePeriod?.openHour ?? cd?.openHour ?? null;
                const venueCloseHour = activePeriod?.closeHour ?? cd?.closeHour ?? null;

                // Compute isOpen — prefer explicit API signal, fall back to today's hours, then null
                const computedIsOpen = (venueOpenHour != null && venueCloseHour != null)
                  ? (venueCloseHour > venueOpenHour
                      ? (nowHour >= venueOpenHour && nowHour < venueCloseHour)       // normal hours e.g. 9–18
                      : (nowHour >= venueOpenHour || nowHour < venueCloseHour))      // overnight e.g. 17–02
                  : null;
                const realIsOpen = cd?.isOpen ?? venueOH?.openNow ?? computedIsOpen;
                const isOpen = realIsOpen;
                const isClosed = isOpen === false;

                // Closed all day = venue is closed AND we have no opening window for today
                const closedAllDay = isClosed && venueOpenHour == null;

                // Wait estimate — only show actual wait if busy (70%+). Under 70% = no meaningful wait.
                const getWait = () => {
                  if (isClosed) return 'Closed';
                  if (cd && cd.waitEstimate) return cd.waitEstimate;
                  if (score < 70) return 'No wait';
                  const types = activeVenue.types || [];
                  const isBarType = types.some(t => ['bar', 'night_club'].includes(t));
                  const isCafeType = types.some(t => ['cafe', 'juice_shop', 'smoothie_shop', 'juice_bar', 'tea_house', 'coffee_shop'].includes(t));
                  if (isBarType) return score <= 85 ? '5-10 min' : '10-15 min';
                  if (isCafeType) return score <= 85 ? '5-10 min' : '10-15 min';
                  return score <= 85 ? '10-20 min' : '20-35 min';
                };
                const waitText = getWait();

                // Peak and best-time come from the server or they do not exist.
                const peakText = cd?.peak || null;
                // A closed venue can never be 'Now is good'. Say nothing rather
                // than guess a replacement hour.
                const bestText = (isClosed && cd?.bestTime === 'Now is good') ? null : (cd?.bestTime || null);


                const chartBars = (() => {
                  // Per-bar openness now comes from the server.
                  const apiHourly = !!cd?.hourly;
                  const infos = hourlyData.map((h, i) => {
                    const isNow = i === 0;
                    const parsedH = ((nowHour + i) % 24 + 24) % 24;
                    // A live score for Now means the venue is open now, whatever the
                    // posted hours claim.
                    const hasLiveNow = isNow && dialScore != null;
                    const hourClosed = (isNow && isClosed) ? true : hasLiveNow ? false : (closedAllDay ? true : (
                      apiHourly
                        ? h.open === false
                        : (venueOpenHour != null && venueCloseHour != null)
                          ? (venueCloseHour > venueOpenHour
                              ? (parsedH < venueOpenHour || parsedH >= venueCloseHour)
                              : (parsedH >= venueCloseHour && parsedH < venueOpenHour))
                          : (isClosed && isNow)
                    ));
                    // Defend against null / NaN scores; the 'Now' bar mirrors the
                    // live header score so the chart and dial never disagree.
                    const liveScoreForNow = isNow ? dialScore : null;
                    const safeScore = liveScoreForNow != null
                      ? liveScoreForNow
                      : (Number.isFinite(h.score) ? h.score : 0);
                    // The server names which bar its best-time sentence means, so
                    // the chart marks the same hour instead of guessing one.
                    const isBest = cd?.bestIndex === i && !cd?.bestIsNow;
                    return { h, isNow, hourClosed, safeScore, isBest };
                  });
                  let end = infos.length;
                  while (end > 1 && infos[end - 1].hourClosed) end--;
                  return infos.slice(0, end);
                })();

                return (
              <m.div initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.15, type: 'spring', damping: 20, stiffness: 300 }} style={{ backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', padding: '8px 10px', marginBottom: '6px', border: '1px solid var(--border-subtle)' }}>
                {/* While the read is out the dial and the bars draw their own grey
                    shapes; this says so in words a screen reader gets and nobody else
                    sees. */}
                {crowdLoading && <span className="sr-only">Loading the crowd reading</span>}
                {/* A schedule FACT, never a crowd claim: the same-day ablation measured
                    no lift the model could stand behind, so this states who plays and
                    stops. */}
                {cd?.gameNight?.teams?.length > 0 && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-primary)', fontWeight: '600', margin: '0 0 4px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cd.gameNight.homeGame && cd.gameNight.homeGame.distanceKm <= 10 && cd.gameNight.homeGame.venueName
                      ? `${cd.gameNight.homeGame.team} home game tonight at ${cd.gameNight.homeGame.venueName}`
                      : `${cd.gameNight.teams.length === 1
                          ? cd.gameNight.teams[0]
                          : cd.gameNight.teams.slice(0, -1).join(', ') + ' and ' + cd.gameNight.teams[cd.gameNight.teams.length - 1]} play tonight`}
                  </p>
                )}
                {/* Server decides `applied` AND the words (ownerReport.noun,
                    category-derived in utils/venueLabel.js); this only prints them. */}
                {cd?.ownerReport?.applied && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-primary)', fontWeight: '600' }}>
                      The {cd.ownerReport.noun || 'venue'} says it's at {cd.score}% right now
                    </span>
                    {(() => {
                      const mins = Math.round((Date.now() - Date.parse(cd.ownerReport.reportedAt)) / 60000);
                      return Number.isFinite(mins) && mins >= 0
                        ? <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{mins <= 1 ? 'set just now' : `set ${mins} min ago`}</span>
                        : null;
                    })()}
                  </div>
                )}
                {cd?.calibration?.feedbackUsed && ((cd?.ownerReport && !cd.ownerReport.applied) || Math.abs(cd.calibration.predictionDrift) > 15) && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                    {/* The owner's figure when real reports outranked it — shown as
                        information, never as the number. */}
                    {cd?.ownerReport && !cd.ownerReport.applied && (
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>The {cd.ownerReport.noun || 'venue'} says {cd.ownerReport.percent}%.</span>
                    )}
                    {Math.abs(cd.calibration.predictionDrift) > 15 && (
                      <span style={{ fontSize: 'var(--t-meta)', padding: '1px 6px', borderRadius: 'var(--r-sm)', backgroundColor: cd.calibration.predictionDrift > 0 ? 'rgba(239,68,68,0.1)' : 'rgba(34,197,94,0.1)', color: cd.calibration.predictionDrift > 0 ? colors.red : '#16a34a', fontWeight: '500' }}>
                        {cd.calibration.predictionDrift > 0 ? 'Trending busier than expected' : 'Trending quieter than expected'}
                      </span>
                    )}
                  </div>
                )}

                {/* Crowd Meter */}
                <m.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, type: 'spring', damping: 18, stiffness: 260 }} style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
                  {isClosed ? (
                    <div style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--border-default)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)' }}>---</span>
                      </div>
                    </div>
                  ) : (!cd && noEstimate) ? (
                    <div style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', flexShrink: 0, backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)' }}>---</span>
                    </div>
                  ) : !cd ? (
                    <div className="skeleton" style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', flexShrink: 0 }} />
                  ) : (
                    /* `score`, not a second variable for the same number. */
                    <AnimatedDial score={score} color={crowdColor} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {noEstimate && !isClosed ? (
                      /* The dial and the chart already say a failed read; this
                         column pulsed forever (Explore audit, 2026-09-05). */
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>No crowd read for this spot right now.</p>
                    ) : !cd && !isClosed ? (
                      <>
                        <div className="skeleton" style={{ width: '55%', height: '14px', borderRadius: '4px', marginBottom: '8px' }} />
                        <div className="skeleton" style={{ width: '40%', height: '11px', borderRadius: '4px', marginBottom: '8px' }} />
                        <div className="skeleton" style={{ width: '70%', height: '11px', borderRadius: '4px' }} />
                      </>
                    ) : isClosed ? (
                      <>
                        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.redText, margin: 0 }}>{closedAllDay ? 'Closed Today' : 'Currently Closed'}</p>
                        {!closedAllDay && ((cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off')) || bestText) && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                            {Icons.clock(colors.steel, 12)}
                            {cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off') ? (
                              <button type="button" onClick={(e) => { e.stopPropagation(); if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id); }} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', font: 'inherit', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.steel, cursor: 'pointer' }}>
                                Best time to visit is part of Flock Pro
                              </button>
                            ) : (
                              <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel }}>Best time to visit: {bestText}</span>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: crowdInkFor(score, colors) || crowdColor, margin: 0 }}>{label}{!ownersNumber && <span style={{ fontWeight: '500' }}> · Flock estimate</span>}</p>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '3px 0' }}>{waitText === 'No wait' ? 'No wait expected' : /^\d|^~/.test(waitText) ? `Est. wait: ${waitText}` : waitText}</p>
                        {((cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off')) || bestText) && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          {Icons.clock(colors.steel, 12)}
                          {cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off') ? (
                            <button type="button" onClick={(e) => { e.stopPropagation(); if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id); }} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', font: 'inherit', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.steel, cursor: 'pointer' }}>
                              Least crowded time is part of Flock Pro
                            </button>
                          ) : (
                            <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel }}>Least crowded: {bestText}</span>
                          )}
                        </div>
                        )}
                      </>
                    )}
                  </div>
                </m.div>

                {/* One-tap crowd reality check (open venues, after the score loads) */}
                {!isClosed && !!cd && !venueOwnerView && (
                  <CrowdRealityCheck key={activeVenue.place_id} placeId={activeVenue.place_id} venueName={activeVenue.name} predicted={score} ownerAsserted={!!cd?.ownerReport?.applied} />
                )}

                {/* Group Admission. Only over a read of an open room. The
                    verdict is the read's score plus the party's weight, and
                    with no read `score` falls back to the pin's number, or to
                    a placeholder 0 on the sheet, whose venue carries none. So
                    the sheet said "No crowd read for this spot right now.
                    Walk right in (4)" under no read, the same under the
                    loading chip, and "Closed Today ... Expect a wait (6)" for
                    a closed room. partySize lasts the session, so one tap on a
                    chip put that on every venue after it. The chips go with
                    the verdict: a party asked for with nothing to answer it
                    is a question the card cannot answer. */}
                {!!cd && !isClosed && (
                <m.div initial={{ opacity: 0, y: 16, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.4, type: 'spring', damping: 20, stiffness: 280 }} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                  {partySize === null ? (
                    <>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>Group:</span>
                      <div style={{ display: 'flex', gap: '4px', flex: 1 }}>
                        {[1, 2, 3, 4, 5, 6, '7+'].map(n => (
                          <button className="hit44" key={n} onClick={() => setPartySize(typeof n === 'number' ? n : 7)}
                            style={{ flex: 1, padding: '3px 0', borderRadius: 'var(--r-xs)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', transition: 'all 0.15s ease' }}
                            onMouseEnter={e => { e.currentTarget.style.background = 'rgba(45,90,135,0.14)'; e.currentTarget.style.borderColor = '#2d5a87'; e.currentTarget.style.color = '#2d5a87'; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'var(--bg-card-solid)'; e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-primary)'; }}>
                            {n}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (() => {
                    // The score and the hour, together, or the verdict is about an hour
                    // nobody is looking at.
                    const admission = getGroupAdmission(score, partySize, activeVenue, { hour: nowHour, day: nowDay });
                    if (!admission) return null;
                    return (
                      <>
                        <div style={{ width: '6px', height: '6px', borderRadius: '3px', backgroundColor: admission.color, flexShrink: 0 }} />
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: admission.color }}>{admission.text}</span>
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>({partySize})</span>
                        <button className="hit44" onClick={() => setPartySize(null)} style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', marginLeft: 'auto' }}>Change</button>
                      </>
                    );
                  })()}
                </m.div>
                )}

                {cd?.forecastAccess?.locked && !(process.env.REACT_APP_PURCHASES !== 'off') ? (
                  <m.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.4, ease: 'easeOut' }} style={{ marginBottom: '6px', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px dashed var(--border-default)', backgroundColor: 'var(--bg-card-solid)' }}>
                    <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', lineHeight: 1.4 }}>You've reached this month's limit for hourly charts.</span>
                  </m.div>
                ) : cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off') ? (
                  <m.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.4, ease: 'easeOut' }} style={{ marginBottom: '6px' }}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id); }} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px dashed var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left', font: 'inherit' }}>
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', lineHeight: 1.4 }}>The hour-by-hour chart is part of Flock Pro.</span>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.steel, whiteSpace: 'nowrap' }}>See Pro</span>
                    </button>
                  </m.div>
                ) : (!cd && noEstimate) ? (
                  /* A closed room's column says Closed instead, so there the one line is
                     here, with no heading over it. */
                  isClosed ? (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '0 0 6px' }}>No crowd read for this spot right now.</p>
                  ) : null
                ) : (
                /* Hourly Forecast Graph — fades in immediately, bars animate up */
                <m.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.4, ease: 'easeOut' }} style={{ marginBottom: '6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
                    {/* The hours are the venue's, not the phone's. */}
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>
                      {categoryShape ? 'Typical crowd for a place like this' : isLaterDay(planDate) ? "Today's crowd by hour" : 'Expected crowd by hour'}{venueLocalTime ? <span style={{ fontWeight: '500' }}> · {venueLocalTime} there</span> : ''}
                    </p>
                    {(() => {
                      if (!cd) return null; // no trend claims without a read
                      // No trend out of a closed hour or into one.
                      if (isClosed || hourlyData[1]?.open === false) return null;
                      // The dead zone is HOUR_ORDERING_MIN_GAP, the measured
                      // hour-ordering floor. It used to be 5, justified in this
                      // comment by the model's level MAE being about 5 points,
                      // and that was a level argument licensing an ordering
                      // claim: "Rising" says the next hour OUTRANKS this one,
                      // and inside ten points that call is a coin flip
                      // (HOUR-RANKING-EVAL.md). Every server-side hour
                      // comparison refuses below the same number, so this arrow
                      // stopped being the one surface willing to name a
                      // direction the best-time sentence beside it refuses to.
                      const cur = dialScore != null ? dialScore : (Number.isFinite(hourlyData[0]?.score) ? hourlyData[0].score : null);
                      const next = Number.isFinite(hourlyData[1]?.score) ? hourlyData[1].score : null;
                      if (cur == null || next == null || next <= 0) return null;
                      const diff = next - cur;
                      const rising = diff >= HOUR_ORDERING_MIN_GAP;
                      const falling = diff <= -HOUR_ORDERING_MIN_GAP;
                      const arrow = rising ? Icons.trendingUp : falling ? Icons.trendingDown : Icons.arrowRight;
                      const label = rising ? 'Rising' : falling ? 'Falling' : 'Steady';
                      const color = rising ? colors.red : falling ? colors.steel : 'var(--text-secondary)';
                      return (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: 'var(--t-meta)', fontWeight: '500', color }}>{arrow(color, 12)} {label}</span>
                      );
                    })()}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '56px' }}>
                    {/* Skeleton bars while the prediction loads — never fake colored
                        data. */}
                    {!cd ? [34, 46, 40, 52, 44, 38, 50, 42, 36, 48, 40, 32].map((hgt, i) => (
                      <div key={i} style={{ flex: 1, display: 'flex', alignItems: 'flex-end', height: '100%' }}>
                        <div className="skeleton" style={{ width: '100%', height: `${hgt}px`, borderRadius: '3px 3px 1px 1px' }} />
                      </div>
                    )) : chartBars.map((b, i) => {
                      const barColor = b.hourClosed ? 'var(--text-tertiary)' : (crowdColorFor(b.safeScore, colors) || '#22C55E');
                      const barH = b.hourClosed ? 10 : Math.max(Math.min(b.safeScore, 100) * 0.5, 4);
                      return (
                      <div key={i} style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', minWidth: 0, height: '100%' }}>
                        {/* Faint track behind every slot so chart structure reads even when bars are short */}
                        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '100%', backgroundColor: 'var(--border-subtle, rgba(148,163,184,0.12))', borderRadius: '3px', opacity: 0.5 }} />
                        <div style={{
                          position: 'relative',
                          width: '100%',
                          height: `${barH}px`,
                          borderRadius: '3px 3px 1px 1px',
                          backgroundColor: barColor,
                          opacity: b.hourClosed ? 0.55 : b.isNow ? 1 : 0.9,
                          boxShadow: 'none',
                          transformOrigin: 'bottom',
                          animation: `barRise 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) ${i * 0.04}s both`,
                          transition: `height 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) ${i * 0.035}s`,
                          flexShrink: 0,
                        }} />
                        {/* The hour the best-time sentence names, marked so the
                            chart and the sentence point at the same bar. */}
                        {b.isBest && <div aria-hidden style={{ position: 'absolute', top: 0, left: '50%', transform: 'translateX(-50%)', width: '4px', height: '4px', borderRadius: '2px', backgroundColor: colors.steel }} />}
                      </div>
                      );
                    })}
                  </div>
                  {/* A slot is about 26px wide at 390 and 20px at 320, and "10 PM" is
                      about 33px of 12px text, so every label wrapped to two lines ("10 /
                      PM"). */}
                  <div style={{ display: 'flex', gap: '2px', marginTop: '2px' }}>
                    {!cd ? null : chartBars.map((b, i) => (
                      <span key={i} className={i % 2 ? 'crowd-hour crowd-hour-alt' : 'crowd-hour'} style={{ flex: 1, textAlign: 'center', fontSize: 'var(--t-meta)', color: b.isNow ? 'var(--text-primary)' : 'var(--text-tertiary)', fontWeight: b.isNow ? '500' : '400', minWidth: 0, whiteSpace: 'nowrap' }}>
                        {b.isNow ? 'Now' : (
                          <>
                            <span className="crowd-hour-text" aria-hidden="true">{compactHourLabel(b.h.hour)}</span>
                            <span className="sr-only">{b.h.hour}</span>
                          </>
                        )}
                      </span>
                    ))}
                  </div>
                </m.div>
                )}

                {/* Busiest hours. Drawn with a read only. It used to be drawn
                    without one at opacity 0, so it held an empty gap open
                    under "No crowd read". It is one line, not a bordered tile
                    inside the card: the wait it sat beside is said once, by
                    the line under the dial ("Est. wait: 20-35 min"), and the
                    tile beside this one said it a second time. */}
                {!!cd && (
                <m.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.8, duration: 0.4, ease: 'easeOut' }} style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      {Icons.trendingUp(colors.red, 12)}
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>Busiest hours</span>
                    </span>
                    {/* `peak` is one of the fields the forecast gate withholds
                        (routes/crowd.js LOCKED_FORECAST_FIELDS), so under the
                        paywall this tile printed the words BUSIEST HOURS over
                        nothing at all: an empty box that reads as a broken
                        card, not as a boundary. It says in words that the
                        figure is in Flock Pro, with the same tap target as the
                        best-time line above it. Both used to blur an hour
                        nobody measured, the same one on every venue, closed
                        ones included, which read as a real figure behind
                        glass. */}
                    {closedAllDay ? (
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.redText }}>Closed Today</span>
                    ) : cd?.forecastAccess?.locked && !(process.env.REACT_APP_PURCHASES !== 'off') ? (
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>Not available</span>
                    ) : cd?.forecastAccess?.locked && (process.env.REACT_APP_PURCHASES !== 'off') ? (
                      <button type="button" onClick={(e) => { e.stopPropagation(); if (!venueOwnerView) setPaywallTrigger('forecast', activeVenue && activeVenue.place_id); }} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', font: 'inherit', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.steel, cursor: 'pointer' }}>
                        Part of Flock Pro
                      </button>
                    ) : (
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>{peakText}</span>
                    )}
                </m.div>
                )}

                {/* Quieter Options */}
                {/* The outer condition also only checked the CATEGORY filter, so the
                    heading could render over an empty row. */}
                {!venueOwnerView && (crowdAlternatives.length > 0 || (!cd && typeof score === 'number' && allVenues.filter(v => v.id !== activeVenue.id && v.category === activeVenue.category && typeof v.crowd === 'number' && v.crowd < score && v.opening_hours?.openNow !== false).length > 0)) && (
                <m.div initial={{ opacity: 0, y: 14 }} animate={cd ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }} transition={{ delay: 1.0, duration: 0.4, ease: 'easeOut' }}>
                  <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '4px' }}>Less crowded nearby</p>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {(crowdAlternatives.length > 0 ? crowdAlternatives.slice(0, 2) : allVenues.filter(v => v.id !== activeVenue.id && v.category === activeVenue.category && typeof v.crowd === 'number' && typeof score === 'number' && v.crowd < score && v.opening_hours?.openNow !== false).sort((a, b) => a.crowd - b.crowd).slice(0, 2)).map((v, i) => (
                      <button key={v.placeId || v.id || i} className="hit44 glass-btn glass-secondary" onClick={() => {
                        const pid = v.placeId || v.place_id;
                        if (pid) {
                          setVenueDetailHistory(prev => [...prev, { activeVenue, crowdData: cd, crowdAlternatives }]);
                          // The place's pin coordinates when the map has it (a
                          // row from the server carries none), so Get Directions
                          // can pin it in Apple Maps before Place Details
                          // answers instead of searching for the name, which can
                          // land on another branch of a chain.
                          const pin = v.location || allVenues.find(x => x.place_id === pid)?.location;
                          openVenueDetail(pid, { name: v.name, place_id: pid, lat: pin?.latitude, lng: pin?.longitude }, { panMap: true });
                        } else {
                          setActiveVenue(v);
                        }
                      }} style={{ flex: 1, padding: '6px', backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-sm)', cursor: 'pointer', textAlign: 'left' }}>
                        <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0 }}>{v.name}</p>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
                          <div style={{ width: '6px', height: '6px', borderRadius: '3px', backgroundColor: crowdColorFor(v.score ?? v.crowd, colors) || 'var(--border-mid)' }} />
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{v.label || crowdLabelFor(v.score ?? v.crowd) || 'No reading yet'}{v.confidenceBasis === 'owner_report' ? `, the ${v.ownerReport?.noun || 'venue'} says` : ''}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </m.div>
                )}

                {/* Back to previous venue button */}
                {venueDetailHistory.length > 0 && (
                  <button onClick={() => {
                    const prev = venueDetailHistory[venueDetailHistory.length - 1];
                    setVenueDetailHistory(h => h.slice(0, -1));
                    if (prev.activeVenue) {
                      skipCrowdFetchRef.current = prev.crowdData?.lastUpdated || true;
                      setActiveVenue(prev.activeVenue);
                      setCrowdData(prev.crowdData);
                      setCrowdAlternatives(prev.crowdAlternatives || []);
                      if (window.__flockPanToVenue && prev.activeVenue.place_id) {
                        const loc = prev.activeVenue.location;
                        window.__flockPanToVenue({ place_id: prev.activeVenue.place_id, lat: loc?.latitude, lng: loc?.longitude, name: prev.activeVenue.name, address: prev.activeVenue.addr || prev.activeVenue.formatted_address, rating: prev.activeVenue.stars || prev.activeVenue.rating, photo_url: prev.activeVenue.photo_url });
                      }
                    }
                  }} className="hit44 glass-btn glass-secondary" style={{ width: '100%', padding: '8px', marginTop: '8px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.navy}30`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                    {Icons.arrowLeft(colors.navy, 14)} Back to {venueDetailHistory[venueDetailHistory.length - 1]?.activeVenue?.name || 'Previous Venue'}
                  </button>
                )}
              </m.div>
                );
}

  // ONE venue card for every map surface.
export default function ConsumerVenueCard({
  // Module-level helpers and constants App.js declares once and shares with other
  // surfaces, so they stay declared there and arrive here.
  HOUR_ORDERING_MIN_GAP,
  crowdColorFor,
  crowdInkFor,
  resolveVenuePhoto,
  // All forty are const, so none of them can be reassigned later in the same render and
  // read stale through the props object the call site builds.
  activeVenue,
  allVenues,
  checkinJustSaved,
  checkinSaving,
  colors,
  confirmClick,
  crowdAlternatives,
  crowdData,
  crowdFetchFailed,
  crowdLoading,
  handleCheckIn,
  lastCheckinAt,
  openVenueDetail,
  partySize,
  pickingVenueForCreate,
  pickingVenueForDm,
  pickingVenueForFlockId,
  pinDmVenueNow,
  selectedDmId,
  sensorData,
  sensorHistory,
  setActiveVenue,
  setCrowdAlternatives,
  setCrowdData,
  setCurrentScreen,
  setCurrentTab,
  setPartySize,
  setPaywallTrigger,
  setPickingVenueForCreate,
  setPickingVenueForDm,
  setPickingVenueForFlockId,
  setSelectedDmId,
  setSelectedFlockId,
  setSelectedVenueForCreate,
  setVenueDetailHistory,
  setVenueDetailReturnTo,
  skipCrowdFetchRef,
  // The party Discover is browsing for (App.js's tableParty): the flock a
  // venue is being picked for, else two.
  tableParty,
  updateFlockVenue,
  venueDetailHistory,
  venueDetailReturnTo,
  // The card's own option, default unchanged from the old parameter list: the
  // consumer card is what you get when nobody asks for the owner variant.
  venueOwnerView = false,
}) {
    // The table summary, read before the guard because a hook has to run on every render.
    const tableLineParty = pickingVenueForFlockId ? tableParty : (partySize || tableParty);
    const tableSummary = useTableSummary(activeVenue?.place_id || null, tableLineParty);
    if (!activeVenue) return null;
    return (
          <m.div
            key={activeVenue.id || activeVenue.place_id}
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', damping: 22, stiffness: 260, mass: 0.8 }}
            onClick={(e) => e.stopPropagation()} style={{ position: 'absolute', bottom: '12px', left: '8px', right: '8px', top: 'auto', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', zIndex: 45, overflow: 'hidden', maxHeight: 'calc(100% - 24px)', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
            {/*
                venuesToMapPins puts photo_url on every pin, and this card only
                ever read that field to pass it somewhere else. */}
            {activeVenue.photo_url && (
              <img
                src={resolveVenuePhoto(activeVenue.photo_url)}
                alt={activeVenue.name || ''}
                style={{ width: '100%', height: '104px', objectFit: 'cover', display: 'block' }}
                /* Fall back to the shared placeholder rather than vanishing. */
                onError={(e) => { e.target.onerror = null; e.target.src = VENUE_PHOTO_PLACEHOLDER; }}
              />
            )}
            <div style={{ padding: '8px 10px 10px', position: 'relative' }}>
              <button aria-label="Close" className="hit44" onClick={() => setActiveVenue(null)} style={{ position: 'absolute', top: '6px', right: '8px', width: '24px', height: '24px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}>{Icons.x('var(--text-secondary)', 12)}</button>
              <m.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08, type: 'spring', damping: 20, stiffness: 300 }} style={{ marginBottom: '4px', paddingRight: '32px' }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', margin: 0, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeVenue.name}</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '1px' }}>
                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{(() => {
                    const types = activeVenue.types || [];
                    if (types.length > 0) return types[0].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                    return activeVenue.type || 'Place';
                  })()}{activeVenue.price ? ` · ${activeVenue.price}` : ''}</span>
                  {/* Google returns no rating for plenty of places. Unguarded,
                      this printed the literal word "undefined" next to a star. */}
                  {activeVenue.stars != null && (
                    /* A star rating drawn with the party-popper glyph: every other rating
                       chip in the app pairs the number with starFilled, and a popper next
                       to "4.6" says nothing. */
                    <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                      {Icons.starFilled('#fbbf24', 12)}
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-primary)' }}>{activeVenue.stars}</span>
                    </div>
                  )}
                </div>
              </m.div>
              {activeVenue.addr && (
                <m.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.14, type: 'spring', damping: 18, stiffness: 280 }} style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  {Icons.mapPin(colors.textSecondary, 12)}
                  <span className="selectable">{activeVenue.addr}</span>
                </m.div>
              )}

              {/* AI Crowd Forecast Widget: CrowdForecastPanel, above, which
                  the venue sheet draws too. */}
              <CrowdForecastPanel
                venue={activeVenue}
                HOUR_ORDERING_MIN_GAP={HOUR_ORDERING_MIN_GAP}
                crowdColorFor={crowdColorFor}
                crowdInkFor={crowdInkFor}
                colors={colors}
                crowdData={crowdData}
                crowdFetchFailed={crowdFetchFailed}
                crowdLoading={crowdLoading}
                partySize={partySize}
                setPartySize={setPartySize}
                setPaywallTrigger={setPaywallTrigger}
                venueOwnerView={venueOwnerView}
                allVenues={allVenues}
                crowdAlternatives={crowdAlternatives}
                openVenueDetail={openVenueDetail}
                setActiveVenue={setActiveVenue}
                setCrowdAlternatives={setCrowdAlternatives}
                setCrowdData={setCrowdData}
                setVenueDetailHistory={setVenueDetailHistory}
                skipCrowdFetchRef={skipCrowdFetchRef}
                venueDetailHistory={venueDetailHistory}
              />

              {/* Tables, for a venue whose Flux sensor watches them. */}
              {tableSummary && (
                <m.div
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 1.0, duration: 0.4, ease: 'easeOut' }}
                  style={{ backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-default)', borderRadius: 'var(--r-md)', padding: '14px 16px', boxShadow: 'var(--card-shadow)', marginBottom: '8px' }}
                >
                  <TableAvailability summary={tableSummary} party={tableLineParty} />
                </m.div>
              )}

              {/* The venue sensor card. Only renders when a Pi sensor exists for this venue */}
              {sensorData && !sensorData.sensor_data && sensorData.recent_checkins > 0 && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px' }}>
                  {/* routes/sensors.js counts every row in venue_checkins for the hour
                      with no checkin_source filter, and the app's own Check in button
                      writes 'manual'. */}
                  {sensorData.recent_checkins} check-in{sensorData.recent_checkins === 1 ? '' : 's'} here in the last hour
                </p>
              )}
              {sensorData?.sensor_data && (() => {
                const sd = sensorData.sensor_data;
                const noiseDb = Number(sd.noise_db);
                const noiseLabel = !Number.isFinite(noiseDb) ? null
                  // `color` paints the 6px dot, `ink` paints the word.
                  : noiseDb < 50 ? { text: 'Quiet', color: colors.steel, ink: colors.steel }
                  : noiseDb < 70 ? { text: 'Moderate', color: colors.amber, ink: colors.amberText }
                  : noiseDb < 85 ? { text: 'Lively', color: colors.food, ink: colors.foodText }
                  : { text: 'Loud', color: colors.red, ink: colors.redText };
                const ageMin = sd.recorded_at
                  ? Math.max(0, Math.round((Date.now() - new Date(sd.recorded_at).getTime()) / 60000))
                  : null;
                const ageStr = ageMin == null ? '' : ageMin === 0 ? 'just now' : ageMin === 1 ? '1 min ago' : `${ageMin} min ago`;
                // Backend returns one row per hour (date_trunc); match buckets by
                // hour-truncated timestamp.
                const hourMs = (ts) => { const d = new Date(ts); d.setMinutes(0, 0, 0); return d.getTime(); };
                const now = new Date();
                const slotMs = 60 * 60 * 1000;
                const currentHour = hourMs(now);
                const slots = Array.from({ length: 12 }, (_, idx) => {
                  const slotTs = currentHour - (11 - idx) * slotMs;
                  const reading = sensorHistory.find(r => hourMs(r.recorded_at) === slotTs) || null;
                  return { hour: new Date(slotTs).getHours(), reading };
                });
                // Newer sensors combine the doorway in/out count with the thermal count
                // on the device and send `occupancy`, people inside the room.
                const people = (r) => (typeof r?.occupancy === 'number' ? r.occupancy : r?.thermal_headcount);
                const hasOccupancy = typeof sd.occupancy === 'number';
                const band = hasOccupancy && typeof sd.occupancy_low === 'number'
                  && typeof sd.occupancy_high === 'number' && sd.occupancy_low !== sd.occupancy_high
                  ? `${sd.occupancy_low} to ${sd.occupancy_high} inside` : null;
                const maxHeads = Math.max(1, ...slots.map(s => people(s.reading) || 0));
                return (
                  <m.div
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 1.05, duration: 0.4, ease: 'easeOut' }}
                    style={{
                      backgroundColor: 'var(--bg-card-solid)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--r-md)',
                      padding: '14px 16px',
                      boxShadow: 'var(--card-shadow)',
                      marginBottom: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      {/* Whose count it is, and its age beside it. */}
                      <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)' }}>Venue sensor</span>
                      {ageStr && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{ageStr}</span>}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', marginBottom: '6px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: 'var(--text-primary)', letterSpacing: '-0.5px', lineHeight: 1 }}>~{hasOccupancy ? sd.occupancy : sd.thermal_headcount}</span>
                      {/* "in view", not "right now", for the thermal count: it is one
                          doorway camera's field of view, uncalibrated against the room. */}
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{hasOccupancy ? 'people inside' : 'people in view'}</span>
                      {band && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{band}</span>}
                    </div>

                    {/* The band, and only the band. */}
                    {noiseLabel && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px' }}>
                        <div style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: noiseLabel.color }} />
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: noiseLabel.ink }}>{noiseLabel.text}</span>
                      </div>
                    )}

                    <div>
                      <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 4px' }}>Last 12 hours</p>
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '36px' }}>
                        {slots.map((s, i) => {
                          const val = people(s.reading);
                          if (val == null) {
                            return <div key={i} style={{ flex: 1, height: '4px', background: 'repeating-linear-gradient(45deg, var(--border-subtle), var(--border-subtle) 2px, transparent 2px, transparent 4px)', borderRadius: '2px', opacity: 0.5 }} />;
                          }
                          const h = Math.max(2, Math.round((val / maxHeads) * 32));
                          return <div key={i} style={{ flex: 1, height: `${h}px`, borderRadius: '2px', backgroundColor: colors.navy, opacity: 0.85 }} />;
                        })}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '4px' }}>
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{slots[0].hour === 0 ? '12 AM' : slots[0].hour < 12 ? `${slots[0].hour} AM` : slots[0].hour === 12 ? '12 PM' : `${slots[0].hour - 12} PM`}</span>
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>now</span>
                      </div>
                    </div>

                    {sensorData.recent_checkins > 0 && (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '10px 0 0' }}>
                        {sensorData.recent_checkins} check-in{sensorData.recent_checkins === 1 ? '' : 's'} in the last hour
                      </p>
                    )}
                  </m.div>
                );
              })()}

              {!venueOwnerView && (
              <m.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.1, type: 'spring', damping: 20, stiffness: 280 }} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {pickingVenueForCreate ? (
                  <button onClick={(e) => {
                    confirmClick(e);
                    const venueData = { ...activeVenue, addr: activeVenue.addr || activeVenue.formatted_address, lat: activeVenue.location?.latitude, lng: activeVenue.location?.longitude };
                    if (pickingVenueForDm) {
                      const v = { name: venueData.name, addr: venueData.addr, place_id: venueData.place_id, rating: venueData.stars || venueData.rating, photo_url: venueData.photo_url };
                      pinDmVenueNow(selectedDmId, v);
                      setActiveVenue(null);
                      setPickingVenueForCreate(false);
                      setPickingVenueForDm(false);
                      setCurrentTab('chat');
                      setCurrentScreen('dmDetail');
                    } else if (pickingVenueForFlockId) {
                      updateFlockVenue(pickingVenueForFlockId, venueData);
                      setActiveVenue(null);
                      setPickingVenueForCreate(false);
                      setSelectedFlockId(pickingVenueForFlockId);
                      setPickingVenueForFlockId(null);
                      setCurrentTab('chat');
                      setCurrentScreen('chatDetail');
                    } else {
                      setSelectedVenueForCreate(venueData);
                      setActiveVenue(null);
                      setPickingVenueForCreate(false);
                      setCurrentScreen('create');
                    }
                  }} className="hit44 glass-btn glass-primary" style={{ width: '100%', padding: '9px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: colors.steel, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>{Icons.check('currentColor', 14)} Select Venue</button>
                ) : venueDetailReturnTo ? (
                  /*
                     Weight follows consequence, so it now wears exactly the
                     "Details" treatment two rows down (10px padding, 10px
                     radius, --t-meta, 1.5px hairline, 14px glyph). Nothing here
                     invents a size. .hit44 still lays a 44x44 target over it, so
                     the smaller paint costs no reachability, which is the whole
                     reason that class exists. */
                  <button onClick={() => {
                    setVenueDetailHistory([]);
                    const ret = venueDetailReturnTo;
                    setVenueDetailReturnTo(null);
                    setActiveVenue(null);
                    setCurrentTab(ret.tab);
                    setCurrentScreen(ret.screen);
                    if (ret.flockId) setSelectedFlockId(ret.flockId);
                    if (ret.dmId) setSelectedDmId(ret.dmId);
                  }} className="hit44 glass-btn glass-secondary" style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>{Icons.arrowLeft('var(--text-secondary)', 14)} Back to chat</button>
                ) : (
                  <button className="hit44 glass-btn glass-navy" onClick={(e) => { confirmClick(e); setSelectedVenueForCreate({ ...activeVenue, addr: activeVenue.addr || activeVenue.formatted_address, lat: activeVenue.location?.latitude, lng: activeVenue.location?.longitude }); setActiveVenue(null); setCurrentScreen('create'); }} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', textAlign: 'center' }}>Start Flock Here</button>
                )}
                {activeVenue.place_id && (() => {
                  const lastCheckin = lastCheckinAt(activeVenue.place_id);
                  const checkedIn = !!lastCheckin && (Date.now() - lastCheckin < 2 * 60 * 60 * 1000);
                  const label = checkinJustSaved || checkedIn ? <>{Icons.check('currentColor', 14)} Checked in</> : 'Check in';
                  const disabled = checkedIn || checkinSaving;
                  const isTopAction = !pickingVenueForCreate && !!venueDetailReturnTo && !disabled;
                  return (
                    <button className={isTopAction ? 'hit44 glass-btn glass-navy' : 'hit44'}
                      onClick={() => handleCheckIn(activeVenue.place_id)}
                      disabled={disabled}
                      style={{
                        width: '100%',
                        padding: '10px',
                        borderRadius: 'var(--r-sm)',
                        border: isTopAction ? 'none' : '1.5px solid var(--border-default)',
                        backgroundColor: isTopAction ? colors.navyBg : disabled ? 'var(--bg-tertiary)' : 'var(--bg-card-solid)',
                        color: isTopAction ? 'white' : disabled ? 'var(--text-tertiary)' : colors.navy,
                        cursor: disabled ? 'default' : 'pointer',
                        fontWeight: '600',
                        fontSize: 'var(--t-meta)',
                        opacity: checkinSaving ? 0.6 : 1,
                        transition: 'opacity 0.3s ease, background-color 0.2s ease',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                      }}
                    >
                      {checkinSaving ? 'Checking in...' : label}
                    </button>
                  );
                })()}
                <div style={{ display: 'flex', gap: '8px' }}>
                  {activeVenue.place_id && (
                    <button className="hit44 glass-btn glass-secondary" onClick={() => { openVenueDetail(activeVenue.place_id, { name: activeVenue.name, formatted_address: activeVenue.addr, place_id: activeVenue.place_id, rating: activeVenue.stars, photo_url: activeVenue.photo_url, photo_attribution: activeVenue.photo_attribution || null, lat: activeVenue.location?.latitude, lng: activeVenue.location?.longitude }); }} style={{ flex: 1, padding: '10px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)' }}>{Icons.eye('var(--text-secondary)', 14)} Details</button>
                  )}
                  {/* No "Add to Calendar" here. */}
                </div>
              </m.div>
              )}
              {/* The name, type, rating, address and photo on this card are
                  Google Maps data on a map that is not Google's, so the card
                  ends on Google's attribution (components/ui/GoogleCredit.js).
                  Its 104px photo goes uncredited as a thumbnail: Details opens
                  the venue sheet, which credits it in full. */}
              {activeVenue.place_id && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                  <GoogleMapsMark />
                </div>
              )}
            </div>
          </m.div>
    );
}
