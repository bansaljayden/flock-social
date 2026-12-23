// A plan's page: roster, RSVPs, venue, votes, time, check-in and the recap.
import React from 'react';
import { AnotherTime, FLOCK_DAY_CHOICES, FLOCK_HOUR_CHOICES } from '../components/ui/FormBits';
import { hourChoicesWith, timeChoiceOf, timeOfChoice } from '../lib/planTime';
import { submitVenueFeedback, userMessage } from '../services/api';
import { lsGet } from '../lib/storage';
import { isNightOver, reportWindowWords } from '../lib/planNight';
import { planDayOf } from '../lib/usualNight';
import { askedCount } from '../lib/planAsked';
import { BirdieStill, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { RosterSkeleton } from '../components/ui/Skeleton';
import { openMapsChooser } from '../components/ui/MapsChooser';
import StaticVenueMap, { paletteIsDark } from '../components/map/StaticVenueMap';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import useSheetDrag from '../hooks/useSheetDrag';
import { hapticTap } from '../services/haptics';
import { localeDate, localeDateTime } from '../lib/localeFormat';
// Tables at the plan's venue, for venues whose Flux sensor watches them
// (lib/tableSummaries.js reads, TableAvailability writes the words).
import { tablePartyFor, useTableSummary } from '../lib/tableSummaries';
import TableAvailability from '../components/venue/TableAvailability';
// A venue's deal on its vote row, as this member's venue page leads with it
// (the server sends it per member on each vote row).
import VenueDealLine from '../components/venue/VenueDealLine';
// Google's attribution, for the venue card and the venue votes, which show
// Places data off a Google map (components/ui/GoogleCredit.js).
import { GoogleMapsMark } from '../components/ui/GoogleCredit';
import { initialOf } from '../lib/initialOf';
import { withMyVoteOn, withPlansPlace, outvotedPlace } from '../lib/venuePick';

// The "How was it?" card's empty draft, as App.js starts it.
const NO_FEEDBACK = { crowdLevel: null, priceWorth: null, rating: null };

// The time editor's day chips are relative words (Tonight, Tomorrow, This Weekend, Next
// Week).
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isDateKey = (day) => DATE_KEY_RE.test(String(day || ''));
const dateKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sameLocalDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
// The plan's own time is a choice too, written the way the chips are ('6:30 PM', '6 PM'), so
// changing only its day never moves the hour (lib/planTime.js).
const resolveEditTime = (resolveEventTime, day, hour, now = new Date()) => {
  const m = DATE_KEY_RE.exec(String(day || ''));
  if (!m) return resolveEventTime(day, hour, now);
  const { h, min } = timeOfChoice(hour);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, min, 0, 0);
};
const dayChipLabel = (day) => {
  const m = DATE_KEY_RE.exec(String(day || ''));
  if (!m) return day;
  return localeDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), 'en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
// Tonight at an hour that has gone by is tomorrow, and the chip says so.
const dayAfterHourPick = (resolveEventTime, day, hour, now = new Date()) => (
  day === 'Tonight' && !sameLocalDay(resolveEditTime(resolveEventTime, day, hour, now), now) ? 'Tomorrow' : day
);
// The same, remembering a day it moved (`moved`): that one comes back to Tonight when the hour
// picked next is still ahead, where a Tomorrow the person tapped stays.
const editDayAfterHour = (resolveEventTime, { day, moved }, hour, now = new Date()) => {
  const from = moved && day === 'Tomorrow' ? 'Tonight' : day;
  const next = dayAfterHourPick(resolveEventTime, from, hour, now);
  return { day: next, moved: from === 'Tonight' && next === 'Tomorrow' };
};
// The chip whose own day is the plan's, else the day itself. A word's own day is read at the
// start of today, because Tonight at an hour that has gone by lands on tomorrow as well.
const dayChipFor = (resolveEventTime, dayChoices, when, hourLabel, now = new Date()) => {
  const dawn = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const hit = dayChoices.find((d) => sameLocalDay(resolveEventTime(d, '11 PM', dawn), when)
    && sameLocalDay(resolveEditTime(resolveEventTime, d, hourLabel, now), when));
  return hit || dateKeyOf(when);
};

export default function FlockDetail({
  // Module-level helpers, constants and components that live in App.js and are shared
  // with screens other than this one, so they stay declared there and arrive here.
  DialogBehavior,
  onVenuePhotoError,
  resolveEventTime,
  voteTotal,
  // Everything else is declared in FlockAppInner and stays declared there.
  MissingFlockPanel,
  authUser,
  checkinSaving,
  colors,
  confirmClick,
  confirmFlockPlan,
  confirmingPlan,
  crowdPredictions,
  feedbackState,
  feedbackSubmitting,
  getSelectedFlock,
  handleCheckIn,
  handleRerunFlock,
  loadPopularVenues,
  markFlockCompleted,
  rosterError,
  retryRoster,
  openAttendanceSheet,
  openUserProfile,
  openVenueDetail,
  recapSharing,
  rememberFeedbackDone,
  rerunningFlockId,
  saveFlockEventTime,
  savingEventTime,
  selectedFlockId,
  setConfirmingPlan,
  setCopiedInviteUrl,
  setCurrentScreen,
  setCurrentTab,
  setFeedbackState,
  setFeedbackSubmitting,
  setFlockInviteSearch,
  setFlockInviteSelected,
  setModerationTarget,
  setPickingVenueForCreate,
  setPickingVenueForFlockId,
  setSavingEventTime,
  setShowFlockInviteModal,
  setShowTimeEditor,
  setShowVotePanel,
  setSlideStage,
  setTimeEditDay,
  setTimeEditHour,
  shareNightRecap,
  showTimeEditor,
  showToast,
  slideFillRef,
  slidePctRef,
  slideRef,
  slideStage,
  slideThumbRef,
  slidingRef,
  styles,
  submittedFeedback,
  timeEditDay,
  timeEditHour,
  updateFlockVotes,
}) {
    // Called before the missing-plan return below, because a hook has to run on every
    // render or on none.
    const leaveToPlans = () => setCurrentScreen('main');
    const edgeBack = useEdgeSwipeBack(leaveToPlans);
    // The grabber on the time editor pulls the sheet down to close it
    // (hooks/useSheetDrag.js), with the close its backdrop and Escape use.
    const timeSheetDrag = useSheetDrag(() => setShowTimeEditor(false));
    const timeDayMovedRef = React.useRef(false);
    const flock = getSelectedFlock();
    // The table line at the plan's venue, for everyone going.
    const tableParty = tablePartyFor(flock);
    // A null id asks nothing and the hook returns null, so no cached answer from the
    // venue sheet shows through either.
    const tablesOver = !!flock && (flock.status === 'completed' || flock.status === 'cancelled' || isNightOver(flock));
    const tableSummary = useTableSummary(tablesOver ? null : (flock?.venueId || null), tableParty);
    if (!flock) return <MissingFlockPanel />;
    const acceptedMembers = (flock.members || []).filter(m => typeof m === 'object' ? (m.status === 'accepted' || !m.status) : true);
    // Guests are merged for DISPLAY only.
    const goingGuests = (flock.guests || []).filter(g => g.status === 'accepted');
    const goingCount = acceptedMembers.length + goingGuests.length;
    const roster = [...acceptedMembers, ...goingGuests];
    // Everyone else asked, by name and answer: the faces the "of 5" counts.
    const notGoing = Array.isArray(flock.notGoing)
      ? flock.notGoing
      : (flock.members || []).filter(m => m && typeof m === 'object' && m.status && m.status !== 'accepted');
    // Link guests who said no are in the "of 5" too.
    const outGuests = (flock.guests || []).filter(g => g && typeof g === 'object' && g.status && g.status !== 'accepted');
    // A cancelled plan (reachable by API) rendered as "Planning" with the time
    // editor and "Lock it in" still offered.
    const isCompleted = flock.status === 'completed' || flock.status === 'cancelled';
    const isConfirmed = flock.status === 'confirmed' || flock.status === 'locked';
    // A night that actually happened. isCompleted above means "ended", which
    // is right for the controls it hides, but a cancelled plan ended without a
    // night: POST /:id/attendance answers 400 for anything but 'completed', and
    // a report on a cancelled plan is refused by POST /api/feedback. The sweep
    // cancels every plan nobody locked in, so this is the common ending, and
    // gating the two asks below on isCompleted gave the host a "Who showed up?"
    const isDone = flock.status === 'completed';
    // A locked-in plan an hour past its time, which the host has not slid to done.
    const nightOver = isNightOver(flock);
    const ownFeedback = (draft) => (draft.flockId == null || draft.flockId === flock.id ? draft : NO_FEEDBACK);
    const feedback = ownFeedback(feedbackState);
    const clearFeedback = () => setFeedbackState(prev => (ownFeedback(prev) === prev ? NO_FEEDBACK : prev));
    const editFeedback = (edit) => setFeedbackState(prev => {
      const own = ownFeedback(prev);
      return { ...own, ...edit(own), flockId: flock.id };
    });
    // A completed flock whose roster still carries an unmarked member.
    const attendanceOwed = isDone && acceptedMembers.some(m => typeof m === 'object' && (m.attendance || 'unmarked') === 'unmarked');
    const hasVenue = flock.venue && flock.venue !== 'TBD';
    // The chat's poll lists the same rows.
    const voteRows = withPlansPlace(flock.votes, flock.venue, flock.venueId);
    const lockNames = outvotedPlace(voteRows, flock.venue, flock.venueId, voteTotal);
    // PUT /api/flocks/:id is creator-only, so only the creator gets the control.
    const isCreator = String(flock.creatorId) === String(authUser?.id);
    // Exactly one person is in, that person is you, and nobody else was asked.
    const soloMember = acceptedMembers.length === 1 && goingGuests.length === 0 ? acceptedMembers[0] : null;
    const justYou = soloMember != null &&
      (typeof soloMember !== 'object' || String(soloMember.id) === String(authUser?.id)) &&
      askedCount(flock) <= 1;
    // Coordinates stay as the fallback for a venue with no id.
    const openPlanDirections = () => openMapsChooser({
      place: { name: flock.venue, address: flock.venueAddress, lat: flock.venueLat, lng: flock.venueLng },
      googleUrl: flock.venueId
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(flock.venue || 'venue')}&query_place_id=${flock.venueId}`
        : `https://maps.google.com/?q=${flock.venueLat},${flock.venueLng}`,
    });
    // The venue map follows the app theme. colors is the theme-aware palette
    // App.js hands every screen, so it already says which theme is on screen.
    const venueMapDark = paletteIsDark(colors);
    // The venue's own sheet, from the photo beside the name and from Details
    // alike. The seed carries no photo: the plan keeps no credit for its
    // stored one, so the sheet shows its map until Place Details answers with
    // Google's current photos, credited (components/ui/GoogleCredit.js).
    const openPlanVenue = () => openVenueDetail(flock.venueId, { name: flock.venue, formatted_address: flock.venueAddress, place_id: flock.venueId, rating: flock.venueRating, lat: flock.venueLat, lng: flock.venueLng, ...planDayOf(flock.eventTime) });
    // A Google photo is drawn only where a tap reaches that sheet, which takes the place
    // id; with none the card has its map and no photo.
    const showVenuePhoto = !!(flock.venuePhoto && flock.venueId);
    // Each fact once: host and status in the header, the time in the header's pill, and how many of
    // the people asked are going on the Going row.
    const whenText = flock.eventTime
      ? localeDateTime(new Date(flock.eventTime), 'en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : (flock.time && flock.time !== 'TBD' ? flock.time : null);
    // PUT /api/flocks/:id is creator-only, and an ended plan has no time left
    // to move, so only the host of a live plan gets the editor.
    const canEditTime = isCreator && !isCompleted;
    // Offered beside the hour chips for as long as the editor is open, so the
    // plan's own time can be picked again after trying another.
    const ownTimeChoice = flock.eventTime && !isNaN(new Date(flock.eventTime).getTime()) ? timeChoiceOf(new Date(flock.eventTime)) : null;
    const openTimeEditor = () => {
      const when = flock.eventTime ? new Date(flock.eventTime) : null;
      if (when && !isNaN(when.getTime())) {
        // The plan's own time, on a chip or not: see timeOfChoice above.
        const hourLabel = timeChoiceOf(when);
        setTimeEditHour(hourLabel);
        // The plan's own day, not 'Tonight': see dayChipFor above.
        setTimeEditDay(dayChipFor(resolveEventTime, FLOCK_DAY_CHOICES, when, hourLabel));
      } else {
        setTimeEditHour('9 PM');
        setTimeEditDay('Tonight');
      }
      timeDayMovedRef.current = false;
      setShowTimeEditor(flock.id);
    };
    const pickTimeEditHour = (t) => {
      setTimeEditHour(t);
      const next = editDayAfterHour(resolveEventTime, { day: timeEditDay, moved: timeDayMovedRef.current }, t);
      timeDayMovedRef.current = next.moved;
      setTimeEditDay(next.day);
    };
    const pickTimeEditDay = (d) => {
      timeDayMovedRef.current = false;
      setTimeEditDay(d);
    };
    // Everyone asked, whatever they answered: members of every status and every guest,
    // less the people this reader blocked.
    const asked = askedCount(flock);

    return (
      <div key="flock-detail-screen-container" ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>

        {/* ── Header ── */}
        <div style={{ background: colors.navyBg, padding: '16px', paddingTop: '20px', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
            <button className="hit44 plan-head-control" aria-label="Back to your plans" onClick={leaveToPlans} style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'rgba(255,255,255,0.16)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 16)}</button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', color: 'white', margin: 0, fontSize: 'var(--t-title)', fontWeight: '600', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{flock.name}</h1>
              {/* The host, once. The head count that rode on this line is the
                  Going row's, beside the faces it counts. */}
              <div style={{ color: 'rgba(255,255,255,0.75)', fontSize: 'var(--t-label)', marginTop: '3px' }}>
                Hosted by {flock.host}
              </div>
            </div>
          </div>

          {/* Status badge */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {/* Locked in wears the second accent: a blush badge under navy
                words (index.css --accent-blush), 9.63:1, on this header,
                which is navy in both themes. Planning stays amber, and Done
                and Cancelled steel. */}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '5px 12px', background: isCompleted ? 'rgba(74,123,167,0.25)' : isConfirmed ? 'var(--accent-blush)' : 'rgba(245,158,11,0.25)', borderRadius: 'var(--r-pill)', fontSize: 'var(--t-meta)', fontWeight: '500', color: isCompleted ? '#a9c7e4' : isConfirmed ? 'var(--on-accent-blush)' : '#fcd34d' }}>
              {isCompleted ? (flock.status === 'cancelled' ? 'Cancelled' : 'Done') : isConfirmed ? 'Locked in' : 'Planning'}
            </span>
            {/* WHEN, once, and for the host the way to change it. This pill
                is the only place in the app where a plan's time can be set
                after it was created; it took over from the Details "When"
                row, which printed the same time a second time with its own
                Change button. Everyone else reads it, and a live plan with
                no time says so rather than drawing nothing, in the words the
                chat header and the Messages list use. */}
            {canEditTime ? (
              <button type="button" className="hit44 plan-head-control" onClick={openTimeEditor} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 12px', background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 'var(--r-pill)', fontFamily: 'inherit', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', cursor: 'pointer' }}>
                {Icons.calendar('white', 12)}
                {whenText ? <><span className="sr-only">Change the time, </span>{whenText}</> : 'Set a time'}
                {Icons.edit('rgba(255,255,255,0.8)', 12)}
              </button>
            ) : (whenText || !isCompleted) && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 12px', background: 'rgba(255,255,255,0.15)', borderRadius: 'var(--r-pill)', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white' }}>
                {Icons.calendar('white', 12)} {whenText || 'Time still open'}
              </span>
            )}
          </div>
        </div>

        {/* Slide to complete bar — confirmed flocks, creator only.
        */}
        {/* for four days, and sliding it filed a night that never happened as Happened. */}
        {isConfirmed && isCreator && (!flock.eventTime || new Date(flock.eventTime) <= new Date()) && (
          <div style={{ padding: '10px 16px', flexShrink: 0, borderBottom: '1px solid var(--border-subtle)' }}>
            <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Night done? Slide to complete</p>
            <div
              ref={slideRef}
              // Its thumb sits 16px from the screen's edge, inside the band
              // the back swipe listens on. This drag keeps its own touches.
              data-edge-swipe="off"
              style={{ position: 'relative', height: '44px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', overflow: 'hidden', touchAction: 'none', userSelect: 'none' }}
              onTouchStart={(e) => {
                const rect = slideRef.current.getBoundingClientRect();
                const x = e.touches[0].clientX - rect.left;
                if (x < 56) { slidingRef.current = true; }
              }}
              onTouchMove={(e) => {
                if (!slidingRef.current) return;
                const rect = slideRef.current.getBoundingClientRect();
                const x = e.touches[0].clientX - rect.left;
                const pct = Math.max(0, Math.min(100, ((x - 22) / (rect.width - 44)) * 100));
                // Touch only: a mouse has no motor.
                if (pct > 85 && !(slidePctRef.current > 85)) hapticTap();
                slidePctRef.current = pct;
                if (slideFillRef.current) slideFillRef.current.style.width = `${Math.max(44, (pct / 100) * rect.width)}px`;
                if (slideThumbRef.current) slideThumbRef.current.style.left = `${Math.max(3, (pct / 100) * (rect.width - 44))}px`;
                const stage = pct > 85 ? 'armed' : pct > 30 ? 'past30' : 'idle';
                setSlideStage(prev => (prev === stage ? prev : stage));
              }}
              onTouchEnd={() => {
                slidingRef.current = false;
                if (slidePctRef.current > 85) {
                  // markFlockCompleted owns the toast now: announcing success
                  // here fired even when the server refused the change.
                  markFlockCompleted(flock.id);
                }
                slidePctRef.current = 0;
                if (slideFillRef.current) slideFillRef.current.style.width = '';
                if (slideThumbRef.current) slideThumbRef.current.style.left = '';
                setSlideStage('idle');
              }}
              onMouseDown={(e) => {
                const rect = slideRef.current.getBoundingClientRect();
                const x = e.clientX - rect.left;
                if (x < 56) { slidingRef.current = true; }
              }}
              onMouseMove={(e) => {
                if (!slidingRef.current) return;
                const rect = slideRef.current.getBoundingClientRect();
                const x = e.clientX - rect.left;
                const pct = Math.max(0, Math.min(100, ((x - 22) / (rect.width - 44)) * 100));
                slidePctRef.current = pct;
                if (slideFillRef.current) slideFillRef.current.style.width = `${Math.max(44, (pct / 100) * rect.width)}px`;
                if (slideThumbRef.current) slideThumbRef.current.style.left = `${Math.max(3, (pct / 100) * (rect.width - 44))}px`;
                const stage = pct > 85 ? 'armed' : pct > 30 ? 'past30' : 'idle';
                setSlideStage(prev => (prev === stage ? prev : stage));
              }}
              onMouseUp={() => {
                if (!slidingRef.current) return;
                slidingRef.current = false;
                if (slidePctRef.current > 85) {
                  markFlockCompleted(flock.id);
                }
                slidePctRef.current = 0;
                if (slideFillRef.current) slideFillRef.current.style.width = '';
                if (slideThumbRef.current) slideThumbRef.current.style.left = '';
                setSlideStage('idle');
              }}
              onMouseLeave={() => { if (slidingRef.current) { slidingRef.current = false; slidePctRef.current = 0; if (slideFillRef.current) slideFillRef.current.style.width = ''; if (slideThumbRef.current) slideThumbRef.current.style.left = ''; setSlideStage('idle'); } }}
            >
              {/* Fill track: width written imperatively during the drag; the
                  empty-string resets on release hand back to this default. */}
              <div ref={slideFillRef} style={{ position: 'absolute', top: 0, left: 0, bottom: 0, width: '44px', borderRadius: 'var(--r-pill)', background: slideStage === 'armed' ? '#2d5a87' : colors.navyBg, transition: slidingRef.current ? 'none' : 'width 0.3s ease, background 0.2s ease' }} />
              {/* Thumb */}
              <div ref={slideThumbRef} style={{ position: 'absolute', top: '3px', left: '3px', width: '38px', height: '38px', borderRadius: 'var(--r-pill)', backgroundColor: 'white', boxShadow: '0 2px 8px rgba(0,0,0,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: slidingRef.current ? 'none' : 'left 0.3s ease' }}>
                <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navyBg, transition: 'transform 0.15s ease' }}>{slideStage === 'armed' ? Icons.check(colors.navyBg, 16) : Icons.chevronRight(colors.navyBg, 16)}</span>
              </div>
              {/* Label */}
              <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: slideStage !== 'idle' ? 'rgba(255,255,255,0.9)' : 'var(--text-secondary)', transition: 'color 0.2s ease', letterSpacing: '0.3px' }}>{slideStage === 'armed' ? 'Release to complete!' : 'Slide to mark done'}</span>
              </div>
            </div>
          </div>
        )}

        {/* The done step, for a night that finished without one. */}
        {attendanceOwed && isCreator && (
          <div style={{ padding: '10px 16px', flexShrink: 0, borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <p style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: 0 }}>Who showed up?</p>
            <button className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); openAttendanceSheet(flock.id); }} style={{ padding: '9px 14px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', flexShrink: 0 }}>Mark it</button>
          </div>
        )}

        {/* ── Scrollable content ── */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '14px', paddingBottom: '14px' }}>

          {/* The block the venue is on heads it, full width, photo or not, and a tap on
              it opens the same maps chooser as Directions. */}
          {hasVenue ? (
            <div style={{ ...styles.card, padding: 0, overflow: 'hidden', marginBottom: '12px' }}>
              <StaticVenueMap className="plan-venue-map" lat={flock.venueLat} lng={flock.venueLng} name={flock.venue} size="strip" dark={venueMapDark} onOpen={openPlanDirections} />
              <div style={{ padding: '14px' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: '12px' }}>
                  {/* The photo is a thumbnail under Google's rule
                      (components/ui/GoogleCredit.js): a tap opens the venue's
                      sheet, which draws Google's current photos credited. It
                      is a button of its own for that, as Details is. Until the
                      picture arrives its box is the skeleton's ground at its
                      final size, so nothing beside or under it moves. */}
                  {showVenuePhoto && (
                    <button type="button" className="plan-venue-photo" aria-label={`Open ${flock.venue}`} onClick={openPlanVenue} style={{ display: 'block', flexShrink: 0, width: '72px', height: '72px', padding: 0, margin: 0, border: 'none', borderRadius: 'var(--r-md)', overflow: 'hidden', backgroundColor: 'var(--skeleton-bg)', cursor: 'pointer' }}>
                      <img src={flock.venuePhoto} alt="" width="72" height="72" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={onVenuePhotoError} />
                    </button>
                  )}
                  {/* The name has the column to itself and the rating sits under it. */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h3 style={{ color: colors.navy, margin: 0, fontSize: 'var(--t-title)', fontWeight: '700', overflowWrap: 'break-word' }}>{flock.venue}</h3>
                    {flock.venueRating && (
                      <div style={{ display: 'flex', marginTop: '6px' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '3px', padding: '3px 8px', background: 'var(--accent-amber-bg)', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--accent-amber-text)' }}>{Icons.starFilled('currentColor', 13)} {flock.venueRating}</span>
                      </div>
                    )}
                    {flock.venueAddress && (
                      <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', margin: '6px 0 0', display: 'flex', alignItems: 'flex-start', gap: '5px' }}>
                        {Icons.mapPin(colors.textSecondary, 13)} <span className="selectable" style={{ lineHeight: '1.3', minWidth: 0 }}>{flock.venueAddress}</span>
                      </p>
                    )}
                  </div>
                </div>
                {/* Tables, when the venue's Flux sensor watches them. Nothing
                    at all for the venues it does not, which is most. */}
                {tableSummary && (
                  <TableAvailability summary={tableSummary} party={tableParty} style={{ marginBottom: '12px' }} />
                )}
                <div style={{ display: 'flex', gap: '8px' }}>
                  {flock.venueId && (
                    <button className="hit44 glass-btn glass-secondary" onClick={openPlanVenue} style={{ flex: 1, padding: '10px', background: 'var(--icon-bg)', border: `1.5px solid ${colors.navyMid}`, borderRadius: 'var(--r-sm)', color: colors.navyMid, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                      {Icons.eye(colors.navyMid, 14)} Details
                    </button>
                  )}
                  {(flock.venueId || (flock.venueLat && flock.venueLng)) && (
                    /* openPlanDirections, above the return, says which link
                       each maps app gets and why. */
                    <button className="hit44 glass-btn glass-navy" onClick={openPlanDirections} style={{ flex: 1, padding: '10px', background: colors.navyBg, border: 'none', borderRadius: 'var(--r-sm)', color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                      {Icons.mapPin('white', 14)} Directions
                    </button>
                  )}
                </div>
                {/* Check In, on the plan itself, during the night itself. */}
                {flock.venueId && flock.status === 'confirmed' && (() => {
                  const et = flock.eventTime ? new Date(flock.eventTime).getTime() : NaN;
                  if (!Number.isFinite(et)) return null;
                  const now = Date.now();
                  if (now < et - 3 * 3600 * 1000 || now > et + 6 * 3600 * 1000) return null;
                  const ts = parseInt(lsGet('flock_checkin_' + flock.venueId) || '0', 10);
                  const checkedIn = ts > 0 && now - ts < 2 * 60 * 60 * 1000;
                  return (
                    <button className="hit44 glass-btn glass-secondary" disabled={checkedIn || checkinSaving} onClick={() => handleCheckIn(flock.venueId)} style={{ width: '100%', marginTop: '8px', padding: '10px', background: 'var(--icon-bg)', border: `1.5px solid ${colors.navyMid}`, borderRadius: 'var(--r-sm)', color: colors.navyMid, fontSize: 'var(--t-label)', fontWeight: '600', cursor: checkedIn ? 'default' : 'pointer', opacity: checkedIn ? 0.7 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                      {Icons.check(colors.navyMid, 14)} {checkedIn ? 'Checked in' : checkinSaving ? 'Checking in…' : 'Check in'}
                    </button>
                  );
                })()}
                {/* Once per screen: when the vote list below names Google places it ends
                    on the same credit, so this card leaves it to the list. */}
                {flock.venueId && !(flock.votes || []).some((v) => v.place_id) && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
                    <GoogleMapsMark />
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Genuine empty state: this flock has not picked anywhere yet, and that is
               the flock's own data, so the mascot earns its place. */
            <div style={{ ...styles.card, padding: '16px', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '14px' }}>
              <BirdieStill size={56} style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <p style={{ color: colors.navy, fontSize: 'var(--t-body)', margin: '0 0 3px', fontWeight: '600' }}>No venue yet</p>
                <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', margin: 0, lineHeight: 1.45 }}>Suggest places in the chat and vote on where to go.</p>
              </div>
            </div>
          )}

          {/* One venue action, one register: quiet row under the venue block. */}
          {!isCompleted && (
            <button className="hit44 glass-btn glass-secondary" onClick={() => {
              if (isCreator) {
                setPickingVenueForFlockId(flock.id); setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main');
              } else {
                setCurrentScreen('chatDetail'); setShowVotePanel(true); loadPopularVenues();
              }
            }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 14px', marginBottom: '12px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left' }}>
              {Icons.mapPin(colors.navyMid, 16)}
              <span style={{ flex: 1, minWidth: 0, color: colors.navy, fontWeight: '600', fontSize: 'var(--t-label)' }}>{isCreator ? (hasVenue ? 'Change the venue' : 'Pick a venue') : (isConfirmed ? 'Venue votes' : 'Vote on venues')}</span>
              {Icons.chevronRight('var(--text-tertiary)', 14)}
            </button>
          )}

          {/* A finished plan's strongest next action is the same plan again.
              The Past screen already offers this; the detail screen a person
              actually lands on from Messages did not, so a completed flock
              read as a dead end. Same handler and same shape the Past card
              sends. */}
          {(flock.status === 'completed' || flock.status === 'cancelled') && (
            <button
              className="hit44 glass-btn glass-navy"
              aria-label={`Do ${flock.name} again`}
              disabled={rerunningFlockId === flock.id}
              onClick={() => handleRerunFlock({ id: flock.id, event_time: flock.eventTime, name: flock.name })}
              style={{ width: '100%', padding: '12px', marginBottom: '12px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: rerunningFlockId === flock.id ? 'wait' : 'pointer', opacity: rerunningFlockId === flock.id ? 0.6 : 1 }}
            >{rerunningFlockId === flock.id ? 'Starting…' : 'Do it again'}</button>
          )}

          {flock.status === 'completed' && (
            <button
              className="hit44 glass-btn glass-secondary"
              disabled={recapSharing}
              onClick={() => shareNightRecap(flock)}
              style={{ width: '100%', padding: '12px', marginBottom: '12px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: recapSharing ? 'wait' : 'pointer', opacity: recapSharing ? 0.6 : 1 }}
            >{recapSharing ? 'Making the card…' : 'Share the night'}</button>
          )}

          {/* Post-hangout feedback prompt, only once the night happened. */}
          {(isDone || nightOver) && hasVenue && flock.venueId && !submittedFeedback.has(flock.id) && (
            <div style={{ ...styles.card, marginBottom: '12px', overflow: 'hidden' }}>
              <p style={{ color: colors.navy, fontSize: 'var(--t-body)', fontWeight: '600', margin: '0 0 10px' }}>How was {flock.venue}?</p>

              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', fontWeight: '500' }}>Was it busy?</p>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
                {/* Ladder words, not the legacy aliases. */}
                {[{ level: 1, label: 'Quiet', color: colors.steel, ink: colors.steel }, { level: 2, label: 'Steady', color: colors.amber, ink: colors.amberText }, { level: 3, label: 'Packed', color: colors.red, ink: colors.redText }].map(opt => (
                  <button key={opt.level} className="hit44 glass-btn glass-secondary" onClick={() => editFeedback(() => ({ crowdLevel: opt.level }))} style={{ flex: 1, padding: '12px 6px', borderRadius: 'var(--r-sm)', border: feedback.crowdLevel === opt.level ? `2px solid ${opt.color}` : '1.5px solid var(--border-default)', backgroundColor: feedback.crowdLevel === opt.level ? `${opt.color}15` : 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'center', transition: 'opacity 0.15s ease' }}>
                    <div style={{ width: '8px', height: '8px', borderRadius: '4px', backgroundColor: opt.color, margin: '0 auto 6px' }} />
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: feedback.crowdLevel === opt.level ? opt.ink : colors.navy }}>{opt.label}</span>
                  </button>
                ))}
              </div>

              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', fontWeight: '500' }}>Worth the price?</p>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
                {[{ val: true, label: 'Yes', color: colors.steel, ink: colors.steel }, { val: false, label: 'No', color: colors.red, ink: colors.redText }].map(opt => (
                  <button key={String(opt.val)} className="hit44 glass-btn glass-secondary" onClick={() => editFeedback(() => ({ priceWorth: opt.val }))} style={{ flex: 1, padding: '12px 6px', borderRadius: 'var(--r-sm)', border: feedback.priceWorth === opt.val ? `2px solid ${opt.color}` : '1.5px solid var(--border-default)', backgroundColor: feedback.priceWorth === opt.val ? `${opt.color}15` : 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'center', transition: 'opacity 0.15s ease' }}>
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: feedback.priceWorth === opt.val ? opt.ink : colors.navy }}>{opt.label}</span>
                  </button>
                ))}
              </div>

              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', fontWeight: '500' }}>Rate it (optional)</p>
              <div style={{ display: 'flex', gap: '4px', marginBottom: '16px' }}>
                {[1, 2, 3, 4, 5].map(star => (
                  <button aria-label={`Rate ${star} star${star === 1 ? '' : 's'}`} aria-pressed={feedback.rating === star} className="hit44" key={star} onClick={() => editFeedback(own => ({ rating: own.rating === star ? null : star }))} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px', transition: 'opacity 0.15s ease' }}>
                    {feedback.rating >= star ? Icons.starFilled(colors.amber, 22) : Icons.star('var(--text-tertiary)', 22)}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  disabled={!feedback.crowdLevel || feedbackSubmitting}
                  onClick={async () => {
                    setFeedbackSubmitting(true);
                    try {
                      const filed = await submitVenueFeedback({
                        flock_id: flock.id,
                        venue_place_id: flock.venueId,
                        venue_name: flock.venue,
                        crowd_level: feedback.crowdLevel,
                        price_worth: feedback.priceWorth,
                        rating: feedback.rating,
                        predicted_score: crowdPredictions[flock.venueId]?.score || null,
                      });
                      rememberFeedbackDone(flock.id);
                      clearFeedback();
                      // This screen thanked everybody the same way.
                      const shutAt = filed?.plan_window_closed ? reportWindowWords(filed.plan_report_closes_at) : null;
                      showToast(filed?.verified
                        ? 'Thanks. Real reports sharpen the forecast for everyone.'
                        : shutAt
                          ? `Thanks. Reports on this plan counted until ${shutAt}; this one is noted.`
                          : 'Thanks. Reports from a night here with your flock go into the forecast; this one is noted.');
                    } catch (err) {
                      // (No apostrophes in these comments: the icon-button scan in
                      // accessibilitySweep reads this open tag and takes a lone one for
                      // the start of a string.)
                      if (err?.code === 'PLAN_CANCELLED') {
                        rememberFeedbackDone(flock.id);
                        clearFeedback();
                        showToast(err.message);
                        return;
                      }
                      console.error('[Feedback] Submit error:', err);
                      showToast(userMessage(err, "That didn't send. Try again."), 'error');
                    } finally {
                      setFeedbackSubmitting(false);
                    }
                  }}
                  className="hit44 glass-btn glass-primary" style={{ flex: 1, padding: '11px', borderRadius: 'var(--r-sm)', border: 'none', background: feedback.crowdLevel ? colors.navyBg : 'var(--border-default)', color: feedback.crowdLevel ? 'white' : 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: feedback.crowdLevel ? 'pointer' : 'not-allowed', opacity: feedbackSubmitting ? 0.6 : 1 }}
                >
                  {feedbackSubmitting ? 'Submitting...' : 'Submit'}
                </button>
                <button className="hit44 glass-btn glass-secondary" onClick={() => { rememberFeedbackDone(flock.id); clearFeedback(); }} style={{ padding: '11px 18px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>
                  Skip
                </button>
              </div>
            </div>
          )}

          {/* The sheet ── Going, votes and the lock-in step share one ruled surface:
              full-bleed rules divide the sections and no row wears an
              icon-in-a-rounded-square chip. */}
          <div style={{ ...styles.card, padding: '2px 16px' }}>
          <div style={{ padding: '10px 0 12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
              {/* The head count, once, beside the faces it counts, and out of everyone
                  asked when some have not said yes (`asked` above). */}
              <h4 style={{ color: colors.navy, margin: 0, fontSize: 'var(--t-body)', fontWeight: '700' }}>
                Going ({asked > goingCount ? `${goingCount} of ${asked}` : goingCount})
              </h4>
              {/* Gated like the venue action and the time editor: an invite, by name or
                  by link, is refused on an ended plan, so the sheet this opens would have
                  nothing that works. */}
              {!isCompleted && (
              <button className="hit44 glass-btn glass-navy" onClick={() => { setCurrentScreen('chatDetail'); setTimeout(() => { setShowFlockInviteModal(true); setCopiedInviteUrl(''); setFlockInviteSelected([]); setFlockInviteSearch(''); }, 100); }} style={{ padding: '5px 12px', background: colors.navyBg, border: 'none', borderRadius: 'var(--r-pill)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}>
                {Icons.userPlus('white', 12)} Invite
              </button>
              )}
            </div>
            {/* The night-of window (services/reconfirmSweep.js opens it a few hours
                before a confirmed plan; App.js reads it into flock.reconfirm). */}
            {flock.reconfirm?.open && (
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '-6px 0 10px' }}>
                {Number(flock.reconfirm.count) || 0} of {Number(flock.reconfirm.total) || 0} still in tonight.
              </p>
            )}
            {/* The faces scroll sideways, so a sideways finger on this row belongs to the
                row. */}
            {roster.length > 0 ? (
              <div data-edge-swipe="off" style={{ display: 'flex', gap: '12px', overflowX: 'auto', paddingBottom: '4px' }}>
                {[...roster, ...notGoing, ...outGuests].map((member, i) => {
                  const mName = typeof member === 'string' ? member : (member.name || 'User');
                  const mImage = typeof member === 'object' ? member.image : null;
                  const initial = initialOf(mName);
                  const isGuest = typeof member === 'object' && member.isGuest === true;
                  const answer = typeof member !== 'object' ? null
                    : member.status === 'invited' ? 'Invited' : member.status === 'declined' ? "Can't go" : null;
                  const mId = typeof member === 'object' ? member.id : null;
                  // You cannot report yourself, so your own face stays plain.
                  const canOpen = !isGuest && mId != null && String(mId) !== String(authUser?.id);
                  // A guest gets the report sheet instead of the person card.
                  const guestReportId = isGuest ? (member.guestId ?? null) : null;
                  const canReport = guestReportId != null;
                  const tappable = canOpen || canReport;
                  const bgColors = [colors.navyBg, colors.navyMid, colors.steel, colors.amber, '#4a7ba7', '#ec4899'];
                  const boxStyle = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '5px', minWidth: '54px' };
                  const inner = (
                    <>
                      {mImage ? (
                        <img src={mImage} alt="" style={{ width: '44px', height: '44px', borderRadius: '50%', objectFit: 'cover', border: '2px solid var(--bg-card-solid)', boxShadow: '0 2px 6px rgba(0,0,0,0.1)' }} />
                      ) : (
                        <div style={{ width: '44px', height: '44px', borderRadius: '50%', background: bgColors[i % bgColors.length], display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', border: '2px solid var(--bg-card-solid)', boxShadow: '0 2px 6px rgba(0,0,0,0.1)' }}>{initial}</div>
                      )}
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', textAlign: 'center', maxWidth: '56px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: '500' }}>{mName.split(' ')[0]}</span>
                      {/* A word, never a tint: a face that has not answered
                          says nothing, rather than something a colour-blind
                          reader cannot tell from "has". One line per face:
                          Still in when the night-of answer is in, else Guest
                          for a guest, where the two stacked in caps and the
                          faces under them stood uneven. */}
                      {answer ? (
                        <span style={{ fontSize: 'var(--t-micro)', fontWeight: '600', color: 'var(--text-tertiary)' }}>{answer}</span>
                      ) : flock.reconfirm?.open && typeof member === 'object' && member.reconfirmed ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: 'var(--t-micro)', fontWeight: '600', color: 'var(--text-secondary)' }}>
                          {Icons.check('currentColor', 12)} Still in
                        </span>
                      ) : isGuest ? (
                        <span style={{ fontSize: 'var(--t-micro)', fontWeight: '600', color: 'var(--text-tertiary)' }}>Guest</span>
                      ) : null}
                    </>
                  );
                  const rowKey = typeof member === 'object' && member.id != null ? String(member.id) : i;
                  return tappable ? (
                    <button
                      key={rowKey}
                      className="hit44"
                      aria-label={canOpen ? `About ${mName}` : `Report guest ${mName}`}
                      onClick={canOpen
                        ? () => openUserProfile({ id: mId, name: mName, image: mImage })
                        // No userId: there is no Flock account behind a guest, so
                        // the sheet correctly renders Report without Block.
                        : () => setModerationTarget({ userName: mName, contentType: 'guest_rsvp', contentId: guestReportId })}
                      style={{ ...boxStyle, background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 }}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div key={rowKey} style={{ ...boxStyle, flexShrink: 0 }}>{inner}</div>
                  );
                })}
                {/* Roster empty-ish state: one accepted person and it is you. */}
                {justYou && (
                  <div style={{ display: 'flex', alignItems: 'center', alignSelf: 'center', gap: '10px', paddingLeft: '4px', minWidth: 0 }}>
                    <BirdieStill bird={WARM_BIRD} size={54} style={{ flexShrink: 0 }} />
                    <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', margin: 0, lineHeight: 1.45 }}>Just you so far. Friends you invite land here.</p>
                  </div>
                )}
              </div>
            ) : rosterError ? (
              <div style={{ textAlign: 'center', padding: '8px 0' }}>
                <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', margin: '0 0 6px' }}>Couldn't load who's going.</p>
                <button className="hit44" onClick={retryRoster} style={{ minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
              </div>
            ) : (
              /* The row that is coming, in its shape: faces over first names. */
              <RosterSkeleton label="Loading who is going" />
            )}
          </div>

          {/* Venue votes — the flock-detail venue action itself moved up under
              the venue card, and chat's action is the Open Chat button below. */}
          {voteRows.length > 0 && (
            <>
            <div style={{ height: '1px', background: 'var(--border-default)', margin: '0 -16px' }} />
            <div style={{ padding: '12px 0 6px' }}>
              <h4 style={{ color: colors.navy, margin: '0 0 4px', fontSize: 'var(--t-body)', fontWeight: '700' }}>Venue votes</h4>
              {voteRows.map((v, vi) => {
                const myVote = flock.votes.find(vt => vt.voters.includes('You'))?.venue || null;
                const isMyVote = myVote === v.venue;
                const count = voteTotal(v);
                // Same three lines as handleUnvote in ChatDetail.js, on purpose.
                  // A place locked in shows the tally the way a finished plan does.
                  const VoteRow = isCompleted || isConfirmed ? 'div' : 'button';
                  const voteRowProps = isCompleted || isConfirmed ? {} : {
                    className: 'hit44 glass-btn',
                    'aria-pressed': isMyVote,
                    onClick: () => {
                      const newVotes = isMyVote
                        ? flock.votes
                          .map(vt => ({ ...vt, voters: vt.voters.filter(x => x !== 'You') }))
                          .filter(vt => voteTotal(vt) > 0)
                        : withMyVoteOn(flock.votes, { name: v.venue, type: 'Venue', place_id: v.place_id || null });
                      updateFlockVotes(selectedFlockId, newVotes);
                    },
                  };
                  return (
                  <VoteRow key={v.venue} {...voteRowProps} style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', borderBottom: vi < voteRows.length - 1 ? '1px solid var(--border-subtle)' : 'none', padding: '10px 0', cursor: isCompleted ? 'default' : 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, display: 'flex', alignItems: 'center', gap: '5px' }}>{isMyVote && Icons.check(colors.steel, 12)}{v.venue}</span>
                      {v.type && !/^venue$/i.test(String(v.type).trim()) && <span style={{ display: 'block', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{v.type}</span>}
                      {/* The venue's deal, not once the plan is over: the
                          same rule as the table line (tablesOver above). */}
                      {!tablesOver && v.deal && <VenueDealLine deal={v.deal} iconColor={colors.steel} style={{ margin: '2px 0 0' }} />}
                      <span style={{ display: 'block', fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>{[v.voters.join(', '), (v.guestCount || 0) > 0 ? `${v.guestCount} guest${v.guestCount !== 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ')}</span>
                    </span>
                    {/* navyMidBg, not navyBg: in dark mode navyBg equals bg-tertiary, so
                        the voted pill would match the unvoted one exactly. */}
                    <span style={{ padding: '4px 12px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-meta)', fontWeight: '600', backgroundColor: isMyVote ? colors.navyMidBg : 'var(--bg-tertiary)', color: isMyVote ? 'white' : colors.navy, flexShrink: 0 }}>
                      {count}
                    </span>
                  </VoteRow>
                );
              })}
              {/* The rows name Google places, which is Google Maps data off a
                  Google map, so the list ends on Google's attribution
                  (components/ui/GoogleCredit.js), as the Explore list does. A
                  vote for a place with no place id did not come from Google. */}
              {flock.votes.some((v) => v.place_id) && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                  <GoogleMapsMark />
                </div>
              )}
            </div>
            </>
          )}

          {/* Lock it in: the control that moves a plan out of planning, for the host of a plan
              still being made. */}
          {isCreator && !isConfirmed && !isCompleted && (
            <>
            <div style={{ height: '1px', background: 'var(--border-default)', margin: '0 -16px' }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 0', minHeight: '44px', boxSizing: 'border-box' }}>
              {!hasVenue && (
                <p style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.45 }}>Pick a venue and you can lock the plan in.</p>
              )}
              {hasVenue && (
                <button className="hit44 glass-btn glass-primary" disabled={confirmingPlan} onClick={async (e) => {
                  confirmClick(e);
                  setConfirmingPlan(true);
                  try { await confirmFlockPlan(flock.id); } finally { setConfirmingPlan(false); }
                }} style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer', opacity: confirmingPlan ? 0.6 : 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {confirmingPlan ? 'Locking...' : (lockNames ? `Lock in ${lockNames}` : 'Lock it in')}
                </button>
              )}
            </div>
            </>
          )}
          </div>

        </div>

        {/* ── When editor ── */}
        {showTimeEditor === flock.id && (
          <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setShowTimeEditor(false); }} style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end', zIndex: 60 }}>
            <DialogBehavior onClose={() => setShowTimeEditor(false)} label="Change the time" />
            <div ref={timeSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px', paddingBottom: 'calc(20px + var(--safe-bottom))', width: '100%' }}>
              {/* The grabber and the heading are the handle, run out to the
                  edges of the sheet. The layout is what it was. */}
              <div className="sheet-grab" {...timeSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '20px 20px 0' }}>
              <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 16px' }} />
              <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 14px' }}>When are you going?</h3>
              </div>

              <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>Day</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '14px' }}>
                {[...FLOCK_DAY_CHOICES, ...(isDateKey(timeEditDay) ? [timeEditDay] : [])].map(d => (
                  <button className="hit44" key={d} onClick={() => pickTimeEditDay(d)} style={{ padding: '10px', borderRadius: 'var(--r-sm)', border: timeEditDay === d ? `2px solid ${colors.steel}` : '1.5px solid var(--border-default)', backgroundColor: timeEditDay === d ? 'rgba(45,90,135,0.12)' : 'var(--bg-card-solid)', color: 'var(--text-primary)', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>{dayChipLabel(d)}</button>
                ))}
              </div>

              <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>Time</label>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
                {hourChoicesWith(hourChoicesWith(FLOCK_HOUR_CHOICES, ownTimeChoice), timeEditHour).map(t => (
                  <button className="hit44" key={t} onClick={() => pickTimeEditHour(t)} style={{ padding: '6px 14px', borderRadius: 'var(--r-pill)', border: timeEditHour === t ? `2px solid ${colors.steel}` : '1.5px solid var(--border-default)', backgroundColor: timeEditHour === t ? 'rgba(45,90,135,0.12)' : 'var(--bg-card-solid)', color: 'var(--text-primary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>{t}</button>
                ))}
                <AnotherTime value={timeEditHour} onPick={pickTimeEditHour} style={{ padding: '6px 14px', borderRadius: 'var(--r-pill)' }} />
              </div>
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 16px', fontWeight: '500' }}>
                {localeDateTime(resolveEditTime(resolveEventTime, timeEditDay, timeEditHour), 'en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </p>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="hit44 glass-btn glass-secondary" onClick={() => setShowTimeEditor(false)} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Cancel</button>
                <button className="hit44 glass-btn glass-navy" disabled={savingEventTime} onClick={async () => {
                  // The server floors only to creation, on purpose, so the refusal lives
                  // here.
                  const chosen = resolveEditTime(resolveEventTime, timeEditDay, timeEditHour);
                  if (chosen.getTime() < Date.now()) {
                    showToast('That time has already passed. Pick a later one.', 'error');
                    return;
                  }
                  setSavingEventTime(true);
                  try {
                    await saveFlockEventTime(flock.id, chosen.toISOString());
                    setShowTimeEditor((open) => (open === flock.id ? false : open));
                    showToast('Time updated');
                  } catch (err) {
                    showToast(userMessage(err, "That time didn't save. Try again."), 'error');
                  } finally {
                    setSavingEventTime(false);
                  }
                }} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', opacity: savingEventTime ? 0.6 : 1 }}>
                  {savingEventTime ? 'Saving...' : 'Save time'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Bottom CTA ── A pill, not the full-width bar it was, which was
            the heaviest thing on the screen. It is still the one Open Chat
            here, centred and 44pt tall, so it reads as the next step. It
            sits in the column under the scroll area, not over it: as an
            overlay with a fade it covered the Lock it in row on first view,
            and the scroll area's 84px of padding only helped once scrolled. */}
        <div style={{ flexShrink: 0, padding: '8px 14px calc(14px + var(--safe-bottom))', display: 'flex', justifyContent: 'center', backgroundColor: 'var(--bg-primary)', borderTop: '1px solid var(--border-subtle)' }}>
          <button className="hit44 glass-btn glass-navy" onClick={() => setCurrentScreen('chatDetail')} style={{ minHeight: '44px', padding: '0 20px', background: colors.navyBg, border: 'none', borderRadius: 'var(--r-pill)', color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', boxShadow: '0 6px 20px rgba(13,40,71,0.16)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px', pointerEvents: 'auto' }}>
            {Icons.chat('white', 16)} Open chat
          </button>
        </div>

      </div>
    );
}
