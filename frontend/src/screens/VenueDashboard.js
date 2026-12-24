import React from 'react';
import { AnimatePresence } from 'framer-motion';
import { BirdieStill, BirdNote, BIRDIE, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import VenueInsightCards, { clearAdvisorCards } from '../components/VenueInsightCards';
import VenueAdvisorChat from '../components/VenueAdvisorChat';
import { hourlySourcePhrase, hourlyTypicalOnly, stripRowMethod } from '../lib/crowd';
import VenueBillingControl, { VenueBillingStatus, roostPlanPriceLabel } from '../components/venue/VenueBillingControl';
// The Flux sensor's table zones, on a tab of their own.
import VenueTablesTab from '../components/venue/tables/VenueTablesTab';
// A build that does not sell on the web (REACT_APP_PURCHASES off, or iap, the App Store build) has
// no plan badge, plans sheet, price, upgrade button or Subscription card, compiled out rather than
// hidden (lib/purchasesBuild.js). A web build in a native shell shows none of them either, because
// Roost is sold on the website only (lib/nativeShell.js).
import { isNativeShell } from '../lib/nativeShell';
import useScrollBoxKeyboard from '../hooks/useScrollBoxKeyboard';
import useRestoredPage from '../hooks/useRestoredPage';
import { sensorUnitOf, sinceWords } from '../lib/sensorUnit';
import { DRINK_DEAL_LINE_PROMO } from '../lib/drinkDeals';
import { PROMO_CUSTOM, PROMO_CUSTOM_MAX, joinPromoChoice } from '../lib/promoChoice';
// How an event's date reads, and what the list says about who can see it.
import { eventWhenLine, weeklyWhenLine, EVENT_STATUS_LINE } from '../lib/venueEvents';
import {
  BASE_URL,
  askAdvisor,
  askAdvisorQuestion,
  createVenueEvent,
  createVenuePromotion,
  deleteVenueEvent,
  deleteVenuePromotion,
  getAdvisorQuestions,
  getVenueAdvisorCards,
  grantRoostConsent,
  withdrawRoostConsent,
  openVenuePortal,
  replyToReview,
  updateVenueEvent,
  updateVenueProfile,
  updateSensorTableSettings,
  updateVenuePromotion,
  userMessage,
} from '../services/api';
import { tableSettingsFrom } from '../lib/venueTablesReading';
import { fallbackVenueCover } from '../lib/venueCover';
// Google's credit on the listing photos: the header's cover and each tile of
// the logo picker are Places photos drawn at a size that carries one.
import { PhotoCredit, creditAt, usableCredit } from '../components/ui/GoogleCredit';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from '../components/ui/SupportAddress';
import { initialOf } from '../lib/initialOf';
import { SkeletonBlock } from '../components/ui/Skeleton';
import { planLinkFor } from '../lib/planLink';
import { publicVenue } from '../lib/publicVenue';
import { venueClosingAsks, venueTimesReadable, readHoursRows, VENUE_TIME_HINT } from '../lib/venueTime';
import { venueWords, venueGoalLabel, venueSeatingAsks } from '../lib/venueWords';
import { qrCardFile, saveQrFile } from '../lib/qrImage';

// The QR drawing a friend's code uses (screens/AddFriends.js), loaded the same lazy way.
const QRCodeSVG = React.lazy(() => import('qrcode.react').then((m) => ({ default: m.QRCodeSVG })));
const QR_SIZE = 208;
const QR_PAPER = '#ffffff';
const QR_INK = '#1e293b';

// An hour label from the forecast ("12 AM") as the owner reads it in a sentence.
const spokenHourLabel = (label) => (label === '12 AM' ? 'midnight' : label === '12 PM' ? 'noon' : label);

// Whether an hourly chart's bars are this venue's, said in the chart's title.
const hourlyTypicalWords = (bars, modelVersion) => {
  const phrase = hourlySourcePhrase(bars);
  if (phrase === null) return modelVersion ? null : 'typical for your category';
  if (hourlyTypicalOnly(bars)) return 'typical for your category';
  return /what is typical/.test(phrase) ? 'some hours typical for your category' : null;
};

// When an incoming group is coming, from the row's event_time.
const incomingWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts = d.getTime() - Date.now() > 6 * 24 * 3600 * 1000
    ? { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { weekday: 'short', hour: 'numeric', minute: '2-digit' };
  return d.toLocaleString('en-US', opts);
};

// This file is React.lazy'd, so "once" is the first time an owner opens the dashboard and
// costs everyone else nothing.
const REVIEW_DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const reviewWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return REVIEW_DATE_FMT.format(d);
};

// The letter on the logo tile when there is no logo. A leading "The" is
// skipped, so "The Copper Finch" reads C rather than a T that stands for nothing.
const venueInitial = (name) => {
  const rest = String(name || '').trim().replace(/^the\s+/i, '');
  return initialOf(rest || 'V');
};

// The venue's own forecast also needs Roost.
const VERIFICATION_LINES = {
  verified: {
    roost: 'Replies to reviews, your live number, deals on your venue card and your own forecast are on.',
    free: 'Replies to reviews, your live number and deals on your venue card are on.',
  },
  pending: {
    roost: 'We confirm ownership by hand and email you either way. Replies to reviews, your live number, deals on your venue card and your own forecast turn on once that clears. Nothing more is needed from you.',
    free: 'We confirm ownership by hand and email you either way. Replies to reviews, your live number and deals on your venue card turn on once that clears.',
  },
  unrequested: {
    roost: 'We confirm you own this venue before replies to reviews, your live number, deals on your venue card and your own forecast turn on.',
    free: 'We confirm you own this venue before replies to reviews, your live number and deals on your venue card turn on.',
  },
};
export function verificationLine({ verified, pending, onRoost }) {
  const state = verified ? 'verified' : pending ? 'pending' : 'unrequested';
  const line = VERIFICATION_LINES[state][onRoost ? 'roost' : 'free'];
  // The free lines end on the plan that adds the forecast.
  return !onRoost && (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? `${line} Your own forecast comes with Roost.` : line;
}

export function roostNoticeLine(profile, plan = null) {
  if (!profile || profile.tier_notice_window !== true) return null;
  if (plan && !plan.cancelAt) return 'Everything you had stays on until your Roost plan starts billing.';
  return profile.tier_notice_until
    ? 'Everything you had stays on while the notice we emailed you runs. Nothing is being charged.'
    : 'Everything you had stays on, and nothing is being charged.';
}

// The Stripe plan still running (active, trialing, past due or unpaid), or null.
const RUNNING_PLAN_STATUSES = ['active', 'trialing', 'past_due', 'unpaid'];
export function runningRoostPlan(profile, status) {
  if (status && typeof status === 'object' && 'subscriptionStatus' in status) {
    return status.subscriptionStatus
      ? { status: status.subscriptionStatus, trialEnd: status.trialEnd || null, currentPeriodEnd: status.currentPeriodEnd || null, cancelAt: status.cancelAt || null }
      : null;
  }
  if (profile && profile.tier_source === 'stripe' && RUNNING_PLAN_STATUSES.includes(profile.tier_status)) {
    return {
      status: profile.tier_status,
      trialEnd: profile.tier_trial_end || null,
      currentPeriodEnd: profile.tier_current_period_end || null,
      cancelAt: profile.tier_cancel_at || null,
    };
  }
  return null;
}

function planDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
}

// The two lines the Subscription card shows for a Stripe plan: what it is,
// and the date that matters. A trial names the day it is charged, a renewing
// plan the day it renews, and a plan set to end the day it ends. Inside the
// app (`native`) nothing names Manage billing, which the app does not show:
// a card problem goes to the email route, like changing or cancelling.
export function stripePlanLines(plan, { native = false } = {}) {
  if (!plan) return { line: 'Billed through Stripe.', date: null };
  const ends = planDate(plan.cancelAt);
  if (ends) {
    return {
      line: plan.status === 'trialing' ? 'On the free trial. It ends without a charge.' : 'Billed through Stripe. Set to end, so nothing more is charged.',
      date: `Ends on ${ends}`,
    };
  }
  if (plan.status === 'trialing') {
    const charge = planDate(plan.trialEnd);
    return { line: 'On the free trial.', date: charge ? `First charge on ${charge}` : null };
  }
  if (plan.status === 'past_due' || plan.status === 'unpaid') {
    return {
      line: native
        ? 'The last payment did not go through. Write to social@flockcorp.com and we will help you update your card.'
        : 'The last payment did not go through. Update your card in Manage billing.',
      date: null,
    };
  }
  const renews = planDate(plan.currentPeriodEnd);
  return { line: 'Billed through Stripe.', date: renews ? `Renews on ${renews}` : null };
}

// The date line under it, for every plan.
export function roostPlanDateLine({ profile, plan, endsAt }) {
  const inWindow = profile?.tier_notice_window === true;
  if (plan) {
    if (inWindow && !plan.cancelAt) {
      const first = planDate(plan.trialEnd || plan.currentPeriodEnd);
      if (first) return `First charge on ${first}`;
    }
    const { date } = stripePlanLines(plan);
    if (date) return date;
  }
  const shown = planDate(inWindow ? profile?.tier_notice_until : endsAt);
  if (shown) return `Runs until ${shown}`;
  return inWindow ? 'We will email you at least 30 days before this changes' : 'No end date';
}

export function weeklyDigestOffered({ digestEnabled, verified, onRoost, hasListing }) {
  return digestEnabled === true && verified === true && onRoost === true && hasListing === true;
}

// What that email carries: Roost's cards (DIGEST_CARDS in
// backend/services/venueDigest.js, rendered by backend/templates/venueDigestEmail.js).
export const WEEKLY_DIGEST_DESCRIPTION = "A short email every Monday morning with Roost's cards for your venue: yesterday against your own numbers, your readings beside our estimates, your listing read back, and the week ahead with what is on around you, plus your tables when a Flux unit watches them.";

// A save MERGES into the profile the GET returned.
export const mergeSavedProfile = (prev, saved) => (saved ? { ...(prev || {}), ...saved } : prev);

// The box now stops at the server's own limit and posts a title with no description, so
// the deal reads once.
export const QUICK_DEAL_MAX = 80;
export const quickDealBody = (text, timeSlot) => ({ title: text, timeSlot, days: 'Daily' });

// The time a quick deal posts with: the chip's own value, or the owner's words
// when the Custom chip is picked. Empty means Custom with nothing typed yet,
// which the Post Deal button treats like an empty deal box.
export const quickDealTimeSlot = (chip, customTime) => joinPromoChoice(chip, customTime);

// A ref takes one tap at a time, because two can land before a repaint.
export function BusyButton({ onPress, ask, busyLabel, children, disabled, style, ...rest }) {
  const [busy, setBusy] = React.useState(false);
  const pressing = React.useRef(false);
  const release = () => {
    pressing.current = false;
    setBusy(false);
  };
  const press = async (e) => {
    if (pressing.current) return;
    if (ask && !ask()) return;
    pressing.current = true;
    setBusy(true);
    let leaving = false;
    try {
      leaving = (await onPress(e)) === true;
    } finally {
      if (!leaving) release();
    }
  };
  useRestoredPage(release);
  return (
    <button
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={press}
      style={busy ? { ...style, cursor: 'wait', opacity: 0.6 } : style}
    >
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}

// A switch that moves on the tap. The Monday email, Table alerts and Show
// tables in the Flock app are drawn from what the server last said, so a tap
// snapped back until the save came home. The tapped value shows at once from
// here; the save's own handler writes the server's answer into the profile or
// the settings, or says why it could not, and either way the switch reads the
// server's state again afterwards, so a refused save puts it back. One save
// at a time per switch.
export function SavingCheckbox({ checked, onSave, ...rest }) {
  const [draft, setDraft] = React.useState(null);
  const saving = React.useRef(false);
  return (
    <input
      {...rest}
      type="checkbox"
      checked={draft === null ? checked : draft}
      onChange={async (e) => {
        if (saving.current) return;
        saving.current = true;
        const next = e.target.checked;
        setDraft(next);
        try {
          await onSave(next);
        } finally {
          saving.current = false;
          setDraft(null);
        }
      }}
    />
  );
}

// Two rows in the shape of the rows they stand in for, with no words or numbers in them,
// instead of a line of text where the list will be.
const ROW_SKELETON_BOX = { padding: '10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', marginBottom: '8px' };
const skeletonBar = (width, height, extra = {}) => (
  <div aria-hidden="true" className="skeleton" style={{ width, height, borderRadius: '4px', ...extra }} />
);
export function OwnerListSkeleton({ kind, label }) {
  return (
    <>
      <p className="sr-only" role="status">{label}</p>
      <div aria-busy="true">
        {[0, 1].map((i) => (
          <div key={i} style={ROW_SKELETON_BOX}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: kind === 'flock' ? 'center' : 'flex-start', gap: '10px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                {skeletonBar('55%', '14px', { marginBottom: '6px' })}
                {skeletonBar(kind === 'flock' ? '35%' : '40%', '12px')}
                {kind === 'event' && skeletonBar('60%', '12px', { marginTop: '6px' })}
              </div>
              {kind === 'flock'
                ? skeletonBar('84px', '24px', { borderRadius: 'var(--r-md)', flexShrink: 0 })
                : (
                  <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                    {skeletonBar('26px', '26px', { borderRadius: 'var(--r-xs)' })}
                    {skeletonBar('26px', '26px', { borderRadius: 'var(--r-xs)' })}
                  </div>
                )}
            </div>
            {kind === 'deal' && skeletonBar('64px', '12px', { marginTop: '10px' })}
          </div>
        ))}
      </div>
    </>
  );
}

// The sentence sits beside the busy card, as in OwnerListSkeleton.
export function ReviewStatsSkeleton() {
  return (
    <>
      <p className="sr-only" role="status">Loading your reviews.</p>
      <div aria-busy="true" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
          {skeletonBar('40px', '28px', { borderRadius: 'var(--r-xs)' })}
          {skeletonBar('78px', '14px')}
          {skeletonBar('56px', '12px')}
        </div>
        <div style={{ flex: 1 }}>
          {[5, 4, 3, 2, 1].map((rating) => (
            <div key={rating} style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
              {skeletonBar('12px', '12px')}
              {skeletonBar('auto', '6px', { flex: 1, borderRadius: '3px' })}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export default function VenueDashboard({
  // Module-level helpers and components that live in App.js and are shared
  // with screens that are not this one, so they stay there and come in here.
  DialogBehavior,
  EventModal,
  HOUR_BAR_WELL_PX,
  MapLibreMapView,
  ModerationHiddenNotice,
  PromoModal,
  SearchInputLocal,
  WEEK_BAR_WEIGHT_MIN,
  WEEK_BAR_WELL_PX,
  crowdColorDeepFor,
  isModerationHidden,
  memberCountLabel,
  venuePlanPriceLabel,
  // Everything else: state, setters, loaders and render helpers declared in
  // FlockAppInner.
  VENUE_MAX_ANCHORS,
  activeVenue,
  allVenues,
  authUser,
  calcDistance,
  colors,
  dealCustomTime,
  dealDescription,
  dealTimeSlot,
  editingEvent,
  editingPromo,
  editingVenueInfo,
  flockMemberLocations,
  getCategoryColor,
  handleClearBusyNow,
  handleRequestVerification,
  handleSetBusyNow,
  handleVenueLogoPick,
  loadIncomingFlocks,
  loadVenueEvents,
  loadVenueMap,
  loadVenuePromotions,
  loadVenueReviews,
  loadOlderVenueReviews,
  onLogout,
  openVenueDetail,
  openVenueLogoPicker,
  googleHours,
  loadGoogleHours,
  operatingHours,
  ownerSensorData,
  ownerSensorHistory,
  ownerSensorStatus,
  ownerTableCameraLooks,
  ownerTableHours,
  ownerTableIncoming,
  ownerTableSettings,
  ownerTableStats,
  ownerTableWaits,
  ownerTables,
  ownerTablesLocked,
  ownerTablesSeen,
  ownerVenuePlaceId,
  ownerVenueTimeZone,
  promotions,
  realIncomingFlocks,
  renderConsumerVenueCard,
  renderVenueChips,
  renderVenueField,
  renderVenueNumber,
  renderVenueTime,
  replyText,
  replyingToReview,
  retryOwnerTableSettings,
  retryVenueIntel,
  retryVenueProfile,
  savingVenueIntake,
  setActiveVenue,
  setCurrentScreen,
  setDealCustomTime,
  setDealDescription,
  setDealTimeSlot,
  setEditingEvent,
  setEditingPromo,
  setEditingVenueInfo,
  setOperatingHours,
  setPickingVenueForCreate,
  setPromotions,
  setOwnerTableSettings,
  setReplyText,
  setReplyingToReview,
  setSavingVenueIntake,
  setSelectedVenueForCreate,
  setShowEventModal,
  setShowHoursModal,
  openHoursEditor,
  cancelHoursEditor,
  hoursBeforeEditRef,
  setShowPromoModal,
  setShowUpgradeModal,
  setVenueBusyDraft,
  setVenueEventsList,
  setVenueInfo,
  setVenueIntakeDraft,
  setVenueLogoPicker,
  setVenueProfile,
  setVenueReviewsData,
  setVenueTab,
  showEventModal,
  showHoursModal,
  showPromoModal,
  showToast,
  showUpgradeModal,
  switchMode,
  venueAgePolicies,
  venueAnchorTypes,
  venueBusyDraft,
  venueBusyNow,
  venueBusySaving,
  venueCategories,
  venueEventsList,
  venueGoals,
  venueInfo,
  venueIntakeDraft,
  venueIntel,
  venueListErrors,
  venueListLoaded,
  venueLogoPicker,
  venueLogoPlaceId,
  venueLogoUploading,
  venueCoverUrl,
  // Google's credit for the cover photo, or null for the generated interior.
  venueCoverCredit,
  venueLogoUrl,
  venueMapState,
  venueOnboardingData,
  venueProfile,
  venueProfileFailed,
  venueProfileToIntake,
  venueReservationPolicies,
  venueReviewsData,
  venueServiceStyles,
  venueStrip,
  venueTab,
  venueThisWeek,
  venueBillingOn,
  venueTier,
  venueTierKnown,
  venueTierEndsAt,
  venueTierReason,
  venueTierSource,
  venueWeekdays,
  verificationRequestBusy,
  verificationRequestError,
  verificationRequestNote,
}) {

    // Every field here stays above the keyboard: Settings and the Roost box in the page's
    // own scroll box, the hours editor in its own.
    const pageRef = React.useRef(null);
    const kbSpacerRef = React.useRef(null);
    useScrollBoxKeyboard(pageRef, kbSpacerRef);
    // Every tab is drawn in that one scroll box, so each opens at its top.
    React.useLayoutEffect(() => {
      if (pageRef.current) pageRef.current.scrollTop = 0;
    }, [venueTab]);
    const hoursBoxRef = React.useRef(null);
    const hoursRoomRef = React.useRef(null);
    useScrollBoxKeyboard(hoursBoxRef, hoursRoomRef);
    // The box Save could not read, { index, field }.
    const [hoursWrong, setHoursWrong] = React.useState(null);
    React.useEffect(() => { if (!showHoursModal) setHoursWrong(null); }, [showHoursModal]);
    const hoursBox = (index, field) => ({ 'data-hours': `${index}-${field}`, 'aria-invalid': (hoursWrong && hoursWrong.index === index && hoursWrong.field === field) || undefined });
    const setHoursField = (index, field, value) => { setHoursWrong(null); setOperatingHours(operatingHours.map((row, i) => (i === index ? { ...row, [field]: value } : row))); };
    const hoursInput = { flex: 1, minWidth: 0, width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-label)', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)' };

    // Incoming flocks — real data from backend
    const incomingFlocks = realIncomingFlocks;

    // Reviews from backend, built only on the tab that reads them.
    const reviews = venueTab !== 'reviews' ? [] : (venueReviewsData.reviews || []).map(r => ({
      id: r.id,
      user: r.name || 'Anonymous',
      rating: r.rating,
      text: r.text || '',
      date: reviewWhen(r.created_at),
      replied: !!r.venue_reply && !r.reply_needs_review && !r.reply_hidden_by_moderation,
      reply: r.venue_reply || null,
      replyRetired: !!r.reply_needs_review,
      replyRemoved: !!r.reply_hidden_by_moderation,
    }));
    const reviewStats = venueReviewsData.stats;

    // The venue's link for planning a night there (lib/planLink.js), '' with no place id.
    const flockLink = planLinkFor(venueProfile?.google_place_id || ownerVenuePlaceId || '');
    const [linkUnnamed, setLinkUnnamed] = React.useState(false);
    const flockLinkRef = React.useRef(null);
    const flockQrRef = React.useRef(null);
    const copyFlockLink = async () => {
      try { await navigator.clipboard.writeText(flockLink); showToast('Link copied'); } catch {
        // Selected, so the system's own Copy is one tap away.
        try {
          const range = document.createRange();
          range.selectNodeContents(flockLinkRef.current);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch { /* nothing to select */ }
        showToast("Couldn't copy. The link is selected, so you can copy it yourself.", 'error');
      }
    };
    const saveFlockQr = async () => {
      const svg = flockQrRef.current && flockQrRef.current.querySelector('svg');
      if (!svg) return;
      try {
        const how = await saveQrFile(await qrCardFile(svg, { venueName: venueProfile?.business_name, category: venueProfile?.category, name: 'flock-qr.png' }));
        if (how === 'saved') showToast('Saved to your downloads');
      } catch (err) {
        // Closing the share sheet is not an error.
        if (err?.name !== 'AbortError') showToast("Couldn't save the QR code. Try again.", 'error');
      }
    };

    const venueTabs = [
      { id: 'analytics', label: 'Analytics', icon: Icons.barChart },
      // Icons.users is a party at a table, a glyph no other tab here uses.
      ...(ownerTablesSeen ? [{ id: 'tables', label: 'Tables', icon: Icons.users }] : []),
      // The venue as consumers see it. Presence, not a paid feature.
      { id: 'map', label: 'Map', icon: Icons.map },
      // Was Icons.gift. A wrapped present means "a gift", and nothing on this
      // tab is one: it is the owner posting a happy-hour deal, and the tab's
      // own first heading is "Post a deal" under Icons.zap — so the tab and its
      // contents disagreed about what the tab was. Icons.tag is the price tag,
      // which is what an offer is, and it reads down to 12px.
      { id: 'promotions', label: 'Promotions', icon: Icons.tag },
      { id: 'events', label: 'Events', icon: Icons.calendar },
      { id: 'reviews', label: 'Reviews', icon: Icons.star },
      { id: 'settings', label: 'Settings', icon: Icons.settings }
    ];

    // The question says which one it wants now.
    // The live-number card when there is no number to show.
    const renderBusyNowClosed = () => (
      <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>How full are you compared to your capacity?</h3>
        {/* While the intel card is on screen saying the venue is not verified
            (with the button), this card says only what is closed. */}
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{venueBusyNow.unverified && can.analytics && tierKnown && venueIntel?.unverified
          ? 'Your live number opens once your venue is verified.'
          : (venueBusyNow.reason || 'Your live number is unavailable right now.')}</p>
        {/* The sentence above is the server's, and when the reason is a missing
            verification it names a request. */}
        {venueBusyNow.unverified && !can.analytics && renderVerificationAsk()}
      </div>
    );

    const renderBusyNowCard = () => {
            const live = venueBusyNow.live;
            const ttl = venueBusyNow.ttlMinutes || 90;
            const expiresMin = live ? Math.max(0, Math.round((Date.parse(live.expiresAt) - Date.now()) / 60000)) : null;
            const sliderValue = venueBusyDraft != null ? venueBusyDraft : (live ? live.percent : 50);
            return (
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>How full are you compared to your capacity?</h3>
                {venueBusyNow.suppressed ? (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                    Your live numbers are paused. Recent readings disagreed with what people in the room reported, so users see the forecast for now. This lifts on its own.
                  </p>
                ) : live ? (
                  <div>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                      {'Users see '}
                      <span style={{ fontWeight: '600', color: colors.navy }}>{live.percent}% full</span>
                      {` now, labeled as your number · ${expiresMin} min left`}
                    </p>
                    {/* Remaining time as a bar: state, not ornament. */}
                    <div aria-hidden style={{ height: '3px', borderRadius: '2px', backgroundColor: 'var(--border-light)', marginTop: '6px', overflow: 'hidden' }}>
                      <div style={{ height: '100%', borderRadius: '2px', backgroundColor: colors.steel, width: `${Math.max(0, Math.min(100, (expiresMin / ttl) * 100))}%` }} />
                    </div>
                  </div>
                ) : null}
                <div style={{ margin: '10px 0' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', marginBottom: '2px' }}>
                    {/* Hanken's digits are natively monospaced (index.css header note),
                        so this readout does not jitter while the thumb drags. */}
                    <span style={{ fontSize: '34px', fontWeight: '600', lineHeight: 1.1, color: colors.navy, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.5px' }}>{sliderValue}</span>
                    <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-secondary)', marginLeft: '2px' }}>%</span>
                    {live && venueBusyDraft != null && venueBusyDraft !== live.percent && (
                      <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', marginLeft: 'auto' }}>users see {live.percent}%</span>
                    )}
                  </div>
                  <input
                    type="range" min="0" max="100" step="1"
                    className="busy-range"
                    aria-label="How full is your venue compared to its capacity, 0 to 100 percent"
                    value={sliderValue}
                    onChange={(e) => setVenueBusyDraft(Number(e.target.value))}
                    disabled={venueBusySaving}
                    style={{ '--busy-fill': `${sliderValue}%` }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)' }}>Empty</span>
                    <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)' }}>Packed</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button className="hit44 glass-btn glass-navy"
                    onClick={handleSetBusyNow}
                    // Only an UPDATE needs a draft.
                    disabled={venueBusySaving || (!!live && venueBusyDraft == null)}
                    style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)' }}
                  >
                    {venueBusySaving ? 'Saving...' : live ? 'Update live number' : 'Set live number'}
                  </button>
                  {live && (
                    <button className="hit44"
                      onClick={handleClearBusyNow}
                      disabled={venueBusySaving}
                      style={{ padding: '12px 10px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-label)', cursor: venueBusySaving ? 'default' : 'pointer', opacity: venueBusySaving ? 0.5 : 1 }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            );
    };

    // Promotion handlers — real API
    const openPromoModal = (promo = null) => {
      setEditingPromo(promo);
      setShowPromoModal(true);
    };

    // The server's own sentence is shown, because it says what to do next (409 CONTENT_HIDDEN,
    // 403 UPGRADE_REQUIRED). The fallback covers an error with no message.
    const confirmDelete = (what, title) => typeof window === 'undefined'
      || window.confirm(title ? `Delete "${title}"? Groups looking at your venue will stop seeing it.` : `Delete this ${what}? Groups looking at your venue will stop seeing it.`);
    const deletePromo = async (id) => {
      try {
        await deleteVenuePromotion(id);
        setPromotions(prev => prev.filter(p => p.id !== id));
        showToast('Deal deleted');
      } catch (e) {
        if (e?.status === 404) {
          setPromotions(prev => prev.filter(p => p.id !== id));
          return;
        }
        showToast(userMessage(e, "That promotion couldn't be deleted. Try again."), 'error');
      }
    };

    // Event handlers — real API
    const openEventModal = (event = null) => {
      setEditingEvent(event);
      setShowEventModal(true);
    };

    // Same dead-button fix as deletePromo above, the same confirm and the same
    // 404 reconciliation, for the same reasons.
    const deleteEvent = async (id) => {
      try {
        await deleteVenueEvent(id);
        setVenueEventsList(prev => prev.filter(e => e.id !== id));
        showToast('Event deleted');
      } catch (e) {
        if (e?.status === 404) {
          setVenueEventsList(prev => prev.filter(e2 => e2.id !== id));
          return;
        }
        showToast(userMessage(e, "That event couldn't be deleted. Try again."), 'error');
      }
    };

    // Nothing re-reads the list to find this out: the 409 IS the fact, and a refetch is
    // one more thing that can fail.
    const closePromoModal = () => { setShowPromoModal(false); setEditingPromo(null); };
    const closeEventModal = () => { setShowEventModal(false); setEditingEvent(null); };
    const markPromoTakenDown = (id) => setPromotions(prev => prev.map(p => (p.id === id ? { ...p, hidden_by_moderation: true } : p)));
    const markEventTakenDown = (id) => setVenueEventsList(prev => prev.map(e => (e.id === id ? { ...e, hidden_by_moderation: true } : e)));

    // Reply to review handler
    const handleReplyToReview = async (reviewId) => {
      if (!replyText.trim()) return;
      try {
        const updated = await replyToReview(reviewId, replyText);
        setVenueReviewsData(prev => ({
          ...prev,
          reviews: prev.reviews.map(r => r.id === reviewId ? {
            ...r,
            venue_reply: updated.venue_reply,
            venue_replied_at: updated.venue_replied_at,
            // The reply route answers RETURNING *, which is the columns and never the
            // computed flag, so it is rebuilt here from the same two columns the list
            // read derives it from.
            reply_needs_review: updated.venue_reply != null && updated.venue_replied_at == null,
            // A new reply replaces one moderation took down and is live; the
            // row comes back with the column, so the flag follows it.
            reply_hidden_by_moderation: updated.venue_reply_hidden === true,
          } : r)
        }));
        // Cancelled while it was sending, the box open by then is another review's.
        setReplyingToReview(prev => (prev === reviewId ? null : prev));
      } catch (e) {
        showToast(userMessage(e, "That reply didn't post. Try again."), 'error');
      }
    };

    // Everything on the analytics tab is now computed, never invented:
    // venueIntel/venueStrip come from the crowd model, and the demand number
    // is the venue's real incoming-flocks feed. If something can't be
    // computed, the tab says so instead of showing a made-up figure.
    const venueData = {
      name: venueProfile?.business_name || authUser?.name || 'Your Venue',
      logo: null,
      tier: venueTier,
    };
    const intelReady = venueIntel?.available;
    const words = venueWords(venueProfile?.category);
    // The editor's words follow the type picked in it, as its closing-time boxes do.
    const intakeWords = venueWords(venueIntakeDraft?.category);
    // The three verification states are exactly the three the server reports: 'verified',
    // 'pending', 'unverified'.
    const venueVerificationPending = venueProfile?.verification_status === 'pending';
    const venueIsVerified = venueProfile?.verification_status === 'verified';
    // Until the profile is here nothing is said about the venue, and no editor opens: one opened
    // blank would save the blanks.
    const profileReady = venueProfile != null;
    const venueNotVerified = profileReady && !venueIsVerified;
    // Until it is, only a place on Flock's own lists has a name on that page.
    const waitingPlace = venueNotVerified && venueTab === 'promotions' ? venueProfile?.google_place_id : null;
    React.useEffect(() => {
      if (!waitingPlace) { setLinkUnnamed(false); return undefined; }
      const leaving = new AbortController();
      publicVenue(waitingPlace, leaving.signal).then((v) => { if (!leaving.signal.aborted) setLinkUnnamed(!v); });
      return () => leaving.abort();
    }, [waitingPlace]);
    // With no profile the lists went unread too, so one tap asks for all of it.
    const retryRead = (load) => () => (profileReady ? load() : retryVenueProfile());

    const canAskForVerification = venueNotVerified
      && !venueVerificationPending
      && !verificationRequestNote;
    const renderVerificationAsk = () => {
      if (!canAskForVerification) return null;
      return (
        <>
          <button
            className="hit44"
            onClick={handleRequestVerification}
            disabled={verificationRequestBusy}
            style={{ marginTop: '10px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: verificationRequestBusy ? 'default' : 'pointer', opacity: verificationRequestBusy ? 0.55 : 1 }}
          >
            Request verification
          </button>
          {verificationRequestError && (
            <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, margin: '8px 0 0', lineHeight: 1.5 }}>{verificationRequestError}</p>
          )}
        </>
      );
    };

    // A day with no number (closed by the venue's listed hours) is never the
    // biggest one.
    const weekScored = intelReady && Array.isArray(venueIntel.week)
      ? venueIntel.week.filter((d) => Number.isFinite(d.peakScore))
      : [];
    const weekPeak = weekScored.length
      ? weekScored.reduce((a, b) => (b.peakScore > a.peakScore ? b : a))
      : null;
    const weekByDay = intelReady && venueIntel.peakWindow === 'day';
    // Today's peak, read by the server on today's hours. An answer from before
    // the server sent one keeps the old reading: the strongest of the last
    // eight bars, an evening.
    const todayIntel = intelReady && venueIntel.today && typeof venueIntel.today === 'object' ? venueIntel.today : null;
    const tonightPeak = todayIntel
      ? (Number.isFinite(todayIntel.peakScore) ? { score: todayIntel.peakScore, hour: todayIntel.peakHour } : null)
      : (intelReady && venueIntel.todayHourly?.length
        ? venueIntel.todayHourly.slice(-8).reduce((a, b) => (b.score > a.score ? b : a))
        : null);
    const todayByDay = todayIntel ? (todayIntel.window || venueIntel.peakWindow) === 'day' : false;
    const stripAllDay = venueStrip?.peakWindow === 'day';

    // Two plans: free and Roost. 'pro' is Roost's stored name, and 'premium'
    // is the word a retired middle plan left behind, which the server reads
    // as Roost too. The paid plan is never labelled "Pro" here, so a venue
    // owner cannot mistake it for Flock Pro, the consumer subscription.
    const ROOST_BADGE = { label: 'Roost', color: 'var(--accent-purple-text)', bg: 'var(--accent-purple-bg)' };
    const tierBadge = {
      free: { label: 'Free', color: 'var(--text-secondary)', bg: 'var(--bg-hover)' },
      premium: ROOST_BADGE,
      pro: ROOST_BADGE,
    };

    // Plans are set on the server and there is no purchase flow here yet, so the button emails
    // us. A paid control that does nothing would also fail App Review 3.1.1.
    const VENUE_SALES_EMAIL = 'social@flockcorp.com';
    const requestTierUpgrade = (target) => {
      const subject = encodeURIComponent(`Flock venue upgrade request: ${target}`);
      const body = encodeURIComponent(
        `Business: ${venueProfile?.business_name || ''}\nPlan I want: ${target}\n`
      );
      try {
        window.location.href = `mailto:${VENUE_SALES_EMAIL}?subject=${subject}&body=${body}`;
      } catch {
        // The address is printed in the sheet as well, so a device with no
        // mail app still has something to act on.
      }
    };

    // These lists are the only description of the plans a venue owner ever sees.
    const features = {
      free: [
        'See your venue on the map the way users do',
        'Your venue details on the card users open',
        'Reviews from Flock users, and your replies',
        'Set your live crowd number, on any plan',
        'Post deals and specials',
        'List your events',
        'See which flocks have you in their vote',
      ],
      roost: [
        'Crowd forecasts for your venue, today by the hour and a week out',
        words.planCompare,
        "Roost's cards: yesterday, the week ahead and what is around you",
        'Ask Roost a question and get the answer from your own numbers',
        // Named for the card it is, This Week on the Analytics tab.
        'This Week: what your venue did over the last 7 days',
      ],
    };

    // The lists it read are marketing copy for the upgrade sheet, and copy gets
    // reworded. The gate now reads `can` below, which is derived from the tier
    // itself and cannot drift from a sentence. If a gate is ever needed for a
    // feature that has no `can` flag, add the flag; do not match on prose.

    const onRoost = venueTier === 'premium' || venueTier === 'pro';
    // See the Upgrade button on the Subscription card.
    const inNoticeWindow = venueProfile?.tier_notice_window === true;

    // Capability gates by plan, used elsewhere in the dashboard.
    const can = {
      analytics: onRoost,
    };

    // `venueProfile` is the signal, because it is null until that same
    // response lands and is set from it in the same place the tier is; App.js
    // already gates the live-number and map reads on it for the same reason.
    const tierKnown = venueProfile != null && venueTierKnown;
    const detailsFailed = !!venueProfileFailed && (profileReady
      ? !tierKnown && ['analytics', 'tables', 'settings'].includes(venueTab)
      : ['analytics', 'tables', 'map', 'settings'].includes(venueTab));

    // Roost is sold on the website only. In the iOS app a Roost price, an upgrade button or the
    // plans sheet would be a paid plan offered outside in-app purchase (App Review guideline
    // 3.1.1), so there all of them stay off and a locked tab says what a build that sells nothing
    // says. The App Store build compiles them out; `native` keeps them off a web build in a native
    // shell. The name Roost stays where it names a feature.
    const native = isNativeShell();

    // Locked tab placeholder, shown where the venue's plan does not include the tab.
    const renderLockedTab = ({ featureName, description }) => (
      <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '32px 20px', textAlign: 'center', margin: '12px 0', border: '2px dashed #2d5a87' }}>
        {/* The last hand-drawn icon on this surface. */}
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '10px' }} aria-hidden>
          {Icons.lock('#2d5a87', 32)}
        </div>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 6px' }}>{featureName}</h3>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: '1.5' }}>{description}</p>
        {(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && !native ? (<>
        <p style={{ fontSize: 'var(--t-micro)', color: 'var(--accent-purple-text)', fontWeight: '700', margin: '0 0 12px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Requires Roost · <VenueBillingStatus>{({ status }) => roostPlanPriceLabel(status) || venuePlanPriceLabel('pro')}</VenueBillingStatus></p>
        <button className="hit44 glass-btn glass-primary" onClick={() => setShowUpgradeModal(true)} style={{ padding: '10px 20px', borderRadius: 'var(--r-sm)', border: 'none', background: '#2d5a87', color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
          Upgrade to Roost
        </button>
        </>) : (
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '600', margin: 0 }}>This is not turned on for your venue.</p>
        )}
      </div>
    );

    // Google's credit for the listing photo behind the header. The generated
    // interior is the app's own and carries none.
    const coverCredit = venueCoverUrl ? usableCredit(venueCoverCredit) : null;

    return (
      <div key="venue-dashboard-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
        {/* Header */}
        {/* The venue's own listing photo sits behind the header, darkened toward the
            bottom so the white name reads on any picture. */}
        <div style={{ position: 'relative', padding: coverCredit ? '16px 16px 34px' : '16px 16px 18px', flexShrink: 0, backgroundColor: colors.navyBg, backgroundImage: `linear-gradient(to bottom, ${colors.navyBg}, transparent 26%), linear-gradient(to bottom, rgba(10,18,32,0.3), rgba(10,18,32,0.82)), url("${venueCoverUrl || fallbackVenueCover(venueProfile?.category || venueOnboardingData.category)}")`, backgroundSize: 'cover', backgroundPosition: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button aria-label="Switch mode" title="Switch mode" className="hit44" onClick={switchMode} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(255,255,255,0.2)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {Icons.arrowLeft('white', 16)}
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {venueBillingOn && (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && (
              <span style={{ ...tierBadge[venueData.tier], padding: '4px 10px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-meta)', fontWeight: '500', backgroundColor: tierBadge[venueData.tier].bg, color: tierBadge[venueData.tier].color }}>
                {tierBadge[venueData.tier].label}
              </span>
              )}
              <button aria-label="Sign out" className="hit44" onClick={() => onLogout()} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(255,255,255,0.2)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {Icons.logout('white', 14)}
              </button>
            </div>
          </div>
          <div style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '12px' }}>
            {/* A real button, keyboard reachable, with the name on the control. */}
            {venueLogoPlaceId ? (
            <button
              type="button"
              onClick={() => openVenueLogoPicker()}
              aria-label={venueLogoUrl ? 'Replace venue logo' : 'Choose venue logo'}
              style={{ width: '64px', height: '64px', padding: 0, border: '2px solid rgba(255,255,255,0.9)', borderRadius: '50%', backgroundColor: 'rgba(255,255,255,0.2)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', overflow: 'hidden', position: 'relative', flexShrink: 0, boxSizing: 'border-box' }}
            >
              {venueLogoUrl ? (
                <img src={venueLogoUrl} alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'white' }}>
                  {venueInitial(venueData.name)}
                </span>
              )}
              {/* role="status" so the wait is announced. */}
              {venueLogoUploading && (
                <div role="status" aria-label="Saving logo" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <div style={{ width: '16px', height: '16px', border: '2px solid rgba(255,255,255,0.3)', borderTopColor: 'white', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
                </div>
              )}
            </button>
            ) : (
            <div aria-hidden style={{ width: '64px', height: '64px', border: '2px solid rgba(255,255,255,0.9)', borderRadius: '50%', backgroundColor: 'rgba(255,255,255,0.2)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
              {venueLogoUrl ? (
                <img src={venueLogoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'white' }}>
                  {venueInitial(venueData.name)}
                </span>
              )}
            </div>
            )}
            <div style={{ flex: 1 }}>
              {/* The venue's name and nothing before it. */}
              <h1 data-testid="venue-dashboard-title" style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', margin: 0 }}>{venueData.name || 'Your venue'}</h1>
              <p style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.7)', margin: 0 }}>{venueProfile?.category || venueOnboardingData.category || 'Venue Dashboard'}{(venueProfile?.location || venueOnboardingData.location) ? ` · ${venueProfile?.location || venueOnboardingData.location}` : ''}</p>
            </div>
          </div>
          {/* Last in the header, so its two links are the last tab stops in
              it rather than the first. */}
          {coverCredit && (
            <PhotoCredit credit={coverCredit} style={{ position: 'absolute', right: '10px', bottom: '8px', maxWidth: 'calc(100% - 20px)', zIndex: 1 }} />
          )}
        </div>

        {/* Tab Navigation */}
        <div style={{ display: 'flex', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch' }}>
          {venueTabs.map(tab => (
            <button className="hit44" key={tab.id} onClick={() => setVenueTab(tab.id)} style={{ flex: '1 0 auto', minWidth: '56px', padding: '10px 6px', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', borderBottom: venueTab === tab.id ? `2px solid ${colors.navy}` : '2px solid transparent', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
              {tab.icon(venueTab === tab.id ? colors.navy : colors.textTertiary, 16)}
              <span style={{ fontSize: 'var(--t-meta)', fontWeight: venueTab === tab.id ? '500' : '500', color: venueTab === tab.id ? colors.navy : colors.textTertiary }}>{tab.label}</span>
            </button>
          ))}
        </div>

        <div ref={pageRef} data-kb-scroll="" style={{ flex: 1, overflowY: venueTab === 'map' ? 'hidden' : 'auto', padding: '12px 12px calc(12px + var(--safe-bottom))' }}>

          {detailsFailed && (
            <div style={{ padding: '10px', marginBottom: '12px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
              <BirdNote
                layout="row"
                size={48}
                bird={WARM_BIRD}
                body={profileReady ? "We couldn't load your plan. Nothing about it has changed." : "We couldn't load your venue's details. Nothing has been deleted."}
                action={<button className="hit44" onClick={retryVenueProfile} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
              />
            </div>
          )}

          {/* ANALYTICS TAB */}
          {/* How full are you right now — free at every tier, deliberately rendered
              OUTSIDE the can.analytics gate. */}
          {venueTab === 'analytics' && venueBusyNow?.available && renderBusyNowCard()}
          {/* The same card, the same absence, the same sentence. While the intel card is the
              one asking for verification, this card sits under it. */}
          {venueTab === 'analytics' && venueBusyNow && !venueBusyNow.available && !(can.analytics && tierKnown && venueIntel?.unverified) && renderBusyNowClosed()}
          {/* The venue exactly as consumers get it: same public venue lookup, same batch
              crowd scores, same card a pin tap opens on Discover. */}
          {venueTab === 'map' && (
            <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
              {venueBusyNow?.available && renderBusyNowCard()}
              {/* Titled, like the Analytics copy of it. */}
              {venueBusyNow && !venueBusyNow.available && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                  <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>How full are you compared to your capacity?</h3>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{venueBusyNow.reason || 'Your live number is unavailable right now.'}</p>
                  {/* No tier condition here. This tab holds no intel card, so
                      there is nothing on it to duplicate. */}
                  {venueBusyNow.unverified && renderVerificationAsk()}
                </div>
              )}
              {!venueMapState && !detailsFailed && (
                <div className="skeleton" style={{ flex: 1, borderRadius: 'var(--r-md)' }} />
              )}
              {venueMapState && !venueMapState.available && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '16px', boxShadow: 'var(--card-shadow-sm)' }}>
                  {/* Warm bird: this card is about the owner's own listing. */}
                  <BirdieStill bird={WARM_BIRD} size={64} style={{ marginBottom: '8px' }} />
                  <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 6px' }}>
                    {venueMapState.reason === 'no_listing' ? "Your venue isn't on the map yet"
                      : venueMapState.reason === 'no_coords' ? 'Google has no coordinates for your listing'
                      : "The map couldn't load"}
                  </p>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                    {withSupportAddress(venueMapState.reason === 'no_listing' ? 'No Google listing is linked, so there is no location to put a pin on. Write to social@flockcorp.com to link one and the map fills in.'
                      : venueMapState.reason === 'no_coords' ? "Your listing exists but Google returned no location for it, so there is nothing to place a pin on. Users' maps have the same gap."
                      : venueMapState.detail
                        || 'The venue lookup failed. Check your connection and try again.')}
                  </p>
                  {venueMapState.reason === 'load_failed' && (
                    <button className="hit44" onClick={loadVenueMap} style={{ marginTop: '10px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
                      Try again
                    </button>
                  )}
                </div>
              )}
              {venueMapState?.available && (
                <div style={{ flex: 1, minHeight: 0, position: 'relative', borderRadius: 'var(--r-md)', overflow: 'hidden', boxShadow: 'var(--card-shadow-sm)' }}>
                  <MapLibreMapView
                    venues={allVenues}
                    filterCategory="All"
                    userLocation={null}
                    activeVenue={activeVenue}
                    setActiveVenue={setActiveVenue}
                    getCategoryColor={getCategoryColor}
                    pickingVenueForCreate={false}
                    setPickingVenueForCreate={setPickingVenueForCreate}
                    setSelectedVenueForCreate={setSelectedVenueForCreate}
                    setCurrentScreen={setCurrentScreen}
                    openVenueDetail={openVenueDetail}
                    flockMemberLocations={flockMemberLocations}
                    calcDistance={calcDistance}
                    ownerPlaceId={venueProfile?.google_place_id || null}
                    initialCenter={venueMapState.center}
                    followUser={false}
                  />
                  <AnimatePresence>
                    {renderConsumerVenueCard({ venueOwnerView: true })}
                  </AnimatePresence>
                </div>
              )}
            </div>
          )}

          {/* `tierKnown` trails the tier read on both gates below because
              venueDashboardMapTab.test.js anchors a region on the lock's opening text. */}
          {venueTab === 'analytics' && !tierKnown && !detailsFailed && (
            <div aria-hidden="true">
              <div className="skeleton" style={{ height: '120px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginBottom: '12px' }}>
                <div className="skeleton" style={{ height: '78px', borderRadius: 'var(--r-md)' }} />
                <div className="skeleton" style={{ height: '78px', borderRadius: 'var(--r-md)' }} />
                <div className="skeleton" style={{ height: '78px', borderRadius: 'var(--r-md)' }} />
                <div className="skeleton" style={{ height: '78px', borderRadius: 'var(--r-md)' }} />
              </div>
            </div>
          )}
          {/* This says what is actually behind the gate, which is Roost: the forecast,
              the strip, Roost's cards and questions, and the weekly summary. */}
          {venueTab === 'analytics' && !can.analytics && tierKnown && (
            renderLockedTab({ featureName: 'Analytics', description: "Crowd forecasts for your venue, today by the hour and a week out, next to the venues around you, with Roost's cards, its answers and the This Week card." })
          )}
          {venueTab === 'analytics' && can.analytics && tierKnown && (<>
          {/* No linked listing, or loading: a headline that names the state, the server's own
              sentence under it, and a retry only where retrying can change the answer. */}
          {venueIntel && !venueIntel.available && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '16px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              {/* Cobalt Birdie: the forecast is Flock's read on the room,
                  not the owner's own copy, so it gets the Flock bird. */}
              <BirdieStill size={64} style={{ marginBottom: '8px' }} />
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 6px' }}>
                {venueIntel.unverified ? (venueVerificationPending ? 'Verification requested' : "Your venue isn't verified yet")
                  : venueIntel.code === 'load_failed' || venueIntel.code === 'lookup_failed' ? "The forecast couldn't load"
                  : 'No forecast for your venue yet'}
              </p>
              {/* The server writes this sentence and it is state-aware, so it already
                  says the right thing for un-requested and for pending. */}
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{verificationRequestNote || venueIntel.reason || 'Nothing we track grounds a forecast for your venue so far.'}</p>
              {(venueIntel.code === 'load_failed' || venueIntel.code === 'lookup_failed') && (
                <button className="hit44" onClick={retryVenueIntel} style={{ marginTop: '10px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
                  Try again
                </button>
              )}
              {/* The way out of the dead end. No button once the request is in:
                  the state is settled from the owner's side, and a button there
                  would be the same instruction with nothing behind it. Same
                  rule as the Try again above, which only appears where trying
                  again can change the answer. */}
              {venueIntel.unverified && !venueVerificationPending && !verificationRequestNote && (
                <button
                  className="hit44"
                  onClick={handleRequestVerification}
                  disabled={verificationRequestBusy}
                  style={{ marginTop: '10px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: verificationRequestBusy ? 'default' : 'pointer', opacity: verificationRequestBusy ? 0.55 : 1 }}
                >
                  Request verification
                </button>
              )}
              {venueIntel.unverified && verificationRequestError && (
                <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, margin: '8px 0 0', lineHeight: 1.5 }}>{verificationRequestError}</p>
              )}
            </div>
          )}
          {!venueIntel && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '16px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Building your forecast...</p>
            </div>
          )}
          {venueIntel?.unverified && venueBusyNow && !venueBusyNow.available && renderBusyNowClosed()}

          {/* Key metrics, all computed, none invented. Four dashes say nothing before
              verification, so the tiles wait for it. */}
          {!venueIntel?.unverified && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginBottom: '12px' }}>
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Right now</p>
                <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: intelReady && venueIntel.now.score > 84 ? colors.red : colors.steel, margin: '4px 0 0' }}>{intelReady ? `${venueIntel.now.score}` : '–'}</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{intelReady ? (venueIntel.now.method === 'ml' ? venueIntel.now.label : `${venueIntel.now.label} · typical for your category`) : ''}</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>{todayByDay ? "Today's peak" : "Tonight's peak"}</p>
                <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '4px 0 0' }}>{tonightPeak ? tonightPeak.score : '–'}</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{tonightPeak ? `around ${spokenHourLabel(tonightPeak.hour)}` : (todayIntel && todayIntel.closed ? 'Closed today' : '')}</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)', position: 'relative' }}>
                {/* The route lists a plan going here, or still deciding with this venue as
                    its pick or in a member's vote, so every surface says "in their vote"
                    and nothing more. */}
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>In their vote</p>
                <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '4px 0 0' }}>{(venueListErrors.incomingFlocks || venueListErrors.incomingFlocksLocked || venueListErrors.incomingFlocksUnverified || !venueListLoaded.incomingFlocks) ? '–' : realIncomingFlocks.length}</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{realIncomingFlocks.length === 1 ? 'flock' : 'flocks'}, now and the week ahead</p>
                {/* The list itself is on the Events tab, so the whole tile opens it. */}
                <button type="button" onClick={() => setVenueTab('events')} aria-label="See which flocks have you in their vote" style={{ position: 'absolute', inset: 0, width: '100%', background: 'transparent', border: 'none', borderRadius: 'var(--r-md)', cursor: 'pointer', padding: 0 }}>
                  <span aria-hidden="true" style={{ position: 'absolute', top: '12px', right: '12px', display: 'flex' }}>{Icons.chevronRight(colors.steel, 14)}</span>
                </button>
              </div>
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>{weekByDay ? 'Biggest day ahead' : 'Biggest night ahead'}</p>
                <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '4px 0 0' }}>{weekPeak ? weekPeak.weekday : '–'}</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{weekPeak ? `projected ${weekPeak.peakScore} at ${spokenHourLabel(weekPeak.peakHour)}${weekPeak.afterMidnight ? ' that night' : ''}` : ''}</p>
              </div>
            </div>
          )}

          {/* This week — deterministic counts from the venue's own rows. */}
          {venueThisWeek?.available && (() => {
            const tw = venueThisWeek;
            const levelWord = (lvl) => (lvl == null ? null : lvl < 1.7 ? 'quiet' : lvl < 2.4 ? 'moderate' : 'busy');
            const rows = [
              {
                key: 'groups',
                main: `${tw.groupsConsidering.thisWeek} group${tw.groupsConsidering.thisWeek === 1 ? '' : 's'} had you in a venue vote`,
                sub: `${tw.groupsConsidering.lastWeek} the week before`,
              },
              {
                key: 'reports',
                main: `${tw.crowdReports.thisWeek} crowd report${tw.crowdReports.thisWeek === 1 ? '' : 's'} from people at your venue`
                  + (tw.crowdReports.avgLevel != null ? `, averaging ${levelWord(tw.crowdReports.avgLevel)}` : ''),
                sub: `${tw.crowdReports.lastWeek} the week before`,
              },
              {
                key: 'reviews',
                main: `${tw.reviews.thisWeek} new review${tw.reviews.thisWeek === 1 ? '' : 's'} on Flock`
                  + (tw.reviews.avgRating != null ? `, ${tw.reviews.avgRating} stars on average` : ''),
              },
              {
                key: 'readings',
                main: `${tw.yourReadings.thisWeek} live number${tw.yourReadings.thisWeek === 1 ? '' : 's'} set by you`
                  + (tw.yourReadings.medianPercent != null ? `, median ${tw.yourReadings.medianPercent}%` : ''),
              },
            ];
            return (
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>This week (last {tw.windowDays} days)</h3>
                {rows.map((r, i) => (
                  <div key={r.key} style={{ padding: '8px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)' }}>
                    <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy, margin: 0 }}>{r.main}</p>
                    {r.sub && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{r.sub}</p>}
                  </div>
                ))}
              </div>
            );
          })()}
          {venueThisWeek && !venueThisWeek.available && venueThisWeek.locked && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>This week</h3>
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? 'This Week is part of Roost.' : 'This Week is not turned on for your venue.'}</p>
            </div>
          )}

          {/* Roost — the advisor's T0 cards, directly under the weekly summary they
              extend. */}
          {/* Keyed on the verified state: both Roost boxes read once per mount, and what
              they read while the venue was unverified is a refusal. Each box has its own
              key: two neighbours sharing one are drawn twice and never cleared. */}
          <VenueInsightCards
            key={venueIsVerified ? 'cards-verified' : 'cards-unverified'}
            fetchCards={getVenueAdvisorCards}
            colors={colors}
            intel={venueIntel}
            liveReading={venueBusyNow?.live || null}
            operatingHours={operatingHours}
            /* Roost's refusals name venue settings as the thing that fills the blank. */
            onOpenSettings={() => setVenueTab('settings')}
            /* The card still prints the server's reason sentence, which is the answer to
               "why are there no cards". */
          />
          {/* Roost chat: suggested questions, plus a field the owner can type into. */}
          <VenueAdvisorChat key={venueIsVerified ? 'questions-verified' : 'questions-unverified'} fetchQuestions={getAdvisorQuestions} ask={askAdvisor} askQuestion={askAdvisorQuestion} grantConsent={grantRoostConsent} withdrawConsent={withdrawRoostConsent} colors={colors} unverifiedNote={venueIsVerified ? null : 'Questions open once your venue is verified.'} />

          {/* Week ahead: the projected peak per day, read on the hours the server read it
              on (weekByDay above), so "evening" is said only of a week of evenings. */}
          {intelReady && venueIntel.week?.length > 0 && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>{weekByDay ? 'Week Ahead (projected peak)' : 'Week Ahead (projected evening peak)'}</h3>
              {(() => {
                // The bar sits in a fixed-height well with its labels below it, so nothing can overflow
                // onto the heading.
                const scores = venueIntel.week
                  .map((d) => d.peakScore)
                  .filter((s) => Number.isFinite(s));
                const lo = scores.length ? Math.min(...scores) : 0;
                const hi = scores.length ? Math.max(...scores) : 0;
                const weightFor = (s) => {
                  if (!Number.isFinite(s)) return WEEK_BAR_WEIGHT_MIN;
                  if (hi === lo) return 1;
                  return WEEK_BAR_WEIGHT_MIN + (1 - WEEK_BAR_WEIGHT_MIN) * ((s - lo) / (hi - lo));
                };
                return (
                  <div style={{ display: 'flex', gap: '4px', alignItems: 'flex-end' }}>
                    {venueIntel.week.map((d) => (
                      <div key={d.date} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <div style={{ width: '100%', height: `${WEEK_BAR_WELL_PX}px`, display: 'flex', alignItems: 'flex-end' }}>
                          <div style={{ width: '100%', height: `${Math.min(WEEK_BAR_WELL_PX, Math.max(3, (d.peakScore || 0) * 0.55))}px`, backgroundColor: crowdColorDeepFor(d.peakScore) || 'var(--border-mid)', opacity: weightFor(d.peakScore), borderRadius: '4px 4px 0 0' }} />
                        </div>
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginTop: '4px' }}>{d.weekday}</span>
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>{d.peakScore ?? '–'}</span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}

          {/* The strip — you vs the venues around you, tonight, or today for a place that
              is not a bar, club or restaurant (stripAllDay). */}
          {venueStrip?.available && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>{stripAllDay ? 'Your Strip Today (projected peak)' : 'Your Strip Tonight (projected evening peak)'}</h3>
              {[{ ...venueStrip.you, you: true }, ...venueStrip.competitors].map((v, i) => (
                <div key={`${v.name}-${i}`} style={{ padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ flex: 1, fontSize: 'var(--t-meta)', fontWeight: v.you ? '500' : '500', color: colors.navy, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.you ? `${v.name} (you)` : v.name}</span>
                    {/* A rule-engine number is a category-typical figure, the same for
                        every venue of its kind. */}
                    {stripRowMethod(v) && stripRowMethod(v) !== 'ml' && (
                      <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', flexShrink: 0 }}>typical for its category</span>
                    )}
                    <span style={{ width: '80px', height: '6px', borderRadius: '3px', backgroundColor: 'var(--bg-hover)', overflow: 'hidden', flexShrink: 0 }}>
                      <span style={{ display: 'block', height: '100%', width: `${Math.min(100, v.peakScore || 0)}%`, backgroundColor: v.you ? colors.steel : 'var(--text-tertiary)', borderRadius: '3px' }} />
                    </span>
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, width: '26px', textAlign: 'right', flexShrink: 0 }}>{v.peakScore ?? '–'}</span>
                  </div>
                  {/* An ordering sentence only when the server drew one — it refuses
                      below its published gap, because pairwise order at small gaps
                      measured worse than a coin flip. */}
                  {v.orderingClaim && (
                    <p style={{ fontSize: 'var(--t-micro)', color: v.orderingClaim === 'busier' ? 'var(--accent-red-text)' : 'var(--accent-green-text)', margin: '2px 0 0' }}>
                      Projected {v.orderingClaim} than you {stripAllDay ? 'today' : 'tonight'}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Embeddable crowd badge: free marketing for them, distribution for us.
          */}
          {intelReady && venueProfile?.google_place_id && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>Crowd badge for your website</h3>
              <button className="hit44"
                onClick={async () => {
                  const snippet = `<img src="${BASE_URL}/api/badge/${venueProfile.google_place_id}.svg" alt="How busy is ${venueData.name}? From Flock" height="36">`;
                  try { await navigator.clipboard.writeText(snippet); showToast('Embed code copied'); } catch { showToast('Could not copy', 'error'); }
                }}
                style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: `1.5px dashed ${colors.steel}`, backgroundColor: 'transparent', color: colors.steel, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}
              >
                Copy embed code
              </button>
            </div>
          )}

          {/* Your sensor: only renders if a Pi is deployed for this venue */}
          {/* Tag check-ins for a venue with no hardware sensor, which is almost every
              venue. */}
          {ownerSensorData && !ownerSensorData.sensor_data && !sensorUnitOf(ownerSensorStatus) && (
            <div style={{ padding: '12px 14px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', marginBottom: '12px' }}>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Last hour check-ins</p>
              <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '4px 0 0' }}>{ownerSensorData.recent_checkins || 0}</p>
            </div>
          )}
          {ownerSensorData && (ownerSensorData.sensor_data || sensorUnitOf(ownerSensorStatus)) && (() => {
            const sd = ownerSensorData.sensor_data || null;
            const unit = sensorUnitOf(ownerSensorStatus);
            // Today's IR total = sum of ir_beam_count for readings whose recorded_at is "today"
            const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
            const todaysIr = ownerSensorHistory
              .filter(r => new Date(r.recorded_at) >= todayStart)
              .reduce((sum, r) => sum + (r.ir_beam_count || 0), 0);
            // A non-numeric reading gets no label, as on the venue sheet.
            const noiseDb = Number(sd?.noise_db);
            const noiseLabel = !Number.isFinite(noiseDb) ? null
              // Same split as the sensor card above: fill vs type.
              : noiseDb < 50 ? { text: 'Quiet', color: colors.steel, ink: colors.steel }
              : noiseDb < 70 ? { text: 'Moderate', color: colors.amber, ink: colors.amberText }
              : noiseDb < 85 ? { text: 'Lively', color: colors.food, ink: colors.foodText }
              : { text: 'Loud', color: colors.red, ink: colors.redText };
            const lastSeenAt = sd ? (sd.recorded_at ? new Date(sd.recorded_at).getTime() : NaN) : (unit?.lastSeenAt ?? NaN);
            const lastSeenMin = Number.isFinite(lastSeenAt) ? Math.max(0, Math.round((Date.now() - lastSeenAt) / 60000)) : Infinity;
            // GET /status returns online_within_minutes so the window is the server's
            // when that read answered.
            const online = !!sd && lastSeenMin < (unit?.onlineWithinMin || 15);
            // Newer sensors send `occupancy`, people inside, worked out on the device
            // from the doorway in/out count and the thermal count.
            const people = (r) => (typeof r?.occupancy === 'number' ? r.occupancy : r?.thermal_headcount);
            const hasOccupancy = typeof sd?.occupancy === 'number';
            const band = hasOccupancy && online && typeof sd.occupancy_low === 'number'
              && typeof sd.occupancy_high === 'number' && sd.occupancy_low !== sd.occupancy_high
              ? `${sd.occupancy_low} to ${sd.occupancy_high} inside` : null;
            const dwell = online && typeof sd.dwell_minutes === 'number' ? sd.dwell_minutes : null;
            const max24 = Math.max(1, ...ownerSensorHistory.map(r => people(r) || 0));
            return (
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '14px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                  {/* No pulsing dot. Online or Offline and the
                      age of the last reading, beside this, are the state. */}
                  <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Your sensor</h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', padding: '2px 8px', borderRadius: 'var(--r-sm)', backgroundColor: online ? 'var(--accent-green-bg)' : 'var(--accent-red-bg)', color: online ? 'var(--accent-green-text)' : 'var(--accent-red-text)' }}>{online ? 'Online' : 'Offline'}</span>
                    <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{!Number.isFinite(lastSeenMin) ? 'never reported' : `last seen ${sinceWords(lastSeenMin)}`}</span>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', marginBottom: '12px' }}>
                  {sd && (
                  <div>
                    {/* "In View Now", not "Currently Inside": the number is a
                        heat-cluster count in one doorway camera's field of view,
                        uncalibrated against a real room count. */}
                    {/* Offline, the figure is the last one the unit sent,
                        and it is called that. It kept the word "now". */}
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>{!online ? 'Last reading' : hasOccupancy ? 'Estimated inside' : 'In view now'}</p>
                    <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '4px 0 0', lineHeight: 1 }}>~{hasOccupancy ? sd.occupancy : sd.thermal_headcount}</p>
                    {band && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '4px 0 0' }}>{band}</p>}
                  </div>
                  )}
                  {sd && online && (
                  <div>
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Noise level</p>
                    {/* See the copy of this card in the venue sheet. */}
                    {noiseLabel ? (
                      <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: noiseLabel.ink, margin: '4px 0 0', lineHeight: 1 }}>
                        {noiseLabel.text}
                      </p>
                    ) : <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: '4px 0 0' }}>No reading yet</p>}
                  </div>
                  )}
                  <div>
                    {/* Crossings, which is what the beam counts: it fires on the way in
                        and on the way out, so this is about two per visitor. */}
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Door crossings today</p>
                    <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '4px 0 0' }}>{todaysIr}</p>
                  </div>
                  <div>
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: 0 }}>Last hour check-ins</p>
                    <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '4px 0 0' }}>{ownerSensorData.recent_checkins || 0}</p>
                  </div>
                </div>

                {/* Typical stay, from the device: average people inside over arrivals in
                    the last hour. */}
                {dwell !== null && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px' }}>People stay about {dwell} minute{dwell === 1 ? '' : 's'}</p>
                )}

                {ownerSensorHistory.length > 0 && (() => {
                  // Build 24 hourly slots, anchored to "now".
                  const hourMs = (ts) => { const d = new Date(ts); d.setMinutes(0, 0, 0); return d.getTime(); };
                  const nowD = new Date();
                  const currentHour = hourMs(nowD);
                  const slotMs = 60 * 60 * 1000;
                  const slots = Array.from({ length: 24 }, (_, idx) => {
                    const slotTs = currentHour - (23 - idx) * slotMs;
                    return ownerSensorHistory.find(r => hourMs(r.recorded_at) === slotTs) || null;
                  });
                  return (
                    <div>
                      <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 6px' }}>Last 24 hours</p>
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '52px' }}>
                        {slots.map((r, i) => {
                          if (!r) {
                            return <div key={i} style={{ flex: 1, height: '4px', borderRadius: '2px', background: 'repeating-linear-gradient(45deg, var(--border-subtle), var(--border-subtle) 2px, transparent 2px, transparent 4px)', opacity: 0.5 }} />;
                          }
                          const h = Math.max(2, Math.round(((people(r) || 0) / max24) * 48));
                          return <div key={i} style={{ flex: 1, height: `${h}px`, borderRadius: '2px', backgroundColor: colors.navy, opacity: 0.85 }} />;
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* Deals are free on every plan, so nothing here is locked. */}
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)', position: 'relative' }}>
            <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.zap(colors.amber, 14)} Post a deal</h3>
            <SearchInputLocal aria-label="Deal"
              type="text"
              maxLength={QUICK_DEAL_MAX}
              initialValue={dealDescription}
              onCommit={setDealDescription}
              placeholder={words.quickDeal}
              style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-meta)', marginBottom: '8px', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)' }}
            />
            {/* The limit, shown once it is close, so a box that stops taking
                letters says why instead of looking stuck. */}
            {dealDescription.length >= QUICK_DEAL_MAX - 20 && (
              <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '-4px 0 8px', textAlign: 'right' }}>{dealDescription.length}/{QUICK_DEAL_MAX}</p>
            )}
            {/* Wraps, so the row never runs off a 320px screen. */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
              {['Happy Hour', 'Late Night', 'All Day'].map(slot => (
                <button key={slot} aria-pressed={dealTimeSlot === slot} className="hit44 glass-btn glass-secondary" onClick={() => setDealTimeSlot(slot)} style={{ padding: '6px 10px', borderRadius: 'var(--r-lg)', border: `1px solid ${dealTimeSlot === slot ? colors.navy : colors.creamDark}`, backgroundColor: dealTimeSlot === slot ? colors.navyBg : 'var(--bg-card-solid)', color: dealTimeSlot === slot ? 'white' : colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>
                  {slot}
                </button>
              ))}
              <button aria-pressed={dealTimeSlot === PROMO_CUSTOM} className="hit44 glass-btn glass-secondary" onClick={() => setDealTimeSlot(PROMO_CUSTOM)} style={{ padding: '6px 10px', borderRadius: 'var(--r-lg)', border: `1px solid ${dealTimeSlot === PROMO_CUSTOM ? colors.navy : colors.creamDark}`, backgroundColor: dealTimeSlot === PROMO_CUSTOM ? colors.navyBg : 'var(--bg-card-solid)', color: dealTimeSlot === PROMO_CUSTOM ? 'white' : colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>
                Custom
              </button>
            </div>
            {dealTimeSlot === PROMO_CUSTOM && (
              <SearchInputLocal aria-label="When the deal runs"
                type="text"
                maxLength={PROMO_CUSTOM_MAX}
                initialValue={dealCustomTime}
                onCommit={setDealCustomTime}
                placeholder={words.dealTime}
                style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-meta)', marginBottom: '8px', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)' }}
              />
            )}
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', lineHeight: 1.45 }}>{DRINK_DEAL_LINE_PROMO}</p>
            {/* The box is cleared BEFORE the request, which disables the button on the
                same tap, and put back if the post is refused so nothing anyone typed is
                lost. */}
            <button className="hit44" onClick={async () => {
              const text = dealDescription.trim();
              const slot = quickDealTimeSlot(dealTimeSlot, dealCustomTime);
              if (!text || !slot) return;
              setDealDescription('');
              try {
                const created = await createVenuePromotion(quickDealBody(text, slot));
                setPromotions(prev => [created, ...prev]);
                showToast(venueIsVerified ? 'Deal posted. It is on your venue card now.' : 'Saved. It goes on your card once your venue is verified.', 'success');
                setVenueTab((tab) => (tab === 'analytics' ? 'promotions' : tab));
              } catch (e) {
                console.error('Post deal failed:', e);
                setDealDescription(text);
                showToast(userMessage(e, "That deal didn't post. Try again."), 'error');
              }
            }} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }} disabled={!dealDescription.trim() || !quickDealTimeSlot(dealTimeSlot, dealCustomTime)}>
              Post Deal
            </button>
          </div>

          {/* Today, hour by hour — from the model */}
          {intelReady && venueIntel.todayHourly?.length > 0 && (
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>{`Today, hour by hour (${hourlyTypicalWords(venueIntel.todayHourly, venueIntel.model) || 'projected'})`}</h3>
              {/* Three fixes, all measured in a browser at 375px. */}
              <div style={{ display: 'flex', gap: '3px', alignItems: 'flex-start' }}>
                {venueIntel.todayHourly.map((h, i) => (
                  <div key={i} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <div style={{ width: '100%', height: `${HOUR_BAR_WELL_PX}px`, display: 'flex', alignItems: 'flex-end' }}>
                      <div style={{ width: '100%', height: `${Math.min(HOUR_BAR_WELL_PX, Math.max(2, (h.score || 0) * 0.5))}px`, backgroundColor: crowdColorDeepFor(h.score) || 'var(--border-mid)', borderRadius: '2px' }} />
                    </div>
                    {i % 3 === 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginTop: '4px', whiteSpace: 'nowrap' }}>{h.hour}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* No upgrade button closes this tab any more. Its body renders
              only for a Roost venue, and Roost is the one paid plan, so there
              is nothing above it to sell; the free venue's way in is the
              lock in front of this body. */}
          </>)}

          {venueTab === 'tables' && ownerTablesSeen && !ownerTablesLocked && !tierKnown && !detailsFailed && (
            <div aria-hidden="true">
              <div className="skeleton" style={{ height: '220px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />
              <div className="skeleton" style={{ height: '120px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />
            </div>
          )}
          {venueTab === 'tables' && ownerTablesSeen && (ownerTablesLocked || (!can.analytics && tierKnown)) && (
            renderLockedTab({ featureName: 'Tables', description: 'Each table live from your sensor: which are free, seated, waiting for a server or need clearing, and how many are in use at each hour.' })
          )}
          {venueTab === 'tables' && ownerTablesSeen && !ownerTablesLocked && can.analytics && tierKnown && (
            <VenueTablesTab data={ownerTables} hours={ownerTableHours} waits={ownerTableWaits} incoming={ownerTableIncoming} stats={ownerTableStats} cameraLooks={ownerTableCameraLooks} colors={colors} wellPx={HOUR_BAR_WELL_PX} timeZone={ownerVenueTimeZone} />
          )}

          {/* PROMOTIONS TAB. Free on every plan, so it has no lock. */}
          {venueTab === 'promotions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* Deals from an unverified venue publish to nobody: the consumer surface
                  requires vp.verified. */}
              {venueNotVerified && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                    {venueVerificationPending || verificationRequestNote
                      ? 'Deals show on your venue card once your venue is verified. Your request is in. Until then a deal you post stays here and nobody sees it.'
                      : 'Deals show on your venue card once your venue is verified. Until then a deal you post stays here and nobody sees it.'}
                  </p>
                  {renderVerificationAsk()}
                </div>
              )}
              {/* Create New Promotion Button */}
              <button className="hit44 glass-btn glass-navy" onClick={() => openPromoModal()} style={{ width: '100%', padding: '14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                {Icons.plus('white', 18)} Create promotion
              </button>

              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>Your promotions ({promotions.length})</h3>
                {/* A BANNER, not a replacement for the list. */}
                {venueListErrors.promotions && (
                  <div style={{ padding: '10px', marginBottom: '8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
                    <BirdNote
                      layout="row"
                      size={48}
                      bird={WARM_BIRD}
                      body="We couldn't load your promotions. Nothing has been deleted."
                      action={<button className="hit44" onClick={retryRead(loadVenuePromotions)} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                    />
                  </div>
                )}
                {promotions.length === 0 ? (
                  venueListErrors.promotions ? null : !venueListLoaded.promotions ? (
                    <OwnerListSkeleton kind="deal" label="Loading your deals." />
                  ) : (
                    // The warm bird, because promotions are the owner's own space (cobalt
                    // Birdie marks the states about Flock users, like the incoming-flocks
                    // card).
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '14px 0 4px' }}>
                      <BirdieStill bird={WARM_BIRD} size={84} />
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', textAlign: 'center', margin: 0, padding: '10px 0 12px' }}>No promotions yet.</p>
                    </div>
                  )
                ) : promotions.map(promo => {
                  const hidden = isModerationHidden(promo);
                  return (
                  <div key={promo.id} style={{ padding: '10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div style={{ flex: 1 }}>
                        <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>{promo.title}</h4>
                        {(promo.description || promo.desc) && (promo.description || promo.desc) !== promo.title ? (
                          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0' }}>{promo.description || promo.desc}</p>
                        ) : null}
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0 }}>{promo.time_slot || promo.time} · {promo.days}</p>
                      </div>
                      {/* 18px apart, so the two icons' 44px tap boxes sit side by side. */}
                      <div style={{ display: 'flex', gap: '18px' }}>
                        {/* No Edit on a hidden promotion. */}
                        {!hidden && (
                          <button aria-label={promo.title ? `Edit ${promo.title}` : 'Edit this deal'} className="hit44" onClick={() => openPromoModal(promo)} style={{ padding: '6px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer' }}>{Icons.edit(colors.navy, 14)}</button>
                        )}
                        <BusyButton aria-label={promo.title ? `Delete ${promo.title}` : 'Delete this deal'} className="hit44" ask={() => confirmDelete('deal', promo.title)} onPress={() => deletePromo(promo.id)} style={{ padding: '6px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer' }}>{Icons.trash(colors.red, 14)}</BusyButton>
                      </div>
                    </div>
                    {hidden && <ModerationHiddenNotice kind="promotion" />}
                    {/* Views stays because it is genuinely counted (venueDashboard.js
                        increments it when a non-owner is served the venue's promotions). */}
                    <div style={{ display: 'flex', gap: '12px', marginTop: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        {Icons.eye(colors.textSecondary, 12)}
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{promo.views || 0} views</span>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>

              {flockLink && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                  <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>Your plan-a-visit link</h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span ref={flockLinkRef} className="selectable" data-testid="flock-link" style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-meta)', color: colors.navy, overflowWrap: 'anywhere' }}>{flockLink}</span>
                    <button className="hit44" onClick={copyFlockLink} aria-label="Copy your plan-a-visit link" style={{ flexShrink: 0, padding: '8px 16px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${colors.steel}`, backgroundColor: 'transparent', color: colors.steel, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
                      Copy
                    </button>
                  </div>
                  {linkUnnamed && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: 1.5 }}>The page shows your name once your venue is verified.</p>}
                  <div ref={flockQrRef} style={{ width: `${QR_SIZE}px`, height: `${QR_SIZE}px`, margin: '12px auto 0', overflow: 'hidden', borderRadius: 'var(--r-lg)', backgroundColor: QR_PAPER, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
                    <React.Suspense fallback={<SkeletonBlock width={QR_SIZE} height={QR_SIZE} radius={0} />}>
                      <QRCodeSVG value={flockLink} size={QR_SIZE} level="M" marginSize={4} bgColor={QR_PAPER} fgColor={QR_INK} title="QR code for your plan-a-visit link" style={{ display: 'block' }} />
                    </React.Suspense>
                  </div>
                  <button className="hit44" onClick={saveFlockQr} style={{ display: 'block', margin: '10px auto 0', padding: '8px 16px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${colors.steel}`, backgroundColor: 'transparent', color: colors.steel, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
                    Save QR code to print
                  </button>
                </div>
              )}

            </div>
          )}

          {/* Free on every plan, the incoming-flocks feed included, so it has no lock. */}
          {venueTab === 'events' && (() => {
              // Flocks with you in their vote (GET /incoming-flocks)
              const flocksCard = (
              <div key="flocks" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.users(colors.steel, 14)} Flocks with you in their vote</h3>
                {/* Banner above the list, never instead of it — same rule as
                    the promotions and events tabs. */}
                {venueListErrors.incomingFlocks && (
                  <div style={{ padding: '10px', marginBottom: '8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
                    <BirdNote
                      layout="row"
                      size={48}
                      bird={BIRDIE}
                      body="We couldn't load the flocks with you in their vote."
                      action={<button className="hit44" onClick={retryRead(loadIncomingFlocks)} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                    />
                  </div>
                )}
                {/* A plan refusal, which is not a failure. The feed is free on
                    every plan and its route carries no gate, so this renders
                    only if a server refuses it anyway; without it that answer
                    would leave the card blank. It names no plan, because no
                    plan is supposed to lack the feed. No "Try again": the
                    server would refuse the retry identically, so the control
                    offered is the one that can work. */}
                {venueListErrors.incomingFlocksLocked && (
                  <div style={{ padding: '10px', marginBottom: '8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px' }}>Your plan does not include this list.</p>
                    {(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && !native && <button className="hit44" onClick={() => setShowUpgradeModal(true)} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: '#2d5a87', color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>See plans</button>}
                  </div>
                )}
                {incomingFlocks.length > 0 ? incomingFlocks.map(flock => (
                  <div key={flock.id} style={{ padding: '10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>{flock.title || flock.name}</h4>
                        {/* The row carries event_time (routes/venueDashboard.js selects
                            id, event_time, status, member_count and writes title from the
                            count). */}
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0' }}>{incomingWhen(flock.event_time) || memberCountLabel(flock)}</p>
                      </div>
                      {/* The feed sends a confirmed plan only to the venue it is locked
                          in at (routes/venueDashboard.js), so 'confirmed' here means
                          coming here. */}
                      <span style={{ padding: '4px 8px', borderRadius: 'var(--r-md)', backgroundColor: flock.status === 'confirmed' ? 'var(--accent-purple-bg)' : 'var(--accent-amber-bg)', color: flock.status === 'confirmed' ? 'var(--accent-purple-text)' : 'var(--accent-amber-text)', fontSize: 'var(--t-meta)', fontWeight: '500', flexShrink: 0 }}>
                        {flock.status === 'confirmed' ? 'Confirmed' : 'Considering you'}
                      </span>
                    </div>
                  </div>
                )) : (
                  // Cobalt Birdie on the genuine-empty: this card is about Flock users,
                  // and he is their bird.
                  (venueListErrors.incomingFlocks || venueListErrors.incomingFlocksLocked) ? null : !venueListLoaded.incomingFlocks ? (
                    <OwnerListSkeleton kind="flock" label="Loading the flocks voting on you." />
                  ) : venueListErrors.incomingFlocksUnverified ? (
                    <div style={{ padding: '14px 4px 8px' }}>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>This feed turns on once your venue is verified.</p>
                      {renderVerificationAsk()}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '14px 0 4px' }}>
                      <BirdieStill size={84} />
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', textAlign: 'center', margin: 0, padding: '10px 0 12px' }}>No flock has you in its vote yet</p>
                    </div>
                  )
                )}
              </div>
              );

              const eventsCard = (
              <div key="events" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: venueNotVerified ? '0 0 4px' : '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.calendar(colors.navy, 14)} Your events ({venueEventsList.length})</h3>
                {/* An unverified venue is told what it is waiting on, once above the
                    list: its rows carry no status line of their own (EVENT_STATUS_LINE
                    leaves 'unverified' out). */}
                {venueNotVerified && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.5 }}>
                    Your events show on your venue page in Flock once your venue is verified.
                  </p>
                )}
                {/* Banner, not a replacement for the list — same reasoning as
                    the promotions tab above. */}
                {venueListErrors.events && (
                  <div style={{ padding: '10px', marginBottom: '8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
                    <BirdNote
                      layout="row"
                      size={48}
                      bird={WARM_BIRD}
                      body="We couldn't load your events. Nothing has been deleted."
                      action={<button className="hit44" onClick={retryRead(loadVenueEvents)} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                    />
                  </div>
                )}
                {venueEventsList.length === 0 ? (
                  // Same rule as the promotions list above it.
                  venueListErrors.events ? null : !venueListLoaded.events ? (
                    <OwnerListSkeleton kind="event" label="Loading your events." />
                  ) : (
                    // Plain, with no cheer: the button above is how to make one.
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', textAlign: 'center', padding: '20px' }}>No events yet.</p>
                  )
                ) : venueEventsList.map(event => {
                  const hidden = isModerationHidden(event);
                  // A taken-down event's notice is ModerationHiddenNotice below.
                  const statusLine = hidden ? null : (EVENT_STATUS_LINE[event.public_status] || null);
                  const when = event.weekly ? weeklyWhenLine(event.date, event.time) : eventWhenLine(event.date, event.time, undefined, words);
                  return (
                  <div key={event.id} style={{ padding: '10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0, overflowWrap: 'anywhere' }}>{event.title}</h4>
                        {when ? <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0' }}>{when}</p> : null}
                        {event.capacity ? <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0 }}>Capacity {event.capacity}</p> : null}
                        {statusLine ? (
                          <p data-status={event.public_status} style={{ fontSize: 'var(--t-meta)', fontWeight: event.public_status === 'shown' ? '600' : '500', color: event.public_status === 'shown' ? colors.steel : 'var(--text-tertiary)', margin: '4px 0 0', lineHeight: 1.4 }}>{statusLine}</p>
                        ) : null}
                      </div>
                      <div style={{ display: 'flex', gap: '18px' }}>
                        {/* Same rule as the promotions list: PUT /events/:id answers 409
                            CONTENT_HIDDEN on a taken-down event, so an Edit button on one
                            cannot succeed and does not render. */}
                        {!hidden && (
                          <button aria-label={event.title ? `Edit ${event.title}` : 'Edit this event'} className="hit44" onClick={() => openEventModal(event)} style={{ padding: '6px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer' }}>{Icons.edit(colors.navy, 14)}</button>
                        )}
                        <BusyButton aria-label={event.title ? `Delete ${event.title}` : 'Delete this event'} className="hit44" ask={() => confirmDelete('event', event.title)} onPress={() => deleteEvent(event.id)} style={{ padding: '6px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer' }}>{Icons.trash(colors.red, 14)}</BusyButton>
                      </div>
                    </div>
                    {hidden && <ModerationHiddenNotice kind="event" />}
                  </div>
                  );
                })}
              </div>
              );

            return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <button className="hit44 glass-btn glass-navy" onClick={() => openEventModal()} style={{ width: '100%', padding: '14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                {Icons.plus('white', 18)} Create event
              </button>
              {/* The list with something in it comes first; with both, the flocks. */}
              {venueEventsList.length > 0 && incomingFlocks.length === 0 ? [eventsCard, flocksCard] : [flocksCard, eventsCard]}
            </div>
            );
          })()}

          {/* REVIEWS TAB */}
          {venueTab === 'reviews' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* Above the rating card and the list, not instead of either, so
                  a partial load still shows what it has. */}
              {venueListErrors.reviews && (
                <div style={{ padding: '10px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-tertiary)' }}>
                  <BirdNote
                    layout="row"
                    size={48}
                    bird={BIRDIE}
                    body="We couldn't load your reviews. Nothing has been deleted."
                    action={<button className="hit44" onClick={retryRead(loadVenueReviews)} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                  />
                </div>
              )}
              {/* Rating Overview */}
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                {reviewStats && reviewStats.total > 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{ textAlign: 'center' }}>
                      <p style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: 0 }}>{reviewStats.average}</p>
                      {/* role="img" on the row carries it once; the glyphs stay
                          decorative rather than announcing "star star star star star". */}
                      <div role="img" aria-label={`${reviewStats.average} out of 5 stars`} style={{ display: 'flex', gap: '2px', justifyContent: 'center', margin: '4px 0' }}>
                        {[1, 2, 3, 4, 5].map(s => <React.Fragment key={s}>{s <= Math.round(reviewStats.average) ? Icons.starFilled(colors.amber, 14) : Icons.star('var(--star-empty)', 14)}</React.Fragment>)}
                      </div>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{reviewStats.total} review{reviewStats.total !== 1 ? 's' : ''}</p>
                    </div>
                    <div style={{ flex: 1 }}>
                      {[5, 4, 3, 2, 1].map(rating => (
                        <div key={rating} style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', width: '12px' }}>{rating}</span>
                          <div style={{ flex: 1, height: '6px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '3px', overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${reviewStats.total > 0 ? (reviewStats.distribution[rating - 1] / reviewStats.total * 100) : 0}%`, backgroundColor: colors.amber, borderRadius: '3px' }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  // Same rule as the other tabs: the failed read suppresses the
                  // sentence, not the card. "No reviews yet" over a read that
                  // never landed is the venue owner's version of being told
                  // their content is gone.
                  venueListErrors.reviews ? (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0, textAlign: 'center', padding: '12px 0' }}>Ratings unavailable right now.</p>
                  ) : !venueReviewsData.loaded ? (
                    // Drawn as the card it is about to be, with no figure in it.
                    <ReviewStatsSkeleton />
                  ) : (
                    // Warm bird on the true-empty only.
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '10px 0 2px' }}>
                      <BirdieStill bird={WARM_BIRD} size={84} />
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, textAlign: 'center', padding: '10px 0 10px' }}>No reviews yet. Reviews from Flock users will appear here.</p>
                    </div>
                  )
                )}
              </div>

              {/* Said once, above the list, instead of failed once per row. */}
              {reviews.length > 0 && venueNotVerified && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                    {venueVerificationPending || verificationRequestNote
                      ? 'Replies go live once your venue is verified. We confirm ownership by hand, and your request is in.'
                      : 'Replies go live once your venue is verified. A reply is published as the business, so we confirm you own it first.'}
                  </p>
                  {renderVerificationAsk()}
                </div>
              )}

              {/* Reviews List */}
              {reviews.length > 0 && (
                <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                  <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 10px' }}>Recent reviews</h3>
                  {reviews.map(review => (
                    <div key={review.id} style={{ padding: '10px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)', marginBottom: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                            {review.user.charAt(0)}
                          </div>
                          <div>
                            <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0 }}>{review.user}</p>
                            <div role="img" aria-label={`${review.rating} out of 5 stars`} style={{ display: 'flex', gap: '1px' }}>
                              {[1, 2, 3, 4, 5].map(s => <React.Fragment key={s}>{s <= review.rating ? Icons.starFilled(colors.amber, 12) : Icons.star('var(--star-empty)', 12)}</React.Fragment>)}
                            </div>
                          </div>
                        </div>
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{review.date}</span>
                      </div>
                      <p className="selectable" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: '1.4' }}>{review.text}</p>
                      {review.reply && (
                        <div style={{ marginTop: '8px', padding: '8px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-default)' }}>
                          <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel, margin: '0 0 2px' }}>{review.replyRemoved ? 'Your removed reply' : review.replyRetired ? 'Your earlier reply' : 'Owner reply'}</p>
                          <p className="selectable" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{review.reply}</p>
                          {review.replyRemoved ? (
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '6px 0 0', lineHeight: 1.4 }}>A moderator took this reply off your card after a report. Reply again to post a new one.</p>
                          ) : review.replyRetired && (
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '6px 0 0', lineHeight: 1.4 }}>The review was edited after this, so it is off your card. Reply again to publish a new one.</p>
                          )}
                        </div>
                      )}
                      {!review.replied && venueIsVerified && replyingToReview !== review.id && (
                        <button className="hit44 glass-btn glass-secondary" onClick={() => { setReplyingToReview(review.id); setReplyText(''); }} style={{ marginTop: '8px', padding: '6px 10px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.navy}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>
                          Reply
                        </button>
                      )}
                      {replyingToReview === review.id && (
                        <div style={{ marginTop: '8px', display: 'flex', gap: '6px' }}>
                          <SearchInputLocal aria-label="Your reply" initialValue={replyText} onCommit={setReplyText} placeholder="Write your reply..." autoFocus style={{ flex: 1, padding: '6px 10px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-meta)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)' }} />
                          <BusyButton className="hit44 glass-btn glass-navy" onPress={() => handleReplyToReview(review.id)} busyLabel="Sending" style={{ padding: '6px 12px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: colors.navy, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Send</BusyButton>
                          <button className="hit44 glass-btn glass-secondary" onClick={() => setReplyingToReview(null)} style={{ padding: '6px 8px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Cancel</button>
                        </div>
                      )}
                      {/* The reply itself renders just above, which is the stronger
                          signal anyway. */}
                    </div>
                  ))}
                  {venueReviewsData.hasMore && (
                    <button
                      className="hit44 glass-btn glass-secondary"
                      disabled={!!venueReviewsData.loadingOlder}
                      onClick={async () => {
                        const ok = await loadOlderVenueReviews(venueReviewsData.nextBefore);
                        if (!ok) showToast('Could not load older reviews. Try again.', 'error');
                      }}
                      style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', marginTop: '4px' }}
                    >
                      {venueReviewsData.loadingOlder ? 'Loading older reviews' : 'Show older reviews'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SETTINGS TAB */}
          {venueTab === 'settings' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {!profileReady && !detailsFailed && (
                <div aria-hidden="true">
                  <div className="skeleton" style={{ height: '90px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />
                  <div className="skeleton" style={{ height: '220px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />
                  <div className="skeleton" style={{ height: '120px', borderRadius: 'var(--r-md)' }} />
                </div>
              )}
              {profileReady && (<>
              {/* VERIFICATION, and the reason it lives on this tab. */}
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.shield(colors.navy, 14)} Verification</h3>
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy, margin: '0 0 2px' }}>
                  {venueIsVerified ? 'Verified' : venueVerificationPending ? `Requested ${reviewWhen(venueProfile.verification_requested_at)}`.trim() : 'Not verified yet'}
                </p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                  {verificationLine({
                    verified: venueIsVerified,
                    pending: !!(venueVerificationPending || verificationRequestNote),
                    onRoost,
                  })}
                </p>
                {renderVerificationAsk()}
              </div>

              {/* Venue Info */}
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                  <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.building(colors.navy, 14)} Venue Information</h3>
                  {!editingVenueInfo ? (
                    <button className="hit44" onClick={() => setEditingVenueInfo(true)} style={{ padding: '4px 8px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--icon-bg)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>Edit</button>
                  ) : (
                    <BusyButton className="hit44" busyLabel="Saving" onPress={async () => {
                      // The editor stays open with the owner's text now, and the toast is
                      // the server's own sentence.
                      try {
                        const saved = await updateVenueProfile({ businessName: venueInfo.name, location: venueInfo.address, phone: venueInfo.phone });
                        setVenueProfile((prev) => mergeSavedProfile(prev, saved));
                        clearAdvisorCards();
                        setEditingVenueInfo(false);
                      } catch (e) {
                        showToast(userMessage(e, "Those details didn't save. Try again."), 'error');
                      }
                    }} style={{ padding: '4px 8px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: colors.steel, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>Save</BusyButton>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }} htmlFor="venue-info-name">Venue Name</label>
                    <SearchInputLocal id="venue-info-name" type="text" initialValue={venueInfo.name} onCommit={(v) => setVenueInfo(prev => ({ ...prev, name: v }))} disabled={!editingVenueInfo} style={{ width: '100%', padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${editingVenueInfo ? colors.navy : colors.creamDark}`, fontSize: 'var(--t-meta)', boxSizing: 'border-box', backgroundColor: editingVenueInfo ? 'var(--bg-card-solid)' : 'var(--bg-tertiary)', color: 'var(--text-primary)' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }} htmlFor="venue-info-address">Address</label>
                    <SearchInputLocal id="venue-info-address" type="text" initialValue={venueInfo.address} onCommit={(v) => setVenueInfo(prev => ({ ...prev, address: v }))} disabled={!editingVenueInfo} style={{ width: '100%', padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${editingVenueInfo ? colors.navy : colors.creamDark}`, fontSize: 'var(--t-meta)', boxSizing: 'border-box', backgroundColor: editingVenueInfo ? 'var(--bg-card-solid)' : 'var(--bg-tertiary)', color: 'var(--text-primary)' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }} htmlFor="venue-info-phone">Phone</label>
                    <SearchInputLocal id="venue-info-phone" type="text" initialValue={venueInfo.phone} onCommit={(v) => setVenueInfo(prev => ({ ...prev, phone: v }))} disabled={!editingVenueInfo} style={{ width: '100%', padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${editingVenueInfo ? colors.navy : colors.creamDark}`, fontSize: 'var(--t-meta)', boxSizing: 'border-box', backgroundColor: editingVenueInfo ? 'var(--bg-card-solid)' : 'var(--bg-tertiary)', color: 'var(--text-primary)' }} />
                  </div>
                </div>
              </div>

              {/* Operating Hours */}
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.clock(colors.navy, 14)} Operating Hours</h3>
                {operatingHours.length > 0 ? operatingHours.map((slot, i) => (
                  // "+ Add Hours" in the editor appends { days: '', open: '', close: ''
                  // }, so two added rows both key on the empty string and React collides
                  // them.
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: i < operatingHours.length - 1 ? `1px solid ${colors.cream}` : 'none' }}>
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>{slot.days}</span>
                    <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{slot.close ? `${slot.open} - ${slot.close}` : slot.open}</span>
                  </div>
                )) : (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0', fontStyle: 'italic' }}>No hours set. Tap Edit Hours to add</p>
                )}
                <button className="hit44" onClick={openHoursEditor} style={{ marginTop: '8px', width: '100%', padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>
                  Edit Hours
                </button>
              </div>

              {/* About your venue Everything the onboarding form asks after the Google
                  Places pick, editable for the rest of the venue's life. */}
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: venueIntakeDraft ? '10px' : 0 }}>
                  <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.building(colors.navy, 14)} About Your Venue</h3>
                  {!venueIntakeDraft ? (
                    <button className="hit44" onClick={() => setVenueIntakeDraft(venueProfileToIntake(venueProfile))} style={{ padding: '4px 8px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'var(--icon-bg)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>Edit</button>
                  ) : (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button className="hit44" onClick={() => setVenueIntakeDraft(null)} disabled={savingVenueIntake} style={{ padding: '4px 8px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>Cancel</button>
                      <button className="hit44" disabled={savingVenueIntake || !venueTimesReadable(venueIntakeDraft)} onClick={async () => {
                        // The editor stays open on failure with every answer still in it,
                        // and the toast is the server's own sentence.
                        setSavingVenueIntake(true);
                        try {
                          const saved = await updateVenueProfile(venueIntakeDraft);
                          setVenueProfile((prev) => mergeSavedProfile(prev, saved));
                          clearAdvisorCards();
                          setVenueIntakeDraft(null);
                          showToast('Saved.', 'success');
                        } catch (e) {
                          showToast(userMessage(e, "That didn't save. Try again."), 'error');
                        } finally {
                          setSavingVenueIntake(false);
                        }
                      }} style={{ padding: '4px 8px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: colors.steel, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500', cursor: savingVenueIntake ? 'wait' : venueTimesReadable(venueIntakeDraft) ? 'pointer' : 'not-allowed', opacity: savingVenueIntake || !venueTimesReadable(venueIntakeDraft) ? 0.6 : 1 }}>{savingVenueIntake ? 'Saving' : 'Save'}</button>
                    </div>
                  )}
                </div>

                {venueIntakeDraft && (
                  <div>
                    {renderVenueField({ dark: false, label: 'Type of venue', children: renderVenueChips({ dark: false, label: 'Category', options: venueCategories.map(c => ({ value: c, label: c })), value: venueIntakeDraft.category, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, category: v })) }) })}
                    {/* Save reads the draft from App.js on the tap, and the boxes publish
                        anything pending on pointerdown, so the tap cannot save a sentence
                        one letter short. */}
                    {renderVenueField({ dark: false, label: 'Description', children: (
                      <SearchInputLocal as="textarea" aria-label="Venue description" maxLength={2000} rows={3} initialValue={venueIntakeDraft.description} onCommit={(v) => setVenueIntakeDraft(d => ({ ...d, description: v }))} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-body)', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', resize: 'none', fontFamily: 'inherit' }} />
                    ) })}
                    {renderVenueField({ dark: false, label: 'Goals', children: renderVenueChips({ dark: false, label: 'Goals', options: venueGoals.map(g => ({ value: g, label: venueGoalLabel(g, venueIntakeDraft.category) })), value: venueIntakeDraft.goals, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, goals: v })), multi: true }) })}

                    {renderVenueField({ dark: false, label: intakeWords.capacity, children: renderVenueNumber({ dark: false, value: venueIntakeDraft.capacity, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, capacity: v })), min: 1, max: 20000, placeholder: 'e.g. 220', ariaLabel: 'Capacity', suffix: 'people' }) })}
                    {venueSeatingAsks(venueIntakeDraft).service && renderVenueField({ dark: false, label: 'How people are served', children: renderVenueChips({ dark: false, label: 'Service style', options: venueServiceStyles, value: venueIntakeDraft.serviceStyle, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, serviceStyle: v })) }) })}
                    {venueSeatingAsks(venueIntakeDraft).outdoor && renderVenueField({ dark: false, label: 'Outdoor seating', children: renderVenueChips({
                      dark: false, label: 'Outdoor seating',
                      options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
                      value: venueIntakeDraft.hasOutdoorSeating === true ? 'yes' : venueIntakeDraft.hasOutdoorSeating === false ? 'no' : '',
                      onChange: (v) => setVenueIntakeDraft(d => ({ ...d, hasOutdoorSeating: v === 'yes' ? true : v === 'no' ? false : null })),
                    }) })}

                    {renderVenueField({ dark: false, label: 'Bookings', children: renderVenueChips({ dark: false, label: 'Reservation policy', options: venueReservationPolicies, value: venueIntakeDraft.reservationPolicy, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, reservationPolicy: v })) }) })}
                    {renderVenueField({ dark: false, label: 'Biggest group you will take without a booking', children: renderVenueNumber({ dark: false, value: venueIntakeDraft.largestWalkinGroup, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, largestWalkinGroup: v })), min: 1, max: 200, placeholder: 'e.g. 6', ariaLabel: 'Largest walk-in group', suffix: 'people' }) })}
                    {renderVenueField({ dark: false, label: intakeWords.dwell, children: renderVenueNumber({ dark: false, value: venueIntakeDraft.typicalDwellMinutes, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, typicalDwellMinutes: v })), min: 10, max: 600, placeholder: 'e.g. 90', ariaLabel: 'Typical visit length in minutes', suffix: 'minutes' }) })}
                    {renderVenueField({ dark: false, label: intakeWords.spend, children: renderVenueNumber({ dark: false, value: venueIntakeDraft.typicalSpendPerPerson, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, typicalSpendPerPerson: v })), min: 1, max: 1000, placeholder: 'e.g. 35', ariaLabel: 'Typical spend per person in dollars', suffix: 'dollars' }) })}

                    {venueClosingAsks(venueIntakeDraft).kitchen && renderVenueField({ dark: false, label: 'Kitchen stops taking orders at', children: renderVenueTime({ dark: false, value: venueIntakeDraft.kitchenLastOrder, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, kitchenLastOrder: v })), ariaLabel: 'Kitchen last order' }) })}
                    {venueClosingAsks(venueIntakeDraft).lastCall && renderVenueField({ dark: false, label: 'Last call at', children: renderVenueTime({ dark: false, value: venueIntakeDraft.lastCall, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, lastCall: v })), ariaLabel: 'Last call' }) })}
                    {renderVenueField({ dark: false, label: 'Ages you allow', children: renderVenueChips({ dark: false, label: 'Age policy', options: venueAgePolicies, value: venueIntakeDraft.agePolicy, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, agePolicy: v, ageRestrictedAfter: v === 'all_ages' ? '' : d.ageRestrictedAfter })) }) })}
                    {venueIntakeDraft.agePolicy && venueIntakeDraft.agePolicy !== 'all_ages' && renderVenueField({ dark: false, label: 'From what time', children: renderVenueTime({ dark: false, value: venueIntakeDraft.ageRestrictedAfter, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, ageRestrictedAfter: v })), ariaLabel: 'Age restriction start time' }) })}

                    {renderVenueField({ dark: false, label: intakeWords.eventDays, children: renderVenueChips({ dark: false, label: intakeWords.eventDaysShort, options: venueWeekdays, value: venueIntakeDraft.eventNights, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, eventNights: v })), multi: true }) })}
                    {renderVenueField({ dark: false, label: intakeWords.eventNote, children: (
                      <SearchInputLocal aria-label={intakeWords.eventNote} maxLength={120} initialValue={venueIntakeDraft.eventNote} onCommit={(v) => setVenueIntakeDraft(d => ({ ...d, eventNote: v }))} placeholder={intakeWords.eventNoteExample} autoComplete="off" data-lpignore="true" data-form-type="other" style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-body)', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)' }} />
                    ) })}
                    {renderVenueField({ dark: false, label: intakeWords.busyDays, children: renderVenueChips({ dark: false, label: intakeWords.busyDaysShort, options: venueWeekdays, value: venueIntakeDraft.ownerBusyNights, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, ownerBusyNights: v })), multi: true }) })}
                    {renderVenueField({ dark: false, label: intakeWords.targetDay, children: renderVenueChips({ dark: false, label: intakeWords.targetDayShort, options: venueWeekdays, value: venueIntakeDraft.targetNight, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, targetNight: v })) }) })}

                    {renderVenueField({ dark: false, label: `Within a short walk (pick up to ${VENUE_MAX_ANCHORS})`, children: renderVenueChips({ dark: false, label: 'Nearby anchors', options: venueAnchorTypes, value: venueIntakeDraft.anchorTypes, onChange: (v) => setVenueIntakeDraft(d => ({ ...d, anchorTypes: v })), multi: true, max: VENUE_MAX_ANCHORS }) })}
                    {venueIntakeDraft.anchorTypes.length > 0 && renderVenueField({ dark: false, label: 'Name it', children: (
                      <SearchInputLocal aria-label="Nearby anchor detail" maxLength={200} initialValue={venueIntakeDraft.anchorNote} onCommit={(v) => setVenueIntakeDraft(d => ({ ...d, anchorNote: v }))} placeholder="e.g. Across from the arena" autoComplete="off" data-lpignore="true" data-form-type="other" style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-body)', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)' }} />
                    ) })}

                    {renderVenueField({ dark: false, label: 'Anything a stranger would not guess', children: (
                      <SearchInputLocal as="textarea" aria-label="What a stranger would not guess" maxLength={1000} rows={4} initialValue={venueIntakeDraft.quirks} onCommit={(v) => setVenueIntakeDraft(d => ({ ...d, quirks: v }))} placeholder="e.g. Parking fills by seven." style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-body)', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', resize: 'none', fontFamily: 'inherit' }} />
                    ) })}
                  </div>
                )}
              </div>

              </>)}

              {/* This is that switch, and only that switch. */}
              {weeklyDigestOffered({
                digestEnabled: venueProfile?.digest_enabled,
                verified: venueIsVerified,
                onRoost,
                hasListing: !!venueProfile?.google_place_id,
              }) && (
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                {/* One name, "the Monday email", here, in the toast, the email's footer, the
                    unsubscribe pages, the Terms and the Privacy Policy, so an owner can tell it
                    from the This Week card. */}
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.mail ? Icons.mail(colors.navy, 14) : null} Monday email</h3>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                  <SavingCheckbox
                    aria-label="Monday email"
                    checked={venueProfile?.notification_prefs?.weekly === true}
                    onSave={async (weekly) => {
                      try {
                        const saved = await updateVenueProfile({ notificationPrefs: { weekly } });
                        setVenueProfile((prev) => mergeSavedProfile(prev, saved));
                        showToast(weekly ? 'Monday email on. The first one comes Monday morning.' : 'Monday email off.');
                      } catch (err) {
                        showToast(userMessage(err, 'Could not save that. Try again.'), 'error');
                      }
                    }}
                    style={{ marginTop: '2px', width: '18px', height: '18px', flexShrink: 0 }}
                  />
                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>{WEEKLY_DIGEST_DESCRIPTION}</span>
                </label>
              </div>
              )}

              {/* `!== false`, not `=== true`, because the server's default is on. */}
              {ownerTablesSeen && ownerVenuePlaceId && (
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.users ? Icons.users(colors.navy, 14) : null} Tables</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {!ownerTablesLocked && can.analytics && tierKnown && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                    <SavingCheckbox
                      aria-label="Table alerts"
                      checked={venueProfile?.notification_prefs?.tables !== false}
                      onSave={async (tables) => {
                        try {
                          const saved = await updateVenueProfile({ notificationPrefs: { tables } });
                          setVenueProfile((prev) => mergeSavedProfile(prev, saved));
                          showToast(tables ? 'Table alerts on.' : 'Table alerts off.');
                        } catch (err) {
                          showToast(userMessage(err, 'Could not save that. Try again.'), 'error');
                        }
                      }}
                      style={{ marginTop: '2px', width: '18px', height: '18px', flexShrink: 0 }}
                    />
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)', lineHeight: 1.5, minWidth: 0 }}>Table alerts</span>
                  </label>
                  )}
                  {ownerTableSettings === undefined && (
                    <div aria-hidden="true" data-testid="tables-settings-loading" className="skeleton" style={{ height: '44px', borderRadius: 'var(--r-sm)' }} />
                  )}
                  {ownerTableSettings === null && (
                    <div>
                      <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Couldn't load whether your tables show in the Flock app.</p>
                      <button type="button" className="hit44" onClick={retryOwnerTableSettings} style={{ marginTop: '8px', minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                    </div>
                  )}
                  {ownerTableSettings && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                    <SavingCheckbox
                      aria-label="Show tables in the Flock app"
                      checked={ownerTableSettings.show_in_app !== false}
                      onSave={async (show_in_app) => {
                        try {
                          const saved = await updateSensorTableSettings(ownerVenuePlaceId, { show_in_app });
                          setOwnerTableSettings((prev) => tableSettingsFrom(saved) || { ...(prev || {}), show_in_app });
                          showToast(show_in_app ? 'Tables shown in the Flock app.' : 'Tables hidden in the Flock app.');
                        } catch (err) {
                          showToast(userMessage(err, 'Could not save that. Try again.'), 'error');
                        }
                      }}
                      style={{ marginTop: '2px', width: '18px', height: '18px', flexShrink: 0 }}
                    />
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)', lineHeight: 1.5, minWidth: 0 }}>Show tables in the Flock app</span>
                  </label>
                  )}
                </div>
              </div>
              )}

              {/* Only the alerts something sends are offered here: the weekly summary and table
                  alerts. */}

              {/* Subscription. */}
              {/* Not in a build that does not sell on the web at all
                  (REACT_APP_PURCHASES off, or iap, the App Store one). */}
              {(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && (
              tierKnown && <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.creditCard(colors.navy, 14)} Subscription</h3>
                {/* Billing off: every feature is on and nothing is a plan the
                    owner holds, so "Pro Plan / Set by us / No end date" with a
                    cancel button was a statement about a subscription nobody
                    had signed. One sentence. */}
                {!venueBillingOn && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Every feature is on while venue plans are being set up. Nothing is charged, and we will email you before anything is.</p>
                )}
                {venueBillingOn && (<>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', padding: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-sm)' }}>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0 }}>{tierBadge[venueData.tier].label} Plan</p>
                    {/* How the plan is billed, not how often: neither the profile nor
                        /api/venue-billing/status says which plan was chosen, so the line names
                        Stripe and leaves the rest to Manage billing. A paid plan with no Stripe
                        behind it was agreed in writing (Terms 9.6). Inside the notice window the
                        line says a charge is coming (roostNoticeLine). */}
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>
                      {venueTier === 'free'
                        ? 'No charge. Your listing, your hours, your replies.'
                        : venueProfile?.tier_notice_window === true
                          ? <VenueBillingStatus>{({ status }) => roostNoticeLine(venueProfile, runningRoostPlan(venueProfile, status))}</VenueBillingStatus>
                        : venueTierReason === 'paid'
                          ? (venueTierSource === 'stripe'
                            ? <VenueBillingStatus>{({ status }) => withSupportAddress(stripePlanLines(runningRoostPlan(venueProfile, status), { native: isNativeShell() }).line)}</VenueBillingStatus>
                            : 'Billed as agreed with us.')
                          : venueTierReason === 'founding_comp'
                            ? 'Comped as a founding venue. Nothing is being charged.'
                            : venueTierSource || venueTierReason
                              ? 'Given to you by us. Nothing is being charged.'
                              : 'Set by us.'}
                    </p>
                    {/* When it ends, said plainly and once. */}
                    {venueTier !== 'free' && (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>
                        <VenueBillingStatus>{({ status }) => roostPlanDateLine({ profile: venueProfile, plan: runningRoostPlan(venueProfile, status), endsAt: venueTierEndsAt })}</VenueBillingStatus>
                      </p>
                    )}
                  </div>
                  {/* The plan held is said inside the app too; the way to another one is not
                      (`native`). In the notice window the plan already reads Roost, so the button
                      stays: it is the only way to the plans for a venue that must buy Roost before
                      the window closes. */}
                  {(!onRoost || inNoticeWindow) && !native && (
                    <button className="hit44" onClick={() => setShowUpgradeModal(true)} style={{ padding: '6px 12px', borderRadius: 'var(--r-xs)', border: 'none', background: '#2d5a87', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', flexShrink: 0 }}>
                      {onRoost ? 'See plans' : 'Upgrade'}
                    </button>
                  )}
                </div>

                {/* Cancelling has to be as easy as signing up (California's Automatic Renewal Law).
                    A plan bought through Stripe is cancelled from Manage billing, so the line under
                    the buttons sends the owner there (Terms 9.6, /api/venue-billing/status). A plan
                    set up by hand changes by email, the way it was set up. */}
                {venueTier !== 'free' && venueProfile?.tier_notice_window !== true && (
                  <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--divider)' }}>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <VenueBillingStatus>
                        {({ status }) => (!native && venueTierSource === 'stripe' && status?.canManage ? (
                          <BusyButton className="hit44" busyLabel="Opening billing…" onPress={async () => {
                            try {
                              const { url } = await openVenuePortal();
                              // Held through the redirect, so it does not read
                              // as idle while the page goes.
                              if (url) { window.location.assign(url); return true; }
                              showToast("Billing didn't open. Try again.", 'error');
                            } catch (err) {
                              showToast(userMessage(err, "Billing didn't open. Try again."), 'error');
                            }
                            return false;
                          }} style={{ flex: '1 1 150px', minWidth: 0, padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                            Change or cancel this plan
                          </BusyButton>
                        ) : (
                          <button className="hit44" onClick={() => {
                            const subject = encodeURIComponent('Flock venue plan: change or cancel');
                            const body = encodeURIComponent(
                              `Business: ${venueProfile?.business_name || ''}\nCurrent plan: ${tierBadge[venueData.tier].label}\nWhat I want: (change plan / cancel)\n`
                            );
                            try { window.location.href = `mailto:${VENUE_SALES_EMAIL}?subject=${subject}&body=${body}`; } catch { /* address is printed below */ }
                          }} style={{ flex: '1 1 150px', minWidth: 0, padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                            Change or cancel this plan
                          </button>
                        ))}
                      </VenueBillingStatus>
                      {!native && (
                      <button className="hit44" onClick={() => setShowUpgradeModal(true)} style={{ flex: '1 1 130px', minWidth: 0, padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                        See plans and pricing
                      </button>
                      )}
                    </div>
                    <VenueBillingStatus>
                      {({ status }) => (
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: 1.5 }}>
                          {!native && venueTierSource === 'stripe' && status?.canManage
                            ? <>Change or cancel this plan opens Manage billing, where you can cancel in a few clicks with no email. You can also write to {VENUE_SALES_EMAIL} and we will cancel it for you.</>
                            : !native && venueTierSource !== 'stripe' && status?.checkoutAvailable
                              ? <>We set this plan up for you, so it changes by email. Write to {VENUE_SALES_EMAIL} and we will change or stop it and email you back to confirm.</>
                              : <>There is no switch for this in the app yet, and there is no switch to sign up with either. Write to {VENUE_SALES_EMAIL} and we will change or stop the plan and email you back to confirm.</>}
                        </p>
                      )}
                    </VenueBillingStatus>
                  </div>
                )}
                </>)}
              </div>
              )}

              {/* Danger Zone */}
              <div style={{ backgroundColor: 'var(--accent-red-bg)', borderRadius: 'var(--r-md)', padding: '12px', border: `1px solid var(--accent-red-text)22` }}>
                <h3 style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.redText, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>{Icons.alertCircle(colors.red, 14)} Danger Zone</h3>
                {/* Until deactivation is built, it asks us, the same way the plan buttons
                    do. */}
                <button className="hit44 glass-btn glass-danger" onClick={() => {
                  const subject = encodeURIComponent('Flock venue listing: please deactivate');
                  const body = encodeURIComponent(`Business: ${venueProfile?.business_name || ''}\n`);
                  try { window.location.href = `mailto:${VENUE_SALES_EMAIL}?subject=${subject}&body=${body}`; } catch { /* address is in the line below */ }
                }} style={{ width: '100%', padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.red}`, backgroundColor: 'var(--bg-card-solid)', color: colors.redText, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>
                  Ask us to deactivate this listing
                </button>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: 1.5 }}>
                  Write to {VENUE_SALES_EMAIL} and we will take the listing down.
                </p>
              </div>
            </div>
          )}

          {/* Room for the keyboard, sized by useScrollBoxKeyboard. Last, and
              never given a style here. */}
          <div ref={kbSpacerRef} aria-hidden="true" />
        </div>

        {/* The dialogs sit beside the page's scroll box, not in it, so typing
            in one never scrolls the page behind it. */}
        <>
          {/* Upgrade Modal. Never inside the app, whatever opened it: every
              button that opens it is gone there too (`native` above). */}
          {showUpgradeModal && (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && !native && (
            <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowUpgradeModal(false)} label="Upgrade" />
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '320px', maxHeight: '80%', overflowY: 'auto' }}>
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>Venue plans</h2>

                {/* Free Tier */}
                <div style={{ border: `2px solid ${venueTier === 'free' ? colors.navy : colors.creamDark}`, borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontWeight: '700', color: colors.navy }}>Free</span>
                    <span style={{ fontWeight: '700', color: colors.navy }}>$0/mo</span>
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '16px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
                    {features.free.map(f => <li key={f} style={{ marginBottom: '2px' }}>{f}</li>)}
                  </ul>
                  {venueBillingOn && venueTier === 'free' && <span style={{ display: 'block', textAlign: 'center', fontSize: 'var(--t-meta)', color: colors.steel, fontWeight: '500', marginTop: '8px' }}>Current plan</span>}
                </div>

                {/* Roost, the one paid plan. Named Roost and never "Pro", so an
                    owner cannot confuse it with Flock Pro, the consumer
                    subscription. With Roost on sale on the web its price is
                    Stripe's, from the same status the buttons below read, so
                    the card cannot name a figure checkout does not charge.
                */}
                <div style={{ border: '2px solid #2d5a87', borderRadius: 'var(--r-md)', padding: '12px', marginBottom: '16px', backgroundColor: 'var(--accent-purple-bg)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontWeight: '700', color: 'var(--accent-purple-text)' }}>Roost</span>
                    <span style={{ fontWeight: '700', color: 'var(--accent-purple-text)' }}><VenueBillingStatus>{({ status }) => roostPlanPriceLabel(status) || venuePlanPriceLabel('pro')}</VenueBillingStatus></span>
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '16px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
                    {features.roost.map(f => <li key={f} style={{ marginBottom: '2px' }}>{f}</li>)}
                  </ul>
                  {/* Roost is bought on the web
                      (components/venue/VenueBillingControl.js). */}
                  {venueBillingOn && onRoost ? <><span style={{ display: 'block', textAlign: 'center', fontSize: 'var(--t-meta)', color: 'var(--accent-purple-text)', fontWeight: '500', marginTop: '8px' }}>Current plan</span><VenueBillingControl current /></> : <VenueBillingControl fallback={<button className="hit44" onClick={() => requestTierUpgrade('Roost')} style={{ width: '100%', padding: '8px', borderRadius: 'var(--r-sm)', border: 'none', background: '#2d5a87', color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', marginTop: '8px' }}>Email us about Roost</button>} />}
                </div>

                {/* The other axis, said once rather than in three lists. */}
                {venueNotVerified && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', textAlign: 'center', lineHeight: 1.5 }}>
                    Replies to reviews, your live number, deals on your card, the groups feed and your forecast all need a verified venue, on every plan. Settings has the request.
                  </p>
                )}
                {/* While plans are set up by hand, the address is printed as text too, so
                    a device with no mail app can still act on the Email us button above. */}
                <VenueBillingStatus>
                  {({ status }) => (status?.checkoutAvailable ? null : (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', textAlign: 'center', lineHeight: 1.5 }}>
                      Plans are set up by hand right now. Write to {VENUE_SALES_EMAIL} and we will get you moved over.
                    </p>
                  ))}
                </VenueBillingStatus>

                <button className="hit44" onClick={() => setShowUpgradeModal(false)} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '500', cursor: 'pointer' }}>Close</button>
              </div>
            </div>
          )}

          {/* The server only stores photo URLs this app mints (the /api/venues/photo
              proxy path), so the choices are the linked listing's own Google photos and
              nothing else. */}
          {venueLogoPicker && (
            <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
              <DialogBehavior onClose={() => setVenueLogoPicker(null)} label="Venue logo" />
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '320px', maxHeight: '80%', overflowY: 'auto' }}>
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>Venue logo</h2>
                {/* The photos' own grid while they load, four grey tiles at the tiles'
                    size, rather than a spinner over an empty sheet. */}
                {venueLogoPicker === 'loading' && (
                  <>
                    <p className="sr-only" role="status">Loading photos</p>
                    <div aria-busy="true" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '16px' }}>
                      {[0, 1, 2, 3].map((i) => (
                        <div key={i} aria-hidden="true" className="skeleton" style={{ height: '96px', borderRadius: 'var(--r-md)' }} />
                      ))}
                    </div>
                  </>
                )}
                {venueLogoPicker === 'error' && (
                  <div style={{ textAlign: 'center', padding: '8px 0 16px' }}>
                    <BirdNote
                      size={64}
                      bird={WARM_BIRD}
                      body="Couldn't load your listing's photos."
                      action={<button className="hit44" onClick={() => openVenueLogoPicker()} style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: colors.navy, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                      style={{ padding: '0 0 4px' }}
                    />
                  </div>
                )}
                {typeof venueLogoPicker === 'object' && venueLogoPicker.photos.length === 0 && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 16px', textAlign: 'center', lineHeight: 1.5 }}>
                    Your Google listing has no photos yet. Add some on Google Business Profile and they will show up here.
                  </p>
                )}
                {typeof venueLogoPicker === 'object' && venueLogoPicker.photos.length > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '16px' }}>
                    {venueLogoPicker.photos.map((url, i) => {
                      const credit = usableCredit(creditAt(venueLogoPicker.credits, i));
                      return (
                        <div key={url} style={{ minWidth: 0 }}>
                          <button
                            type="button"
                            className="hit44"
                            onClick={() => handleVenueLogoPick(url)}
                            aria-label={`Use listing photo ${i + 1} as your logo`}
                            style={{ display: 'block', width: '100%', padding: 0, border: 'none', borderRadius: 'var(--r-md)', overflow: 'hidden', cursor: 'pointer', backgroundColor: 'var(--bg-primary)' }}
                          >
                            <img src={url} alt="" loading="lazy" style={{ width: '100%', height: '96px', objectFit: 'cover', display: 'block' }} />
                          </button>
                          {credit && (
                            <div data-testid="logo-photo-credit-row" style={{ height: '44px', display: 'flex', alignItems: 'center', minWidth: 0 }}>
                              <PhotoCredit credit={credit} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <button className="hit44" onClick={() => setVenueLogoPicker(null)} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '500', cursor: 'pointer' }}>Close</button>
              </div>
            </div>
          )}

          {/* Promotion modal, its own component so typing does not re-render the parent. A refused
              save keeps the form open with the text still in it and shows what the server said. */}
          {showPromoModal && (
            <PromoModal
              editing={editingPromo}
              category={venueProfile?.category}
              colors={colors}
              onCancel={closePromoModal}
              onSave={async (form, stillOpen) => {
                if (!form.title.trim()) return;
                try {
                  if (editingPromo) {
                    const updated = await updateVenuePromotion(editingPromo.id, { title: form.title, description: form.desc, timeSlot: form.time, days: form.days });
                    setPromotions(prev => prev.map(p => p.id === editingPromo.id ? updated : p));
                  } else {
                    const created = await createVenuePromotion({ title: form.title, description: form.desc, timeSlot: form.time, days: form.days });
                    setPromotions(prev => [created, ...prev]);
                  }
                } catch (e) {
                  showToast(userMessage(e, "That promotion couldn't be saved. Try again."), 'error');
                  if (e?.code !== 'CONTENT_HIDDEN' || !editingPromo) return;
                  markPromoTakenDown(editingPromo.id);
                }
                if (stillOpen()) closePromoModal();
              }}
            />
          )}

          {showEventModal && (
            <EventModal
              editing={editingEvent}
              category={venueProfile?.category}
              colors={colors}
              onCancel={closeEventModal}
              onSave={async (form, stillOpen) => {
                if (!form.title.trim()) return;
                const toRow = (saved) => ({ id: saved.id, title: saved.title, date: saved.event_date, time: saved.event_time, capacity: saved.capacity, hidden_by_moderation: isModerationHidden(saved), public_status: saved.public_status || null, weekly: saved.repeats_weekly === true });
                try {
                  if (editingEvent) {
                    const updated = await updateVenueEvent(editingEvent.id, { title: form.title, eventDate: form.date, eventTime: form.time, capacity: parseInt(form.capacity) || null, repeatsWeekly: form.weekly });
                    setVenueEventsList(prev => prev.map(e => e.id === editingEvent.id ? toRow(updated) : e));
                  } else {
                    const created = await createVenueEvent({ title: form.title, eventDate: form.date, eventTime: form.time, capacity: parseInt(form.capacity) || null, repeatsWeekly: form.weekly });
                    setVenueEventsList(prev => [toRow(created), ...prev]);
                  }
                } catch (e) {
                  showToast(userMessage(e, "That event couldn't be saved. Try again."), 'error');
                  if (e?.code !== 'CONTENT_HIDDEN' || !editingEvent) return;
                  markEventTakenDown(editingEvent.id);
                }
                if (stillOpen()) closeEventModal();
              }}
            />
          )}

          {/* Hours Modal */}
          {showHoursModal && (
            <div ref={hoursBoxRef} data-kb-scroll="" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', zIndex: 50, padding: '16px', overflowY: 'auto', boxSizing: 'border-box' }}>
            <DialogBehavior onClose={cancelHoursEditor} label="Venue hours" />
              {/* Centred by a wrapper, not by the box: in a flex box the room
                  for the keyboard would be squeezed back to nothing. */}
              <div style={{ minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div data-kb-keep="" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '340px', boxSizing: 'border-box' }}>
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>Edit operating hours</h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {operatingHours.map((slot, index) => (
                    /* Two lines, the days over the times. */
                    <div key={index} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingBottom: '12px', borderBottom: '1px solid var(--border-subtle)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input aria-label={`Days for hours row ${index + 1}`} placeholder="Mon to Fri" value={slot.days} onChange={(e) => setHoursField(index, 'days', e.target.value)} {...hoursBox(index, 'days')} style={hoursInput} />
                        <button aria-label={`Delete hours row ${index + 1}`} className="hit44" onClick={() => { setHoursWrong(null); setOperatingHours(operatingHours.filter((_, i) => i !== index)); }} style={{ flexShrink: 0, padding: '4px', border: 'none', background: 'none', cursor: 'pointer' }}>{Icons.trash(colors.red, 16)}</button>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input aria-label={`Opening time for hours row ${index + 1}`} placeholder={words.opens} value={slot.open} onChange={(e) => setHoursField(index, 'open', e.target.value)} {...hoursBox(index, 'open')} style={hoursInput} />
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>to</span>
                        <input aria-label={`Closing time for hours row ${index + 1}`} placeholder={words.closes} value={slot.close} onChange={(e) => setHoursField(index, 'close', e.target.value)} {...hoursBox(index, 'close')} style={hoursInput} />
                      </div>
                      {hoursWrong && hoursWrong.index === index && (
                        <p role="alert" style={{ fontSize: 'var(--t-meta)', color: colors.redText, margin: 0, lineHeight: 1.4 }}>{hoursWrong.field === 'days' ? 'Say which days, like Mon to Fri.' : VENUE_TIME_HINT}</p>
                      )}
                    </div>
                  ))}
                  <button className="hit44" onClick={() => setOperatingHours([...operatingHours, { days: '', open: '', close: '' }])} style={{ padding: '8px', borderRadius: 'var(--r-xs)', border: `1px dashed ${colors.creamDark}`, backgroundColor: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>+ Add Hours</button>
                  {ownerVenuePlaceId && (
                  <BusyButton className="hit44" busyLabel="Reading Google" onPress={async () => {
                    try {
                      const rows = await loadGoogleHours();
                      if (!rows.length) { showToast('Google has no hours for your listing.', 'error'); return; }
                      await updateVenueProfile({ operatingHours: [] });
                      clearAdvisorCards();
                      setOperatingHours(rows);
                      setShowHoursModal(false);
                      showToast('Following your Google hours.');
                    } catch (e) {
                      showToast(userMessage(e, "Your Google hours didn't load. Try again."), 'error');
                    }
                  }} style={{ padding: '8px', borderRadius: 'var(--r-xs)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer' }}>Use my Google hours</BusyButton>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
                  <button className="hit44" onClick={cancelHoursEditor} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
                  <BusyButton className="hit44" busyLabel="Saving" onPress={async () => {
                    const { rows: filled, wrong } = readHoursRows(operatingHours, hoursBeforeEditRef.current);
                    if (wrong) {
                      setHoursWrong(wrong);
                      const box = hoursBoxRef.current && hoursBoxRef.current.querySelector(`[data-hours="${wrong.index}-${wrong.field}"]`);
                      if (box) box.focus();
                      return;
                    }
                    try {
                      // Google's own rows saved as they are would stop following Google.
                      const own = JSON.stringify(filled) !== JSON.stringify(googleHours);
                      await updateVenueProfile({ operatingHours: own ? filled : [] });
                      clearAdvisorCards();
                      setOperatingHours(filled);
                      setShowHoursModal(false);
                      if (own) showToast('Hours saved. Groups still see your Google hours.');
                    } catch (e) {
                      showToast(userMessage(e, "Those hours didn't save. Try again."), 'error');
                    }
                  }} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontWeight: '600', cursor: 'pointer' }}>Save Hours</BusyButton>
                </div>
              </div>
              </div>
              <div ref={hoursRoomRef} aria-hidden="true" />
            </div>
          )}
        </>
      </div>
    );
}
